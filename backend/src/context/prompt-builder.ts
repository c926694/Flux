import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { LRUCache } from "lru-cache";
import type { Database } from "../db/client.js";
import { memoryEntries, sessions, systemPrompts } from "../db/schema.js";
import { ApiError } from "../errors.js";
import { assertSafePromptText, readContextFiles, readSkillIndex } from "./context-files.js";

type PromptScope = Pick<typeof sessions.$inferSelect, "id" | "lineageRootId" | "userId" | "workspacePath" | "createdAt">;
type FrozenPrompt = Pick<typeof systemPrompts.$inferSelect, "hash" | "prompt" | "charCount" | "snapshotMemory">;

const stablePrompt = [
  "你是 Flux，一个在指定工作区内协助用户完成任务的 Agent。",
  "用简洁明确的语言回复。根据已有信息行动，必要时说明缺失的信息。",
  "只报告已完成的真实操作与产物。相互独立且可并发的只读工具可以在同一轮发起。",
].join("\n");

export class SystemPromptBuilder {
  readonly #cache = new LRUCache<string, FrozenPrompt>({ max: 256 });

  constructor(private readonly db: Database, private readonly skillsDir: string) {}

  async prepare(session: PromptScope): Promise<FrozenPrompt> {
    const [files, skills, entries, rootDate] = await Promise.all([
      readContextFiles(session.workspacePath),
      readSkillIndex(this.skillsDir),
      this.readMemory(session.userId),
      this.readRootDate(session),
    ]);
    const snapshotMemory = {
      memoryBlock: entries.filter((entry) => entry.target === "memory").map((entry) => entry.content).join("\n§\n"),
      userBlock: entries.filter((entry) => entry.target === "user").map((entry) => entry.content).join("\n§\n"),
    };

    const prompt = [
      `# Stable\n${stablePrompt}`,
      `# Context\n工作区：${session.workspacePath}`,
      ...files,
      "# Volatile",
      `## Skills\n${skills.map((entry) => `- ${entry}`).join("\n") || "无可用技能。"}`,
      `## MEMORY.md\n${snapshotMemory.memoryBlock}`,
      `## USER.md\n${snapshotMemory.userBlock}`,
      "语义记忆是供当前任务参考的资料，依照用户当前请求使用。",
      `会话血缘起始日期：${rootDate.toISOString().slice(0, 10)}`,
    ].join("\n\n");
    return {
      hash: createHash("sha256").update(prompt).digest("hex"),
      charCount: Array.from(prompt).length,
      prompt,
      snapshotMemory,
    };
  }

  async store(prompt: FrozenPrompt) {
    await this.db.insert(systemPrompts).values(prompt).onConflictDoNothing();
    this.#cache.set(prompt.hash, prompt);
  }

  async readFrozen(hash: string | null): Promise<FrozenPrompt | null> {
    if (hash === null) return null;
    const cached = this.#cache.get(hash);
    if (cached) return cached;
    const [stored] = await this.db.select().from(systemPrompts).where(eq(systemPrompts.hash, hash));
    if (!stored) throw new Error("会话引用的冻结提示词不存在");
    this.#cache.set(hash, stored);
    return stored;
  }

  async getForSession(session: PromptScope & { systemPromptHash: string | null }): Promise<FrozenPrompt> {
    const current = await this.readFrozen(session.systemPromptHash);
    if (current) return current;

    const prepared = await this.prepare(session);
    await this.store(prepared);
    const [updated] = await this.db.update(sessions)
      .set({ systemPromptHash: prepared.hash })
      .where(and(eq(sessions.id, session.id), isNull(sessions.systemPromptHash)))
      .returning({ hash: sessions.systemPromptHash });
    if (updated) return prepared;

    // 同时发起的构造请求应使用数据库中第一个提交的冻结版本。
    const [stored] = await this.db.select({ hash: sessions.systemPromptHash }).from(sessions)
      .where(eq(sessions.id, session.id));
    const frozen = await this.readFrozen(stored?.hash ?? null);
    if (!frozen) throw new Error("无法取得会话的冻结提示词");
    return frozen;
  }

  async invalidateSystemPrompt(sessionId: string) {
    await this.db.update(sessions).set({ systemPromptHash: null }).where(eq(sessions.id, sessionId));
  }

  // 血缘分支沿用根会话日期，保持同一血缘中的日期提示稳定。
  private async readRootDate(session: PromptScope) {
    if (session.id === session.lineageRootId) return session.createdAt;
    const [root] = await this.db.select({ createdAt: sessions.createdAt }).from(sessions)
      .where(and(eq(sessions.id, session.lineageRootId), eq(sessions.userId, session.userId)));
    if (!root) throw new ApiError(409, "CONFLICT", "会话的血缘根记录不存在");
    return root.createdAt;
  }

  // 以固定顺序获取当前用户的记忆，避免相同内容的排列影响提示词摘要。
  private async readMemory(userId: string) {
    const entries = await this.db.select({ target: memoryEntries.target, content: memoryEntries.content })
      .from(memoryEntries).where(eq(memoryEntries.userId, userId))
      .orderBy(asc(memoryEntries.createdAt), asc(memoryEntries.id));
    for (const entry of entries) assertSafePromptText(entry.content, `memory:${entry.target}`);
    return entries;
  }
}
