import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, ne, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { resolveProjectPath, type Config } from "../config.js";
import type { ActiveTurns } from "../core/active-turns.js";
import type { SystemPromptBuilder } from "../context/prompt-builder.js";
import type { Database } from "../db/client.js";
import { cronRuns, externalMemories, memoryEntries, messages, prunedToolArchives, sessions, todos, toolApprovals, traceEvents } from "../db/schema.js";
import { ApiError } from "../errors.js";
import { browseWorkspace, scopedWorkspace } from "./workspace.js";

const id = z.string().min(1).max(64).refine((value) => !value.includes("\0"));
export const sessionParams = z.object({ id });
const source = z.enum(["web", "cron", "subagent", "eval"]);
const permissionMode = z.enum(["tiered", "full_access"]);
const title = z.string().trim().max(128).refine((value) => !value.includes("\0"));
const flag = z.enum(["true", "false"]).transform((value) => value === "true").default(true);
const { searchTsv: _searchTsv, checkpointAfterSeq: _checkpointAfterSeq, toolCallsJson, ...messageColumns } = getTableColumns(messages);

type Session = typeof sessions.$inferSelect;

export async function requireSession(db: Database, id: string, userId: string): Promise<Session> {
  const [session] = await db.select().from(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, userId)));
  if (!session) throw new ApiError(404, "NOT_FOUND", "会话不存在");
  return session;
}

function sessionDTO(session: Session, contextWindow: number) {
  return { ...session, contextWindow };
}

type SessionsDeps = {
  db: Database;
  config: Config;
  prompts: SystemPromptBuilder;
  activeTurns: ActiveTurns;
  releaseEnvironment: (id: string) => Promise<void>;
};

export function registerSessionRoutes(app: FastifyInstance, { db, config, prompts, activeTurns, releaseEnvironment }: SessionsDeps) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const userId = config.DEFAULT_USER_ID;
  const contextWindow = config.LLM_CONTEXT_WINDOW;

  routes.post("/api/sessions", {
    schema: { body: z.object({
      title: title.default(""),
      workspacePath: z.string().trim().min(1).max(512).refine((value) => !value.includes("\0")).optional(),
      permissionMode: permissionMode.default("tiered"),
      source: source.default("web"),
    }) },
  }, async ({ body }, reply) => {
    const path = await scopedWorkspace(body.workspacePath ? resolveProjectPath(body.workspacePath) : config.DEFAULT_WORKSPACE_PATH,
      config.WORKSPACE_ACCESS_ROOT);
    if (Array.from(path).length > 512) throw new ApiError(400, "VALIDATION_ERROR", "工作区路径超过 512 字符");
    const id = `sess_${randomUUID()}`;
    const createdAt = new Date();
    const scope = { id, userId, lineageRootId: id, workspacePath: path, createdAt };
    const prompt = await prompts.prepare(scope);
    await prompts.store(prompt);
    const [session] = await db.insert(sessions).values({
      ...scope, title: body.title, source: body.source, permissionMode: body.permissionMode,
      systemPromptHash: prompt.hash, updatedAt: createdAt,
    }).returning();
    if (!session) throw new Error("会话创建未返回记录");
    return reply.code(201).send(sessionDTO(session, contextWindow));
  });

  routes.get("/api/sessions", {
    schema: { querystring: z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      source: source.optional(), includeCron: flag,
    }) },
  }, async ({ query }) => {
    const rows = await db.select().from(sessions).where(and(
      eq(sessions.userId, userId),
      query.source && eq(sessions.source, query.source),
      query.includeCron ? undefined : ne(sessions.source, "cron"),
    )).orderBy(desc(sessions.updatedAt), desc(sessions.id)).limit(query.limit);
    return { sessions: rows.map((session) => sessionDTO(session, contextWindow)) };
  });

  routes.get("/api/sessions/:id", { schema: { params: sessionParams } }, async ({ params }) => {
    const session = await requireSession(db, params.id, userId);
    const frozen = await prompts.readFrozen(session.systemPromptHash);
    return {
      ...sessionDTO(session, contextWindow),
      systemPrompt: frozen?.prompt ?? null,
      snapshotMemory: frozen?.snapshotMemory ?? null,
    };
  });

  routes.patch("/api/sessions/:id", {
    schema: {
      params: sessionParams,
      body: z.object({ title: title.optional(), permissionMode: permissionMode.optional() }),
    },
  }, async ({ params, body }) => {
    const [session] = await db.update(sessions).set({ ...body, updatedAt: new Date() })
      .where(and(eq(sessions.id, params.id), eq(sessions.userId, userId))).returning();
    if (!session) throw new ApiError(404, "NOT_FOUND", "会话不存在");
    return sessionDTO(session, contextWindow);
  });

  routes.delete("/api/sessions/:id", { schema: { params: sessionParams } }, async ({ params }) => {
    await activeTurns.duringDelete(params.id, async () => {
      await requireSession(db, params.id, userId);
      await releaseEnvironment(params.id);
      await deleteSession(db, params.id, userId);
    });
    return { deleted: true, id: params.id };
  });

  routes.get("/api/sessions/:id/messages", {
    schema: { params: sessionParams, querystring: z.object({ includeCompacted: flag }) },
  }, async ({ params, query }) => {
    await requireSession(db, params.id, userId);
    const rows = await db.select({ ...messageColumns, toolCalls: toolCallsJson }).from(messages).where(and(
      eq(messages.sessionId, params.id), query.includeCompacted ? undefined : eq(messages.isCompacted, false),
    )).orderBy(asc(messages.seq));
    return { messages: rows };
  });

  routes.get("/api/archives/:archiveId", {
    schema: { params: z.object({ archiveId: id }) },
  }, async ({ params }) => {
    const [archive] = await db.select().from(prunedToolArchives).where(eq(prunedToolArchives.id, params.archiveId));
    if (!archive) throw new ApiError(404, "NOT_FOUND", "工具输出归档不存在");
    await requireSession(db, archive.sessionId, userId);
    return archive;
  });

  routes.get("/api/sessions/:id/files", {
    schema: { params: sessionParams, querystring: z.object({
      path: z.string().max(4096).refine((value) => !value.includes("\0")).default("."),
      mode: z.enum(["tree", "content"]).default("tree"),
    }) },
  }, async ({ params, query }) => {
    const session = await requireSession(db, params.id, userId);
    await scopedWorkspace(session.workspacePath, config.WORKSPACE_ACCESS_ROOT);
    return browseWorkspace(session.workspacePath, query.path, query.mode);
  });

  routes.get("/api/sessions/:id/todos", { schema: { params: sessionParams } }, async ({ params }) => {
    await requireSession(db, params.id, userId);
    const rows = await db.select().from(todos).where(eq(todos.sessionId, params.id))
      .orderBy(asc(todos.sortOrder), asc(todos.itemKey));
    return { todos: rows };
  });
}

// 清除会话拥有的记录，同时保留只引用来源会话的记忆和定时任务记录。
async function deleteSession(db: Database, id: string, userId: string) {
  await db.transaction(async (tx) => {
    const [child] = await tx.select({ id: sessions.id }).from(sessions).where(and(
      eq(sessions.userId, userId), ne(sessions.id, id), or(eq(sessions.lineageRootId, id), eq(sessions.parentSessionId, id)),
    )).limit(1);
    if (child) throw new ApiError(409, "CONFLICT", "会话仍有血缘分支");
    const [row] = await tx.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, userId)))
      .returning({ id: sessions.id });
    if (!row) throw new ApiError(404, "NOT_FOUND", "会话不存在");
    await tx.delete(messages).where(eq(messages.sessionId, id));
    await tx.delete(prunedToolArchives).where(eq(prunedToolArchives.sessionId, id));
    await tx.delete(todos).where(eq(todos.sessionId, id));
    await tx.delete(toolApprovals).where(eq(toolApprovals.sessionId, id));
    await tx.delete(traceEvents).where(eq(traceEvents.sessionId, id));
    await tx.update(memoryEntries).set({ sourceSessionId: null }).where(eq(memoryEntries.sourceSessionId, id));
    await tx.update(externalMemories).set({ sessionId: null }).where(eq(externalMemories.sessionId, id));
    await tx.update(cronRuns).set({ sessionId: null }).where(eq(cronRuns.sessionId, id));
  });
}
