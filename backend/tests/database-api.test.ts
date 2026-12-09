import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, resolveProjectPath } from "../src/config.js";
import { ModelClient } from "../src/core/model-client.js";
import { ModelRegistry } from "../src/core/model-registry.js";
import { TraceRecorder } from "../src/core/trace-recorder.js";
import { createDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { messages, prunedToolArchives, todos } from "../src/db/schema.js";
import { SQLiteVectorMemoryProvider } from "../src/memory/providers/sqlite-vector-provider.js";

let config = { ...loadConfig(), EXECUTION_ENV: "local" as const, DEFAULT_USER_ID: `api-test-${randomUUID()}` };
let database: ReturnType<typeof createDatabase>;
let client: typeof database.client;
let db: typeof database.db;
let app: ReturnType<typeof createApp>;
let directory: string;
let workspace: string;
let sessionId: string;

beforeAll(async () => {
  await mkdir(resolveProjectPath(".cache"), { recursive: true });
  directory = await realpath(await mkdtemp(resolveProjectPath(".cache/flux-api-")));
  workspace = join(directory, "workspace");
  await mkdir(workspace);
  config = { ...config, SQLITE_DB_PATH: join(directory, "test.db"), DEFAULT_WORKSPACE_PATH: workspace, SKILLS_DIR: join(directory, "skills") };
  database = createDatabase(config.SQLITE_DB_PATH);
  ({ client, db } = database);
  app = createApp(config);
  await writeFile(join(workspace, "README.md"), "工作区预览");
  await writeFile(join(workspace, "large.txt"), "a".repeat(200 * 1024 - 1) + "中文");
  await symlink(resolveProjectPath("docs/project-plan.md"), join(workspace, "external-link"));
  await app.ready();

  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: {
    title: "集成测试", workspacePath: workspace, source: "web",
  } });
  expect(created.statusCode, created.body).toBe(201);
  sessionId = created.json().id;
});

afterAll(async () => {
  try {
    if (sessionId) await app.inject({ method: "DELETE", url: `/api/sessions/${sessionId}` });
  } finally {
    await app?.close();
    client?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite 迁移可重复执行，包含 14 张业务表及 FTS5 索引", () => {
  migrate(client);
  migrate(client);
  expect(client.pragma("journal_mode", { simple: true })).toBe("wal");
  expect(client.pragma("busy_timeout", { simple: true })).toBe(5000);
  expect(client.pragma("synchronous", { simple: true })).toBe(1);
  const tables = client.prepare(`SELECT name FROM pragma_table_list
    WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).pluck().all();
  expect(tables).toEqual([
    "cron_jobs", "cron_runs", "eval_runs", "external_memories", "memory_entries", "messages", "model_profiles", "model_providers",
    "pruned_tool_archives", "sessions", "system_prompts", "todos", "tool_approvals", "trace_events",
  ]);
  for (const table of tables) expect(client.prepare("SELECT * FROM pragma_foreign_key_list(?)").all(table)).toEqual([]);
  const names = client.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table', 'index', 'trigger')").pluck().all();
  expect(names).toEqual(expect.arrayContaining(["messages_fts", "messages_fts_trigram", "messages_fts_insert",
    "messages_fts_update", "messages_fts_delete", "messages_session_seq_uq", "todos_session_item_uq"]));
});

test("旧会话升级为 normal，保留其他模式和冻结提示词", () => {
  const { client: legacy } = createDatabase(join(directory, "legacy.db"));
  try {
    legacy.exec(`CREATE TABLE sessions (
      id text PRIMARY KEY, permission_mode text NOT NULL DEFAULT 'tiered', system_prompt_hash text
    );
    INSERT INTO sessions (id, system_prompt_hash) VALUES ('old', 'frozen');
    INSERT INTO sessions VALUES ('full', 'full_access', 'full-frozen');
    PRAGMA user_version = 1;`);
    migrate(legacy);
    migrate(legacy);
    expect(legacy.pragma("user_version", { simple: true })).toBe(3);
    expect(legacy.prepare("SELECT id, permission_mode, system_prompt_hash FROM sessions ORDER BY id").all()).toEqual([
      { id: "full", permission_mode: "full_access", system_prompt_hash: "full-frozen" },
      { id: "old", permission_mode: "normal", system_prompt_hash: "frozen" },
    ]);
  } finally {
    legacy.close();
  }
});

test("默认模式为 normal，切换四种模式保留冻结提示词", async () => {
  const url = "/api/sessions/" + sessionId;
  const initial = (await app.inject(url)).json();
  expect(initial.permissionMode).toBe("normal");
  expect(initial.systemPromptHash).toMatch(/^[a-f0-9]{64}$/u);
  for (const permissionMode of ["ask", "plan", "full_access", "normal"]) {
    const result = await app.inject({ method: "PATCH", url, payload: { permissionMode } });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ permissionMode, systemPromptHash: initial.systemPromptHash });
    expect((await app.inject(url)).json().systemPrompt).toBe(initial.systemPrompt);
  }
});

test("精确向量检索按余弦相似度排序并隔离用户和状态", async () => {
  const provider = new SQLiteVectorMemoryProvider(db, new ModelClient(new ModelRegistry(db)), config);
  const vector = (value: number) => [1, value, ...Array<number>(382).fill(0)];
  const save = (owner: string, text: string, value: number) => provider["save"](owner, null, text, vector(value), null);
  const first = await save("owner", "最近", 1);
  const second = await save("owner", "次近", 2);
  await save("owner", "较远", 3);
  await save("other", "其他用户", 0);
  const gone = await save("owner", "删除条目", 0);
  await provider.remove("owner", gone.id);
  await save("owner", "旧条目", 0);
  client.prepare("UPDATE external_memories SET status = 'superseded' WHERE fact_text = ?").run("旧条目");
  expect(client.prepare("SELECT length(embedding) FROM external_memories WHERE id = ?").pluck().get(first.id)).toBe(1536);
  const matches = await provider["nearest"]("owner", vector(0), "active", 2);
  expect(matches.map(({ id }) => id)).toEqual([first.id, second.id]);
  expect(matches.map(({ score }) => score)).toEqual([expect.closeTo(1 / Math.sqrt(2), 6), expect.closeTo(1 / Math.sqrt(5), 6)]);
  expect(await provider.search("missing", "查询", "active", 5, new AbortController().signal)).toEqual([]);
});

test("本机目录浏览支持主目录、隐藏目录与路径规范化", async () => {
  const home = await realpath(homedir());
  const dirs = (path: string, showHidden?: string) => app.inject({
    url: "/api/filesystem/dirs", query: { path, ...(showHidden ? { showHidden } : {}) },
  });
  expect((await dirs("~")).json()).toMatchObject({ homePath: home, currentPath: home });
  const base = join(directory, "directory-browser");
  await mkdir(base);
  await mkdir(join(base, ".hidden"));
  await mkdir(join(base, "b"));
  await mkdir(join(base, "a"));
  await writeFile(join(base, "file.txt"), "文件");
  await symlink(join(base, "missing"), join(base, "unavailable"));
  expect((await dirs(base)).json()).toEqual({ homePath: home, currentPath: base, parentPath: directory,
    entries: [{ name: "a", path: join(base, "a") }, { name: "b", path: join(base, "b") }] });
  expect((await dirs(base, "true")).json().entries).toHaveLength(3);
  expect((await dirs(join(base, "missing"))).statusCode).toBe(404);
  expect((await dirs(base, "1")).statusCode).toBe(400);
  const link = join(directory, "linked-workspace");
  await symlink(base, link);
  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { workspacePath: link } });
  expect(created.statusCode, created.body).toBe(201);
  expect(created.json()).toMatchObject({ workspacePath: base });
});

test("会话、工作区、消息、归档和待办经真实 HTTP handler 读写", async () => {
  const base = `/api/sessions/${sessionId}`;
  expect((await app.inject("/api/health")).json()).toMatchObject({ status: "ok", database: "connected" });
  const list = await app.inject("/api/sessions?includeCron=false");
  expect(list.json().sessions).toContainEqual(expect.objectContaining({ id: sessionId, title: "集成测试" }));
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

  for (const table of ["messages_fts", "messages_fts_trigram"]) {
    const matches = client.prepare(`SELECT rowid FROM ${table}
      WHERE ${table} MATCH ? AND rowid = (SELECT rowid FROM messages WHERE id = ?)`);
    expect(matches.all("apple", toolMessageId)).toHaveLength(1);
    expect(matches.all("pear", toolMessageId)).toHaveLength(0);
    client.prepare("UPDATE messages SET content = ? WHERE id = ?").run("plums", toolMessageId);
    expect(matches.all("apple", toolMessageId)).toHaveLength(0);
    expect(matches.all("plums", toolMessageId)).toHaveLength(1);
    client.prepare("UPDATE messages SET content = ? WHERE id = ?").run(rawOutput, toolMessageId);
  }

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
    await db.insert(messages).values({ id: `msg_${randomUUID()}`, sessionId: id, turnId, seq: 1, role: "user", content: "erasefixture" });
    const trace = new TraceRecorder(db, id, turnId);
    trace.record("turn_finished", { exitReason: "completed" });
    await trace.flush();

    expect((await app.inject({ method: "DELETE", url: base })).json()).toEqual({ deleted: true, id });
    expect((await app.inject(base)).statusCode).toBe(404);
    expect(client.prepare("SELECT id FROM messages WHERE session_id = ?").all(id)).toHaveLength(0);
    expect(client.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'erasefixture'").all()).toHaveLength(0);
    expect(client.prepare("SELECT rowid FROM messages_fts_trigram WHERE messages_fts_trigram MATCH 'erasefixture'").all()).toHaveLength(0);
    expect((await app.inject(`/api/traces/${turnId}`)).json()).toEqual({ turnId, sessionId: null, events: [] });
  } finally {
    await app.inject({ method: "DELETE", url: base });
  }
});
