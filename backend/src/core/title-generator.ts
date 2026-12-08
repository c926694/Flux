import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { sessions } from "../db/schema.js";
import type { ModelClient } from "./model-client.js";

export class TitleGenerator {
  readonly #pending = new Set<string>();
  readonly #shutdown = new AbortController();

  constructor(private readonly db: Database, private readonly model: ModelClient) {}

  stop() { this.#shutdown.abort(); }

  async generate(sessionId: string, userText: string, answer: string) {
    if (this.#pending.has(sessionId) || this.#shutdown.signal.aborted) return;
    this.#pending.add(sessionId);
    try {
      return await this.generateTitle(sessionId, userText, answer);
    } finally {
      this.#pending.delete(sessionId);
    }
  }

  // 对话结束后仍可保存标题，服务关闭时停止模型请求。
  private async generateTitle(sessionId: string, userText: string, answer: string) {
    const signal = AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(8000)]);
    const raw = await this.model.auxiliary([
      { role: "system", content: "用用户的语言写一个 3 至 7 词的会话标题。只输出一行标题正文，不加引号、编号或 Markdown。" },
      { role: "user", content: `用户消息：${userText.slice(0, 4000)}\n助手回复：${answer.slice(0, 4000)}` },
    ], signal, 96);
    const title = this.normalizeTitle(raw);
    signal.throwIfAborted();
    const [updated] = await this.db.update(sessions).set({ title, updatedAt: new Date() })
      .where(and(eq(sessions.id, sessionId), eq(sessions.title, ""))).returning({ title: sessions.title });
    return updated?.title;
  }

  // 按语言分词，保留符合会话字段长度的简短标题。
  private normalizeTitle(raw: string) {
    const candidate = (raw.trim().split(/\r?\n/u)[0] ?? "").replace(/^["'「“]+|["'」”]+$/gu, "");
    const words = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(candidate)]
      .filter((part) => part.isWordLike);
    if (words.length < 3) throw new Error("辅助模型生成的标题少于三个词");
    const end = words[6] ? words[6].index + words[6].segment.length : candidate.length;
    return Array.from(candidate.slice(0, end)).slice(0, 128).join("").trim();
  }
}
