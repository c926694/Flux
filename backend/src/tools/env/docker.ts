import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import { PassThrough } from "node:stream";
import Docker from "dockerode";
import { LocalEnvironment } from "./local.js";
import { EnvironmentConnectionError, type ExecutionOptions } from "./types.js";

export class DockerEnvironment extends LocalEnvironment {
  #container?: Docker.Container;

  constructor(workspace: string, private readonly hostWorkspace: string, private readonly docker: Docker, private readonly image: string,
    private readonly sessionId: string, private readonly scope: string) { super(workspace); }

  override async initialize(signal?: AbortSignal) {
    await super.initialize(signal);
    const name = `flux-session-${randomUUID()}`;
    // 创建请求取消时可能收不到容器 ID，仍可通过预设名称清理。
    this.#container = this.docker.getContainer(name);
    try {
      this.#container = await this.docker.createContainer({
        name, abortSignal: signal,
        Image: this.image, Cmd: ["sleep", "infinity"], User: "65534:65534", WorkingDir: "/workspace",
        Labels: { "flux.sandbox": "milestone2", "flux.session": this.sessionId, "flux.scope": this.scope },
        NetworkDisabled: true,
        HostConfig: { NetworkMode: "none", ReadonlyRootfs: true, CapDrop: ["ALL"],
          SecurityOpt: ["no-new-privileges:true"], Memory: 256 * 1024 * 1024, NanoCpus: 500_000_000, PidsLimit: 32,
          Mounts: [{ Type: "bind", Source: this.hostWorkspace, Target: "/workspace", ReadOnly: true }] },
      });
      await this.#container.start({ abortSignal: signal });
      signal?.throwIfAborted();
    } catch (error) {
      await this.cleanup();
      signal?.throwIfAborted();
      throw new EnvironmentConnectionError("无法启动工作区容器", { cause: error });
    }
  }

  protected override async countLines(path: string, options: ExecutionOptions) {
    const container = this.#container;
    if (!container) throw new EnvironmentConnectionError("工作区容器不可用");
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
    signal.throwIfAborted();
    const inside = "/workspace/" + relative(this.workspace, path);
    const heartbeat = setInterval(() => options.onHeartbeat?.(), 10_000);
    let stream: NodeJS.ReadWriteStream | undefined;
    let listener: (() => void) | undefined;
    try {
      const exec = await container.exec({ Cmd: ["/usr/bin/wc", "-l", inside], AttachStdout: true, AttachStderr: true,
        abortSignal: signal });
      const connection = await exec.start({ hijack: true, stdin: false, abortSignal: signal });
      stream = connection;
      const stdout = new PassThrough();
      let output = "";
      stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      await new Promise<void>((resolve, reject) => {
        listener = () => { connection.destroy(); reject(signal.reason); };
        connection.once("end", resolve);
        connection.once("error", reject);
        signal.addEventListener("abort", listener, { once: true });
        if (signal.aborted) listener();
        else this.docker.modem.demuxStream(connection, stdout, stdout);
      });
      const { ExitCode } = await exec.inspect({ abortSignal: signal });
      return { output: output.replaceAll(inside, relative(this.workspace, path)).trim(), exitCode: ExitCode ?? 1 };
    } catch (error) {
      if (signal.aborted) {
        await this.cleanup();
        throw new EnvironmentConnectionError("容器操作已中断，执行环境已回收", { cause: error });
      }
      throw new EnvironmentConnectionError("连接工作区容器失败", { cause: error });
    } finally {
      if (listener) signal.removeEventListener("abort", listener);
      if (stream && "destroy" in stream && typeof stream.destroy === "function") stream.destroy();
      clearInterval(heartbeat);
    }
  }

  override async cleanup() {
    const container = this.#container;
    this.#container = undefined;
    if (!container) return;
    try { await container.remove({ force: true }); }
    catch (error) { if ((error as { statusCode?: number }).statusCode !== 404) throw error; }
  }
}
