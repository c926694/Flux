import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.js";
import { messages, sessions } from "../db/schema.js";
import type { ModelUsage } from "./model-client.js";

export type Session = typeof sessions.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type MessageWrite = typeof messages.$inferInsert;

export async function readTurnHistory(db: Database, sessionId: string) {
  const [history, nextSeq] = await Promise.all([
    db.select({
      id: messages.id, sessionId: messages.sessionId, turnId: messages.turnId, seq: messages.seq,
      role: messages.role, content: messages.content, toolCallsJson: messages.toolCallsJson, toolCallId: messages.toolCallId,
      toolName: messages.toolName, prunedArchiveId: messages.prunedArchiveId, isCheckpoint: messages.isCheckpoint,
      checkpointAfterSeq: messages.checkpointAfterSeq,
    }).from(messages).where(and(eq(messages.sessionId, sessionId), eq(messages.isCompacted, false)))
      .orderBy(sql`coalesce(${messages.checkpointAfterSeq}, ${messages.seq})`, asc(messages.seq)),
    readNextSequence(db, sessionId),
  ]);
  return { history, nextSeq };
}

export async function readNextSequence(db: Database, sessionId: string) {
  const [last] = await db.select({ seq: messages.seq }).from(messages).where(eq(messages.sessionId, sessionId))
    .orderBy(desc(messages.seq)).limit(1);
  return (last?.seq ?? 0) + 1;
}

// 回复、工具结果和这次请求的用量一起提交，历史可直接用于重放。
export async function persistTurnStep(db: Database, sessionId: string, rows: MessageWrite[], usage?: ModelUsage & { estimatedContextTokens: number }) {
  return await db.transaction(async (tx) => {
    const assignments = usage ? {
      totalInputTokens: sql`${sessions.totalInputTokens} + ${usage.inputTokens}`,
      totalOutputTokens: sql`${sessions.totalOutputTokens} + ${usage.outputTokens}`,
      totalCachedTokens: sql`${sessions.totalCachedTokens} + ${usage.cachedTokens}`,
      estimatedContextTokens: usage.estimatedContextTokens,
    } : {};
    const [session] = await tx.update(sessions).set({ ...assignments, updatedAt: new Date() })
      .where(eq(sessions.id, sessionId)).returning({
        totalInputTokens: sessions.totalInputTokens,
        totalOutputTokens: sessions.totalOutputTokens,
        totalCachedTokens: sessions.totalCachedTokens,
      });
    if (!session) throw new Error("保存对话时会话已不存在");
    if (rows.length) await tx.insert(messages).values(rows);
    return session;
  });
}
