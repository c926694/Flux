import { setTimeout as delay } from "node:timers/promises";
import type { FastifyBaseLogger } from "fastify";
import { LRUCache } from "lru-cache";
import type { TurnContext } from "../core/agent-loop.js";
import { ApiError } from "../errors.js";
import type { MemoryItem, MemoryProvider, MemoryStatus } from "./memory-provider.js";
import { StuckCallGate } from "./stuck-call-gate.js";

export function isTrivialPrompt(text: string) {
  return /^(?:ok(?:ay)?|yes|no|thanks|thank you|好的?|可以|嗯|谢谢|继续)[\s!！。,.，]*$/iu.test(text.trim());
}

export class SemanticMemoryManager {
  readonly #gate = new StuckCallGate();
  readonly #queued = new Map<string, Promise<void>>();
  readonly #cache = new LRUCache<string, MemoryItem[]>({ max: 256, ttl: 60_000 });
  readonly #closing = new AbortController();

  constructor(readonly provider: MemoryProvider, private readonly logger: FastifyBaseLogger) {}

  status() { return this.#gate.status(); }

  search(userId: string, text: string, status: MemoryStatus, limit: number, signal: AbortSignal) {
    return this.#gate.run((requestSignal) => this.provider.search(userId, text, status, limit, requestSignal), signal, 20_000);
  }

  async add(userId: string, sessionId: string | null, fact: string, signal: AbortSignal) {
    try {
      const item = await this.#gate.run((requestSignal) => this.provider.add(userId, sessionId, fact, requestSignal), signal, 240_000);
      this.#cache.clear();
      return item;
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new ApiError(504, "MEMORY_UNAVAILABLE", "向量模型尚未完成，本地首次使用需要加载模型");
      }
      throw error;
    }
  }

  async remove(userId: string, id: string) {
    const removed = await this.provider.remove(userId, id);
    if (removed) this.#cache.clear();
    return removed;
  }

  async recall(context: TurnContext) {
    if (isTrivialPrompt(context.userText)) return { content: "", items: [] };
    const key = this.key(context, context.userText);
    try {
      const pending = this.#queued.get(context.session.id);
      // 本轮可以短暂等待上一轮写入，模型抽取耗时较长时继续查询已提交的数据。
      if (pending) await Promise.race([pending, delay(300, undefined, { signal: context.signal, ref: false })]);
      context.signal.throwIfAborted();
      const result = this.#cache.get(key) ?? await this.#gate.run((signal) =>
        this.provider.search(context.session.userId, context.userText, "active", 5, signal), context.signal, 2_000);
      const byText = new Map<string, { id: string; factText: string; score: number }>();
      for (const item of result) {
        const text = item.factText.replace(/<\/?memory-context>/giu, "").trim();
        const normalized = text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
        if (text && (item.score ?? 0) >= 0.35 && !byText.has(normalized)) {
          byText.set(normalized, { id: item.id, factText: text, score: item.score ?? 0 });
        }
      }
      const items = [...byText.values()];
      return { items, content: items.map(({ factText }) => `- ${factText}`).join("\n") };
    } catch (error) {
      context.signal.throwIfAborted();
      this.logger.warn({ sessionId: context.session.id, errorType: (error as Error)?.name }, "本轮语义记忆召回失败");
      return { content: "", items: [] };
    }
  }

  // 轮后写入按会话串行执行，当前 SSE 连接可以结束。
  syncAll(context: TurnContext, answer: string) {
    if (context.signal.aborted || this.#closing.signal.aborted || isTrivialPrompt(context.userText)) return;
    const id = context.session.id;
    const pending = (this.#queued.get(id) ?? Promise.resolve()).then(async () => {
      try {
        await this.#gate.run((signal) => this.provider.sync(context.session.userId, id, context.userText, answer, signal),
          this.#closing.signal, 25_000);
      } finally {
        // 一轮可写入多条事实，后续条目失败时，已提交的条目仍需参与召回。
        this.#cache.clear();
      }
      await this.queuePrefetchAll(context);
    }).catch((error: unknown) => {
      if (!this.#closing.signal.aborted) this.logger.warn({ sessionId: id, errorType: (error as Error)?.name }, "外部记忆同步失败");
    }).finally(() => { if (this.#queued.get(id) === pending) this.#queued.delete(id); });
    this.#queued.set(id, pending);
  }

  async queuePrefetchAll(context: TurnContext) {
    const items = await this.search(context.session.userId, context.userText, "active", 5, this.#closing.signal);
    this.#cache.set(this.key(context, context.userText), items);
  }

  async drain(timeout = 5000) {
    const timer = new AbortController();
    try {
      await Promise.race([Promise.allSettled(this.#queued.values()), delay(timeout, undefined, { signal: timer.signal })]);
    } finally {
      timer.abort();
      this.#closing.abort();
    }
  }

  private key(context: TurnContext, query: string) {
    return JSON.stringify([context.session.userId, context.session.id, query]);
  }
}
