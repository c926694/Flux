import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { isWithin } from "../context/context-files.js";
import { ApiError } from "../errors.js";
import { dockerClient } from "../tools/env/manager.js";

export class OperatorScripts {
  constructor(private readonly directory: string, private readonly workspaceRoot: string,
    private readonly image: string) {}

  async resolve(name: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.sh$/u.test(name)) {
      throw new ApiError(400, "VALIDATION_ERROR", "请指定已登记的 Shell 文件名");
    }
    const root = await realpath(this.directory);
    const workspace = await realpath(this.workspaceRoot);
    if (isWithin(workspace, root) || isWithin(root, workspace)) {
      throw new ApiError(400, "VALIDATION_ERROR", "脚本目录必须与 Agent 工作区分开");
    }
    const path = resolve(root, name);
    try {
      if (await realpath(path) === path) {
        const info = await stat(path);
        if (info.isFile() && info.size <= 16384) return path;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    throw new ApiError(404, "NOT_FOUND", "找不到符合要求的定时脚本");
  }

  // 只传入管理员目录中的脚本文本。容器不挂载工作区，也不继承应用凭据。
  async run(name: string, signal: AbortSignal) {
    const script = await readFile(await this.resolve(name), { encoding: "utf8", signal });
    const docker = dockerClient();
    const container = await docker.createContainer({
      Image: this.image, Cmd: ["/bin/sh", "-s"], User: "65534:65534", OpenStdin: true, StdinOnce: true,
      AttachStdin: true, AttachStdout: true, AttachStderr: true, NetworkDisabled: true,
      HostConfig: { NetworkMode: "none", ReadonlyRootfs: true, CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"], Memory: 128 * 1024 * 1024, NanoCpus: 500_000_000, PidsLimit: 32 },
    });
    let stream: Awaited<ReturnType<typeof container.attach>> | undefined;
    const aborted = Promise.withResolvers<never>();
    const stop = () => aborted.reject(signal.reason);
    try {
      signal.throwIfAborted();
      const connection = await container.attach({ stream: true, stdin: true, stdout: true, stderr: true, hijack: true });
      stream = connection;
      signal.throwIfAborted();
      const output = new PassThrough().setEncoding("utf8");
      let value = "";
      output.on("data", (chunk: string) => { if (value.length < 10000) value += chunk.slice(0, 10000 - value.length); });
      const closed = new Promise<void>((resolve, reject) => {
        connection.once("end", resolve);
        connection.once("error", reject);
      });
      docker.modem.demuxStream(connection, output, output);
      const execution = (async () => {
        await container.start();
        connection.end(script);
        const [{ StatusCode }] = await Promise.all([container.wait(), closed]);
        if (StatusCode !== 0) throw new ApiError(500, "SCRIPT_FAILED", `定时脚本退出码为 ${StatusCode}`);
        return value;
      })();
      signal.addEventListener("abort", stop, { once: true });
      return await Promise.race([execution, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", stop);
      if (stream && "destroy" in stream && typeof stream.destroy === "function") stream.destroy();
      await container.remove({ force: true });
    }
  }
}
