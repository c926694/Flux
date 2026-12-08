import { ApiError } from "../errors.js";

export class StuckCallGate {
  #timeouts = 0;
  #openedAt: number | null = null;
  #lastOpenedAt: number | null = null;
  #inFlight = 0;
  #probing = false;

  constructor(private readonly cooldown = 60_000, private readonly maxInFlight = 16, private readonly now = Date.now) {}

  status() {
    const state = this.#openedAt === null ? "closed" : this.now() - this.#openedAt >= this.cooldown ? "half_open" : "open";
    return { state, consecutiveTimeouts: this.#timeouts, inFlight: this.#inFlight,
      lastOpenedAt: this.#lastOpenedAt === null ? null : new Date(this.#lastOpenedAt).toISOString() };
  }

  async run<T>(work: (signal: AbortSignal) => Promise<T>, signal: AbortSignal, timeout: number): Promise<T> {
    signal.throwIfAborted();
    const state = this.status().state;
    if (state === "open" || this.#probing || this.#inFlight >= this.maxInFlight) {
      throw new ApiError(503, "MEMORY_UNAVAILABLE", "外部记忆暂时不可用");
    }
    const probing = state === "half_open";
    if (probing) this.#probing = true;
    this.#inFlight += 1;
    const timeoutSignal = AbortSignal.timeout(timeout);
    const combined = AbortSignal.any([signal, timeoutSignal]);
    let abort: (() => void) | undefined;
    const task = Promise.resolve().then(() => work(combined));
    // 超时后调用可能仍在退出，只有实际结束才释放在途名额。
    void task.then(() => { this.#inFlight -= 1; }, () => { this.#inFlight -= 1; });
    try {
      const value = await Promise.race([task, new Promise<never>((_, reject) => {
        abort = () => reject(combined.reason);
        combined.addEventListener("abort", abort, { once: true });
      })]);
      if (this.#openedAt === null || probing) {
        this.#timeouts = 0;
        this.#openedAt = null;
      }
      return value;
    } catch (error) {
      if (timeoutSignal.aborted && !signal.aborted) {
        this.#timeouts += 1;
        if (probing || (this.#openedAt === null && this.#timeouts >= 4)) this.open();
      } else if (probing && !signal.aborted) this.open();
      else if (this.#openedAt === null && !signal.aborted) this.#timeouts = 0;
      throw error;
    } finally {
      if (abort) combined.removeEventListener("abort", abort);
      if (probing) this.#probing = false;
    }
  }

  private open() {
    this.#lastOpenedAt = this.#openedAt = this.now();
  }
}
