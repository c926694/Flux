import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { SystemPromptBuilder } from "../context/prompt-builder.js";
import type { Database } from "../db/client.js";
import { messages, sessions } from "../db/schema.js";
import { workspaceRoot } from "../routes/workspace.js";
import type { ActiveTurns } from "./active-turns.js";
import type { ConversationLoop } from "./agent-loop.js";
import type { TurnEvents } from "./events.js";

export class InternalTurns {
  constructor(private readonly db: Database, private readonly prompts: SystemPromptBuilder, private readonly loop: ConversationLoop,
    private readonly activeTurns: ActiveTurns, private readonly workspace: string, private readonly userId: string) {}

  async run(source: "cron" | "eval", title: string, content: string, signal: AbortSignal,
    onSession?: (id: string) => Promise<void>) {
    const id = `sess_${randomUUID()}`;
    const scope = { id, userId: this.userId, lineageRootId: id, workspacePath: await workspaceRoot(this.workspace), createdAt: new Date() };
    const active = this.activeTurns.start(id);
    const combined = AbortSignal.any([signal, active.controller.signal]);
    try {
      const frozen = await this.prompts.prepare(scope);
      combined.throwIfAborted();
      await this.prompts.store(frozen);
      const [session] = await this.db.insert(sessions).values({ ...scope, source, title: title.slice(0, 128), systemPromptHash: frozen.hash }).returning();
      if (!session) throw new Error("未能建立后台会话");
      await onSession?.(id);
      let completed: TurnEvents["turn_done"] | undefined;
      await this.loop.run({ sessionId: id, userText: content, maxIterations: 8, signal: combined }, session, active.turnId,
        (kind, data) => { if (kind === "turn_done") completed = data as TurnEvents["turn_done"]; });
      combined.throwIfAborted();
      if (!completed?.assistantMessageId || !["completed", "budget_exhausted"].includes(completed.exitReason)) {
        throw new Error("后台会话未返回可用回复");
      }
      const [answer] = await this.db.select({ text: messages.content }).from(messages).where(eq(messages.id, completed.assistantMessageId));
      if (!answer) throw new Error("后台会话缺少已保存的回复");
      return { sessionId: id, turnId: active.turnId, answer: answer.text };
    } finally {
      this.activeTurns.release(id);
    }
  }
}
