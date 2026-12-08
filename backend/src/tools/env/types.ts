export type Command =
  | { action: "pwd" }
  | { action: "cd"; path: string }
  | { action: "count_lines"; path: string };

export type ExecutionOptions = { signal: AbortSignal; timeoutMs: number; onHeartbeat?: () => void };
export type CommandResult = { command: string; cwd: string; output: string; exitCode: number };
export interface ExecutionEnvironment {
  initialize(signal?: AbortSignal): Promise<void>;
  execute(command: Command, options: ExecutionOptions): Promise<CommandResult>;
  cleanup(): Promise<void>;
}

export class EnvironmentConnectionError extends Error {}
