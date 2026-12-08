import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, resolveProjectPath } from "../src/config.js";
import { ModelClient } from "../src/core/model-client.js";
import { TraceRecorder } from "../src/core/trace-recorder.js";
import { createDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { messages, prunedToolArchives, todos } from "../src/db/schema.js";
import * as schema from "../src/db/schema.js";
import { PgVectorMemoryProvider } from "../src/memory/providers/pgvector-provider.js";

const config = { ...loadConfig(), DEFAULT_USER_ID: `api-test-${randomUUID()}` };
const { client, db } = createDatabase(config.DATABASE_URL);
const app = createApp(config);
let workspace: string;
let sessionId: string;

beforeAll(async () => {
  await mkdir(resolveProjectPath(".cache"), { recursive: true });
  workspace = await mkdtemp(resolveProjectPath(".cache/flux-api-"));
  await writeFile(join(workspace, "README.md"), "工作区预览");
  await writeFile(join(workspace, "large.txt"), "a".repeat(200 * 1024 - 1) + "中文");
  await symlink(resolveProjectPath("docs/project-plan.md"), join(workspace, "external-link"));
  await app.ready();

  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: {
    title: "集成测试", workspacePath: workspace, source: "web", permissionMode: "tiered",
  } });
  expect(created.statusCode, created.body).toBe(201);
  sessionId = created.json().id;
});

afterAll(async () => {
  try {
    if (sessionId) await app.inject({ method: "DELETE", url: `/api/sessions/${sessionId}` });
  } finally {
    await app.close();
    await client.end();
    if (workspace) await rm(workspace, { recursive: true, force: true });
  }
});

test("真实迁移可重复执行，业务表包含索引且无物理外键", async () => {
  await Promise.all([migrate(client), migrate(client)]);
  const names = await client<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
  `;
  expect(names.map((row) => row.tablename)).toEqual([
    "cron_jobs", "cron_runs", "eval_runs", "external_memories", "memory_entries", "messages",
    "pruned_tool_archives", "sessions", "system_prompts", "todos", "tool_approvals", "trace_events",
  ]);
  const foreignKeys = await client`
    SELECT constraint_name FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND constraint_type = 'FOREIGN KEY'
  `;
  expect(foreignKeys).toEqual([]);
  const indexes = await client<{ indexdef: string }[]>`
    SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('messages','external_memories','todos')
  `;
  for (const expected of [
    /hnsw \(embedding vector_cosine_ops\)/u, /gin \(content gin_trgm_ops\)/u, /gin \(search_tsv\)/u,
    /UNIQUE INDEX .+ \(session_id, seq\)/u, /UNIQUE INDEX .+ \(session_id, item_key\)/u,
  ]) {
    expect(indexes.some((row) => expected.test(row.indexdef))).toBe(true);
  }
});

test("HNSW 候选不足时按距离返回符合用户与状态条件的记忆", async () => {
  const isolated = postgres(config.DATABASE_URL, { max: 1 });
  try {
    await isolated`CREATE TEMP TABLE external_memories (LIKE public.external_memories INCLUDING ALL)`;
    await isolated`INSERT INTO external_memories (id, user_id, fact_text, status, embedding)
      SELECT 'near-' || i, CASE WHEN i % 3 = 0 THEN 'other' ELSE 'owner' END,
        'nearby', CASE i % 3 WHEN 0 THEN 'active' WHEN 1 THEN 'superseded' ELSE 'deleted' END,
        ('[1,' || (i / 100000.0)::text || repeat(',0', 382) || ']')::vector
      FROM generate_series(1, 480) AS i`;
    await isolated`INSERT INTO external_memories (id, user_id, fact_text, status, embedding)
      SELECT 'eligible-' || i, 'owner', 'eligible', 'active',
        ('[1,' || i::text || repeat(',0', 382) || ']')::vector
      FROM generate_series(1, 12) AS i`;
    await isolated`ANALYZE external_memories`;
    // 固定查询计划，确保小规模测试数据也经过 HNSW 候选扫描。
    await isolated`SET enable_sort = off`;
    await isolated`SET hnsw.iterative_scan = 'off'`;
    const vector = [1, ...Array<number>(383).fill(0)];
    const indexed = await isolated`SELECT id FROM external_memories WHERE user_id = 'owner' AND status = 'active'
      ORDER BY embedding <=> ${JSON.stringify(vector)}::vector LIMIT 5`;
    expect(indexed).toHaveLength(0);

    const provider = new PgVectorMemoryProvider(drizzle(isolated, { schema }), new ModelClient(config), config);
    const results = await provider["nearest"]("owner", vector, "active", 5);
    expect(results.map(({ id }) => id)).toEqual(["eligible-1", "eligible-2", "eligible-3", "eligible-4", "eligible-5"]);
    expect(results.map(({ score }) => score)).toEqual([1, 2, 3, 4, 5].map((value) =>
      expect.closeTo(1 / Math.hypot(1, value), 6)));
    expect(await provider["nearest"]("missing", vector, "active", 5)).toEqual([]);
  } finally {
    await isolated.end();
  }
});

test("会话、工作区、消息、归档和待办经真实 HTTP handler 读写", async () => {
  const base = `/api/sessions/${sessionId}`;
  expect((await app.inject("/api/health")).json()).toMatchObject({ status: "ok", database: "connected" });
  const list = await app.inject("/api/sessions?includeCron=false&limit=1");
  expect(list.json().sessions).toMatchObject([{ id: sessionId, title: "集成测试" }]);
  const detail = await app.inject(base);
  expect(detail.json()).toMatchObject({ id: sessionId, systemPromptHash: expect.any(String),
    snapshotMemory: { memoryBlock: "", userBlock: "" } });
  expect(detail.json().systemPrompt).toContain("# Stable");

  expect((await app.inject({ method: "PATCH", url: base, payload: { permissionMode: "wrong" } })).json())
    .toMatchObject({ error: { code: "VALIDATION_ERROR", details: { issues: expect.any(Array) } } });
  expect((await app.inject({ method: "PATCH", url: base, payload: { title: "更新标题", permissionMode: "full_access" } })).json())
    .toMatchObject({ title: "更新标题", permissionMode: "full_access" });
  expect((await app.inject(`${base}/files`)).json().entries.map((item: { name: string }) => item.name)).toEqual(["README.md", "large.txt"]);
  expect((await app.inject(`${base}/files?mode=content&path=README.md`)).json())
    .toMatchObject({ content: "工作区预览", truncated: false });
  expect((await app.inject(`${base}/files?mode=content&path=large.txt`)).json())
    .toMatchObject({ content: "a".repeat(200 * 1024 - 1), truncated: true, size: 200 * 1024 + 5 });
  expect((await app.inject(`${base}/files?mode=content&path=external-link`)).statusCode).toBe(400);
  expect((await app.inject(`${base}/files?path=..%2Fdocs`)).statusCode).toBe(400);

  const turnId = `turn_${randomUUID()}`;
  const callId = "call_testing";
  const archived = `arch_${randomUUID()}`;
  const toolMessageId = `msg_${randomUUID()}`;
  const rawOutput = "apple ".repeat(1366) + "pear";
  await db.insert(messages).values([
    { id: `msg_${randomUUID()}`, sessionId, turnId, seq: 1, role: "user", content: "列出目录", isCompacted: true },
    { id: `msg_${randomUUID()}`, sessionId, turnId, seq: 2, role: "assistant", content: "",
      toolCallsJson: [{ id: callId, name: "list_dir", arguments: "{}" }] },
    { id: toolMessageId, sessionId, turnId, seq: 3, role: "tool", content: rawOutput,
      toolName: "list_dir", toolCallId: callId, prunedArchiveId: archived },
  ]);
  await db.insert(prunedToolArchives).values({
    id: archived, sessionId, messageId: toolMessageId, toolName: "list_dir", rawOutput, charCount: rawOutput.length,
  });
  await db.insert(todos).values({ id: `todo_${randomUUID()}`, sessionId, itemKey: "step-1", content: "读取目录" });

  const all = (await app.inject(`${base}/messages`)).json().messages;
  expect(all.map((row: { seq: number }) => row.seq)).toEqual([1, 2, 3]);
  const active = (await app.inject(`${base}/messages?includeCompacted=false`)).json().messages;
  expect(active).toMatchObject([{ seq: 2, toolCalls: [{ id: callId }] }, { seq: 3, toolCallId: callId, content: rawOutput }]);
  expect(active[1]).not.toHaveProperty("searchTsv");
  expect((await app.inject(`/api/archives/${archived}`)).json()).toMatchObject({ rawOutput, messageId: toolMessageId });
  expect((await app.inject(`${base}/todos`)).json()).toMatchObject({ todos: [{ content: "读取目录" }] });

  const [fts] = await client<{ apple: boolean; pear: boolean }[]>`
    SELECT search_tsv @@ to_tsquery('english', 'apple') AS apple,
           search_tsv @@ to_tsquery('english', 'pear') AS pear
    FROM messages WHERE id = ${toolMessageId}
  `;
  expect(fts).toEqual({ apple: true, pear: false });

  const trace = new TraceRecorder(db, sessionId, turnId);
  trace.record("model_response", { inputTokens: 10, outputTokens: 2, cachedTokens: 4 });
  trace.record("turn_finished", { exitReason: "completed" });
  await trace.flush();
  expect((await app.inject(`/api/traces/${turnId}`)).json()).toMatchObject({ sessionId, events: [
    { seq: 1, payload: { inputTokens: 10 } }, { seq: 2, payload: { exitReason: "completed" } },
  ] });
  const listTraces = await app.inject(`${base}/traces`);
  expect(listTraces.statusCode, listTraces.body).toBe(200);
  expect(listTraces.json().turns).toMatchObject([
    { turnId, eventCount: 2, exitReason: "completed", inputTokens: 10, outputTokens: 2, cachedTokens: 4 },
  ]);
  const exported = await app.inject(`/api/traces/${turnId}?format=jsonl`);
  expect(exported.headers["content-type"]).toMatch(/^application\/x-ndjson/u);
  expect(exported.body.trim().split("\n").map((line) => JSON.parse(line).seq)).toEqual([1, 2]);
  expect((await app.inject({ method: "POST", url: `${base}/abort` })).json()).toEqual({ aborted: false, turnId: null });
});

test("删除会话后同时清除其所属消息和轨迹", async () => {
  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { workspacePath: workspace } });
  expect(created.statusCode, created.body).toBe(201);
  const id: string = created.json().id;
  const turnId = `turn_${randomUUID()}`;
  const base = `/api/sessions/${id}`;
  try {
    await db.insert(messages).values({ id: `msg_${randomUUID()}`, sessionId: id, turnId, seq: 1, role: "user", content: "删除验证" });
    const trace = new TraceRecorder(db, id, turnId);
    trace.record("turn_finished", { exitReason: "completed" });
    await trace.flush();

    expect((await app.inject({ method: "DELETE", url: base })).json()).toEqual({ deleted: true, id });
    expect((await app.inject(base)).statusCode).toBe(404);
    expect(await client`SELECT id FROM messages WHERE session_id = ${id}`).toHaveLength(0);
    expect((await app.inject(`/api/traces/${turnId}`)).json()).toEqual({ turnId, sessionId: null, events: [] });
  } finally {
    await app.inject({ method: "DELETE", url: base });
  }
});
