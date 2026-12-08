import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { SystemPromptBuilder } from "../context/prompt-builder.js";
import type { Database } from "../db/client.js";
import { messages, sessions } from "../db/schema.js";
import { ApiError } from "../errors.js";
import { workspaceRoot } from "../routes/workspace.js";
import type { ActiveTurns } from "./active-turns.js";
import type { ConversationLoop, TurnInput } from "./agent-loop.js";
import type { TurnEvents } from "./events.js";
import type { Session } from "./turn-store.js";

export class InternalTurns {
  constructor(private readonly db: Database, private readonly prompts: SystemPromptBuilder, private readonly loop: ConversationLoop,
    private readonly activeTurns: ActiveTurns, private readonly workspace: string, private readonly userId: string) {}

  // 在写事务开始前读取工作区文件和冻结提示词。
  async prepareSession(source: "cron" | "eval", title: string, workspacePath: string): Promise<typeof sessions.$inferInsert> {
    const id = `sess_${randomUUID()}`;
    const scope = { id, userId: this.userId, lineageRootId: id, workspacePath, createdAt: new Date() };
    const frozen = await this.prompts.prepare(scope);
    await this.prompts.store(frozen);
    return { ...scope, source, title, systemPromptHash: frozen.hash };
  }

  async run(source: "eval", title: string, content: string, signal: AbortSignal) {
    const values = await this.prepareSession(source, title, await workspaceRoot(this.workspace));
    signal.throwIfAborted();
    const session = this.db.insert(sessions).values(values).returning().get();
    if (!session) throw new Error("未能建立后台会话");
    return this.advance(session, content, signal);
  }

  async advance(session: Session, content: string, signal: AbortSignal, scheduled?: TurnInput["scheduled"]) {
    const active = this.activeTurns.start(session.id);
    const combined = AbortSignal.any([signal, active.controller.signal]);
    try {
      if (await workspaceRoot(session.workspacePath) !== session.workspacePath) {
        throw new ApiError(400, "VALIDATION_ERROR", "工作区路径已经改变");
      }
      let completed: TurnEvents["turn_done"] | undefined;
      await this.loop.run({ sessionId: session.id, userText: content, maxIterations: 8, signal: combined, scheduled },
        session, active.turnId, (kind, data) => { if (kind === "turn_done") completed = data as TurnEvents["turn_done"]; });
      combined.throwIfAborted();
      if (!completed?.assistantMessageId || !["completed", "budget_exhausted"].includes(completed.exitReason)) {
        throw new Error("后台会话未返回可用回复");
      }
      const answer = this.db.select({ text: messages.content }).from(messages).where(eq(messages.id, completed.assistantMessageId)).get();
      if (!answer) throw new Error("后台会话缺少已保存的回复");
      return { sessionId: session.id, turnId: active.turnId, answer: answer.text };
    } finally {
      this.activeTurns.release(session.id);
    }
  }

  duringWorkspaceChange<T>(sessionId: string, operation: () => Promise<T>) {
    return this.activeTurns.duringDelete(sessionId, operation);
  }
}
