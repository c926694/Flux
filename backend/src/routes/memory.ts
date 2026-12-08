import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { SystemPromptBuilder } from "../context/prompt-builder.js";
import type { Database } from "../db/client.js";
import { ApiError } from "../errors.js";
import type { SemanticMemoryManager } from "../memory/memory-manager.js";
import { memoryOperations, type MemoryStore } from "../memory/memory-store.js";
import { requireSession, sessionParams } from "./sessions.js";
import { withResponseSignal } from "./response-signal.js";

export function registerMemoryRoutes(app: FastifyInstance, deps: { db: Database; userId: string; prompts: SystemPromptBuilder;
  memory: MemoryStore; semantic: SemanticMemoryManager }) {
  const { db, userId, prompts, memory, semantic } = deps;
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const sessionId = z.string().min(1).max(64).optional();
  routes.get("/api/memory/builtin", { schema: { querystring: z.object({ sessionId }) } }, async ({ query }) => {
    const session = query.sessionId ? await requireSession(db, query.sessionId, userId) : null;
    const [current, frozen] = await Promise.all([memory.list(userId), prompts.readFrozen(session?.systemPromptHash ?? null)]);
    return { ...current, frozenSnapshot: session && frozen
      ? { sessionId: session.id, systemPromptHash: frozen.hash, ...frozen.snapshotMemory } : null };
  });
  routes.post("/api/memory/builtin/mutate", { schema: { body: z.object({ operations: memoryOperations, sessionId }) } },
    async ({ body }) => {
      if (body.sessionId) await requireSession(db, body.sessionId, userId);
      const result = await memory.mutate(userId, body.sessionId ?? null, body.operations);
      return { ...result, frozenSnapshot: null };
    });
  routes.get("/api/memory/external", { schema: { querystring: z.object({
    q: z.string().trim().min(1).max(1000).optional(),
    status: z.enum(["active", "superseded", "deleted", "all"]).default("all"),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  }) } }, async ({ query }, reply) => {
    const { q } = query;
    const items = q
      ? await withResponseSignal(reply.raw, (signal) => semantic.search(userId, q, query.status, query.limit, signal))
      : await semantic.provider.list(userId, query.status, query.limit);
    return { circuitBreaker: semantic.status(), items };
  });
  routes.post("/api/memory/external", { schema: { body: z.object({ factText: z.string().trim().min(1).max(800), sessionId }) } },
    async ({ body }, reply) => {
      if (body.sessionId) await requireSession(db, body.sessionId, userId);
      const result = await withResponseSignal(reply.raw, (signal) =>
        semantic.add(userId, body.sessionId ?? null, body.factText, signal));
      return reply.code(201).send(result);
    });
  routes.delete("/api/memory/external/:id", { schema: { params: sessionParams } }, async ({ params }) => {
    if (!(await semantic.remove(userId, params.id))) throw new ApiError(404, "NOT_FOUND", "语义记忆不存在");
    return { deleted: true, id: params.id };
  });
}
