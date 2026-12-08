import { asc, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Database } from "../db/client.js";
import { traceEvents } from "../db/schema.js";
import { requireSession, sessionParams } from "./sessions.js";

export function registerTraceRoutes(app: FastifyInstance, db: Database, userId: string) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.get("/api/traces/:turnId", {
    schema: { params: z.object({ turnId: z.string().min(1).max(64) }) },
  }, async ({ params }) => {
    const rows = await db.select().from(traceEvents).where(eq(traceEvents.turnId, params.turnId))
      .orderBy(asc(traceEvents.seq));
    const sessionId = rows[0]?.sessionId ?? null;
    if (sessionId) await requireSession(db, sessionId, userId);
    return {
      turnId: params.turnId, sessionId,
      events: rows.map(({ payloadJson, ...row }) => ({ ...row, payload: payloadJson })),
    };
  });

  routes.get("/api/sessions/:id/traces", { schema: { params: sessionParams } }, async ({ params }) => {
    await requireSession(db, params.id, userId);
    const createdAt = sql`min(${traceEvents.createdAt})`.mapWith(traceEvents.createdAt);
    const turns = await db.select({
      turnId: traceEvents.turnId,
      eventCount: sql<number>`count(*)::integer`,
      exitReason: sql<string | null>`max(${traceEvents.payloadJson}->>'exitReason') FILTER (WHERE ${traceEvents.kind} = 'turn_finished')`,
      inputTokens: sumUsage("inputTokens"),
      outputTokens: sumUsage("outputTokens"),
      cachedTokens: sumUsage("cachedTokens"),
      createdAt,
    }).from(traceEvents).where(eq(traceEvents.sessionId, params.id))
      .groupBy(traceEvents.turnId).orderBy(desc(createdAt), desc(traceEvents.turnId));
    return { turns };
  });
}

// 每轮的用量由模型响应事件累加，避免重复计算会话累计值。
function sumUsage(key: "inputTokens" | "outputTokens" | "cachedTokens") {
  return sql<number>`coalesce(sum((${traceEvents.payloadJson}->>${key})::integer)
    FILTER (WHERE ${traceEvents.kind} = 'model_response'), 0)::integer`;
}
