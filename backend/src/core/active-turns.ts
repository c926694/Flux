import { randomUUID } from "node:crypto";
import { ApiError } from "../errors.js";

type ActiveTurn = { turnId: string; controller: AbortController };

export class ActiveTurns {
  readonly #sessions = new Map<string, ActiveTurn | null>();

  start(sessionId: string): ActiveTurn {
    this.assertAvailable(sessionId);
    const turn = { turnId: `turn_${randomUUID()}`, controller: new AbortController() };
    this.#sessions.set(sessionId, turn);
    return turn;
  }

  release(sessionId: string) {
    this.#sessions.delete(sessionId);
  }

  abort(sessionId: string) {
    const turn = this.#sessions.get(sessionId);
    if (!turn) return { aborted: false, turnId: null };
    const aborted = !turn.controller.signal.aborted;
    turn.controller.abort();
    return { aborted, turnId: turn.turnId };
  }

  abortAll() {
    for (const turn of this.#sessions.values()) turn?.controller.abort();
  }

  // 在删除提交期间保留会话标识，阻止新的 turn 进入。
  async duringDelete<T>(sessionId: string, operation: () => Promise<T>) {
    this.assertAvailable(sessionId);
    this.#sessions.set(sessionId, null);
    try {
      return await operation();
    } finally {
      this.release(sessionId);
    }
  }

  private assertAvailable(sessionId: string) {
    if (this.#sessions.has(sessionId)) {
      throw new ApiError(409, "CONFLICT", "会话正在执行对话或正在删除");
    }
  }
}
