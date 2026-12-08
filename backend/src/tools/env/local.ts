import { spawn } from "node:child_process";
import { relative } from "node:path";
import type { Command, CommandResult, ExecutionEnvironment, ExecutionOptions } from "./types.js";
import { workspaceTarget } from "../file-tools.js";

export class LocalEnvironment implements ExecutionEnvironment {
  protected cwd = ".";

  constructor(protected readonly workspace: string) {}

  async initialize(signal?: AbortSignal) {
    signal?.throwIfAborted();
    await workspaceTarget(this.workspace, ".");
    signal?.throwIfAborted();
  }

  async execute(command: Command, options: ExecutionOptions): Promise<CommandResult> {
    options.signal.throwIfAborted();
    const label = command.action === "count_lines" ? `wc -l ${command.path}` : command.action === "cd" ? `cd ${command.path}` : "pwd";
    if (command.action === "pwd") return { command: label, cwd: this.cwd, output: this.cwd, exitCode: 0 };
    const path = await workspaceTarget(this.workspace, command.path, { cwd: this.cwd, directory: command.action === "cd" });
    options.signal.throwIfAborted();
    if (command.action === "cd") {
      this.cwd = relative(this.workspace, path) || ".";
      return { command: label, cwd: this.cwd, output: this.cwd, exitCode: 0 };
    }
    const result = await this.countLines(path, options);
    return { command: label, cwd: this.cwd, ...result };
  }

  async cleanup() {}

  // 按结构化操作启动固定程序，只传入已规范化的工作区文件。
  protected async countLines(path: string, options: ExecutionOptions) {
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
    signal.throwIfAborted();
    const child = spawn("/usr/bin/wc", ["-l", path], {
      cwd: this.workspace, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { LANG: "C", PATH: "/usr/bin:/bin" },
    });
    const stop = () => { if (child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill("SIGKILL");
      }
    } };
    signal.addEventListener("abort", stop, { once: true });
    const heartbeat = setInterval(() => options.onHeartbeat?.(), 10_000);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    try {
      const exitCode = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => signal.aborted ? reject(signal.reason) : resolve(code ?? 1));
      });
      options.signal.throwIfAborted();
      return { output: output.replaceAll(path, relative(this.workspace, path)).trim(), exitCode };
    } finally {
      signal.removeEventListener("abort", stop);
      clearInterval(heartbeat);
    }
  }
}
