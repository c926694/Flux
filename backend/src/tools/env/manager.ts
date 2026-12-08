import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import Docker from "dockerode";
import type { Config } from "../../config.js";
import { isWithin } from "../../context/context-files.js";
import type { Session } from "../../core/turn-store.js";
import { DockerEnvironment } from "./docker.js";
import { LocalEnvironment } from "./local.js";
import { EnvironmentConnectionError, type Command, type ExecutionEnvironment, type ExecutionOptions } from "./types.js";

export class EnvironmentManager {
  readonly #docker = dockerClient();
  readonly #sessions = new Map<string, { environment: ExecutionEnvironment; timer?: NodeJS.Timeout }>();

  constructor(private readonly config: Config, private readonly idleMs = 300_000) {}

  async execute(session: Session, command: Command, options: ExecutionOptions) {
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
    signal.throwIfAborted();
    let entry = this.#sessions.get(session.id);
    if (!entry) {
      const hostRoot = this.config.DOCKER_WORKSPACE_HOST_ROOT;
      if (this.config.EXECUTION_ENV === "docker" && hostRoot && (!isAbsolute(hostRoot) ||
        !isWithin(this.config.WORKSPACE_ACCESS_ROOT, session.workspacePath))) {
        throw new EnvironmentConnectionError("工作区必须位于已配置的 Docker 挂载目录内");
      }
      const host = hostRoot
        ? resolve(hostRoot, relative(this.config.WORKSPACE_ACCESS_ROOT, session.workspacePath))
        : session.workspacePath;
      const environment = this.config.EXECUTION_ENV === "docker"
        ? new DockerEnvironment(session.workspacePath, host, this.#docker, this.config.DOCKER_SANDBOX_IMAGE, session.id, this.scope())
        : new LocalEnvironment(session.workspacePath);
      await environment.initialize(signal);
      entry = { environment };
      this.#sessions.set(session.id, entry);
    }
    clearTimeout(entry.timer);
    try {
      return await entry.environment.execute(command, { ...options, signal });
    } catch (error) {
      if (error instanceof EnvironmentConnectionError) await this.release(session.id);
      throw error;
    } finally {
      if (this.#sessions.get(session.id) === entry) {
        entry.timer = setTimeout(() => { void this.release(session.id).catch(() => {}); }, this.idleMs).unref();
      }
    }
  }

  async release(id: string) {
    const entry = this.#sessions.get(id);
    if (!entry) return;
    this.#sessions.delete(id);
    clearTimeout(entry.timer);
    await entry.environment.cleanup();
  }

  async cleanup() { await Promise.all([...this.#sessions.keys()].map((id) => this.release(id))); }

  async cleanupOrphans() {
    if (this.config.EXECUTION_ENV !== "docker") return;
    const containers = await this.#docker.listContainers({ all: true, filters: { label: ["flux.sandbox=milestone2", `flux.scope=${this.scope()}`] } });
    await Promise.all(containers.map(({ Id }) => this.#docker.getContainer(Id).remove({ force: true })));
  }

  private scope() {
    const db = new URL(this.config.DATABASE_URL);
    return createHash("sha256").update(JSON.stringify([db.host, db.pathname, this.config.WORKSPACE_ACCESS_ROOT,
      this.config.DOCKER_WORKSPACE_HOST_ROOT, this.config.DEFAULT_USER_ID])).digest("hex").slice(0, 20);
  }
}

export function dockerClient() {
  const desktop = join(homedir(), ".docker", "run", "docker.sock");
  if (!process.env.DOCKER_HOST && !existsSync("/var/run/docker.sock") && existsSync(desktop)) {
    return new Docker({ socketPath: desktop });
  }
  return new Docker();
}
