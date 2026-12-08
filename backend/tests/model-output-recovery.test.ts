import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import Fastify from "fastify";
import type { ChatCompletionChunk, ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, resolveProjectPath } from "../src/config.js";

type Choice = ChatCompletionChunk["choices"][number];

const upstream = Fastify();
const responses: Choice[][] = [];
const requests: ChatCompletionCreateParamsStreaming[] = [];
let directory: string;
let workspace: string;
let app: ReturnType<typeof createApp>;
let origin: string;

upstream.post<{ Body: ChatCompletionCreateParamsStreaming }>("/v1/chat/completions", (request, reply) => {
  requests.push(request.body);
  const chunks = responses.shift();
  if (!chunks) return reply.code(400).send({ error: { message: "收到超出预期的模型请求" } });
  const envelopes = chunks.map((choice) => ({ choices: [choice] }));
  const usage = { choices: [], usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } };
  const stream = [...envelopes, usage].map((chunk) => "data: " + JSON.stringify(chunk) + "\n\n").join("");
  return reply.type("text/event-stream").send(stream + "data: [DONE]\n\n");
});

beforeAll(async () => {
  await mkdir(resolveProjectPath(".cache"), { recursive: true });
  directory = await realpath(await mkdtemp(resolveProjectPath(".cache/flux-recovery-")));
  workspace = join(directory, "workspace");
  const address = await upstream.listen({ host: "127.0.0.1", port: 0 });
  app = createApp({ ...loadConfig(), EXECUTION_ENV: "local", LLM_BASE_URL: address + "/v1",
    LLM_MAX_OUTPUT_TOKENS: 1234, FALLBACK_LLM_MODEL: undefined, DEFAULT_WORKSPACE_PATH: workspace,
    SQLITE_DB_PATH: join(directory, "test.db"), SKILLS_DIR: join(directory, "skills") });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});

beforeEach(() => { requests.length = 0; responses.length = 0; });

afterAll(async () => {
  await app?.close();
  await upstream.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function chunk(delta: Choice["delta"], finish_reason: Choice["finish_reason"]): Choice {
  return { index: 0, delta, finish_reason };
}
const clippedTool = chunk({ tool_calls: [{ index: 0, function: { arguments: '{"path":"fragment.html"' } }] }, "length");

function writeCall(id: string, content: string, append = false) {
  return chunk({ tool_calls: [{ index: 0, id, type: "function", function: {
    name: "write_file", arguments: JSON.stringify({ path: "board.html", content, append }),
  } }] }, "tool_calls");
}

async function run(maxIterations = 8) {
  const created = await app.inject({ method: "POST", url: "/api/sessions",
    payload: { title: "输出恢复测试", permissionMode: "full_access" } });
  expect(created.statusCode, created.body).toBe(201);
  const url = "/api/sessions/" + created.json().id;
  const response = await fetch(origin + url + "/turns", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: "继续", maxIterations }), signal: AbortSignal.timeout(10_000) });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  const history = (await app.inject(url + "/messages")).json().messages;
  const session = (await app.inject(url)).json();
  const trace = (await app.inject("/api/traces/" + history[0].turnId)).json().events;
  return { body, history, session, trace };
}

test("流式请求显式限制输出，截断的工具调用仅记录用量并恢复分段写入", async () => {
  responses.push([chunk({ content: "未提交前缀" }, null), clippedTool],
    [writeCall("base", "<main>")], [writeCall("append", "</main>", true)], [chunk({ content: "已完成" }, "stop")]);
  const { body, history, session, trace } = await run();
  expect(requests.map((request) => request.max_tokens)).toEqual([1234, 1234, 1234, 1234]);
  expect(requests[1]?.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("append: true") });
  expect(requests[2]?.messages.some((message) => String(message.content).includes("达到单次输出上限"))).toBe(false);
  expect(body).toContain('"iterationsUsed":4');
  expect(body).toContain('"exitReason":"completed"');
  expect(await readFile(join(workspace, "board.html"), "utf8")).toBe("<main></main>");
  expect(history.map((message: { role: string }) => message.role)).toEqual(["user", "assistant", "tool", "assistant", "tool", "assistant"]);
  expect(history[1]).toMatchObject({ content: "", toolCalls: [{ id: "base" }] });
  expect(history[3]).toMatchObject({ toolCalls: [{ id: "append" }] });
  expect(JSON.stringify(history)).not.toMatch(/fragment\.html|未提交前缀|达到单次输出上限/);
  expect(session.totalOutputTokens).toBe(12);
  expect(trace).toContainEqual(expect.objectContaining({ kind: "model_response",
    payload: expect.objectContaining({ finishReason: "length", outputTokens: 3, toolCallCount: 1 }) }));
});

test("两段截断正文逐次续写，最终只保存一条拼接后的回复", async () => {
  responses.push([chunk({ content: "第一段" }, "length")], [chunk({ content: "，第二段" }, "length")],
    [chunk({ content: "，第三段。" }, "stop")]);
  const { body, history, session } = await run();
  expect(requests).toHaveLength(3);
  expect(requests[1]?.messages.slice(-2)).toEqual([
    { role: "assistant", content: "第一段" }, { role: "user", content: expect.stringContaining("继续输出剩余内容") },
  ]);
  expect(requests[2]?.messages.at(-2)).toEqual({ role: "assistant", content: "，第二段" });
  expect(requests[2]?.tools).toBeUndefined();
  expect(body).toContain('"delta":"第一段"');
  expect(body).toContain('"delta":"，第二段"');
  expect(body).toContain('"delta":"，第三段。"');
  expect(body).toContain('"exitReason":"completed"');
  expect(history).toMatchObject([{ role: "user", content: "继续" }, { role: "assistant", content: "第一段，第二段，第三段。" }]);
  expect(session.totalOutputTokens).toBe(9);
});

test("第三次截断结束对话并返回 MODEL_INCOMPLETE", async () => {
  responses.push([clippedTool], [clippedTool], [clippedTool]);
  const { body, history, session } = await run();
  expect(requests).toHaveLength(3);
  expect(body).toContain('"code":"MODEL_INCOMPLETE"');
  expect(body).toContain('"exitReason":"failed"');
  expect(body).toContain('"iterationsUsed":3');
  expect(history).toMatchObject([{ role: "user", content: "继续" }]);
  expect(session.totalOutputTokens).toBe(9);
});

test("预算耗尽后的宽限请求遇到截断时直接报告 MODEL_INCOMPLETE", async () => {
  responses.push([clippedTool], [clippedTool]);
  const { body, history } = await run(1);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.tools).toBeUndefined();
  expect(body).toContain('"code":"MODEL_INCOMPLETE"');
  expect(body).toContain('"graceCallUsed":true');
  expect(body).toContain('"iterationsUsed":1');
  expect(history).toMatchObject([{ role: "user", content: "继续" }]);
});
