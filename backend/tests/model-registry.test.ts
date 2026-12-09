import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, resolveProjectPath, type Config } from "../src/config.js";
import { ModelClient } from "../src/core/model-client.js";
import { ModelRegistry } from "../src/core/model-registry.js";
import { createDatabase } from "../src/db/client.js";

const upstream = Fastify();
const calls: { url: string; authorization?: string; model?: string; maxTokens?: number }[] = [];
let root: string;
let baseUrl: string;
let app: ReturnType<typeof createApp>;
let config: Config;
let origin: string;

for (const prefix of ["/v1", "/other"]) {
  upstream.get(prefix + "/models", (request) => {
    calls.push({ url: request.url, authorization: request.headers.authorization });
    return { object: "list", data: [{ id: "zeta", owned_by: "team-z" }, { id: "alpha", owned_by: "team-a" }] };
  });
  upstream.post<{ Body: { model: string; max_tokens: number; stream?: boolean } }>(prefix + "/chat/completions", (request, reply) => {
    const { model, max_tokens: maxTokens, stream } = request.body;
    calls.push({ url: request.url, authorization: request.headers.authorization, model, maxTokens });
    if (model === "missing") return reply.code(404).send({ error: { message: request.headers.authorization } });
    if (!stream) return { model, choices: [{ message: { role: "assistant", content: "YES" }, finish_reason: "stop" }] };
    const chunks = [
      { model, choices: [{ index: 0, delta: { content: "收到" }, finish_reason: "stop" }] },
      { model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
    ];
    return reply.type("text/event-stream").send(chunks.map((chunk) => "data: " + JSON.stringify(chunk) + "\n\n").join("") + "data: [DONE]\n\n");
  });
}

beforeAll(async () => {
  await mkdir(resolveProjectPath(".cache"), { recursive: true });
  root = await realpath(await mkdtemp(resolveProjectPath(".cache/flux-model-registry-")));
  baseUrl = (await upstream.listen({ port: 0, host: "127.0.0.1" })) + "/v1";
});

let directory: string;
beforeEach(async () => {
  calls.length = 0;
  directory = await mkdtemp(join(root, "test-"));
  config = { ...loadConfig(), LLM_BASE_URL: baseUrl, LLM_API_KEY: "sk-primary-01234567", LLM_MODEL: "primary",
    AUX_LLM_MODEL: "auxiliary", AUX_LLM_API_KEY: undefined, AUX_LLM_BASE_URL: baseUrl + "/",
    FALLBACK_LLM_MODEL: "fallback", FALLBACK_LLM_API_KEY: "sk-fallback-01234567", FALLBACK_LLM_BASE_URL: baseUrl,
    EVAL_JUDGE_MODEL: "primary", EVAL_JUDGE_API_KEY: undefined, EVAL_JUDGE_BASE_URL: undefined,
    LLM_CONTEXT_WINDOW: 32000, LLM_MAX_OUTPUT_TOKENS: 2048, EXECUTION_ENV: "local",
    DEFAULT_WORKSPACE_PATH: join(directory, "workspace"), SKILLS_DIR: join(directory, "skills"),
    SQLITE_DB_PATH: join(directory, "test.db") };
  app = createApp(config);
  origin = await app.listen({ port: 0, host: "127.0.0.1" });
});

afterEach(async () => {
  await app?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
afterAll(async () => {
  await upstream.close();
  if (root) await rm(root, { recursive: true, force: true });
});

const providers = "/api/models/providers";
const profiles = "/api/models/profiles";
async function overview() { return (await app.inject(providers)).json(); }
async function addProvider(apiKey = "sk-custom-76543210") {
  const response = await app.inject({ method: "POST", url: providers, payload: { name: "Custom", baseUrl, apiKey } });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
async function addProfile(providerId: string, input: object = {}) {
  const response = await app.inject({ method: "POST", url: profiles,
    payload: { providerId, name: "Local writer", modelId: "local-writer", ...input } });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}

test("空库按环境引导供应商及角色，重启引导保留已保存配置", async () => {
  const initial = await overview();
  expect(initial.providers).toHaveLength(2);
  const grouped = initial.providers.flatMap((item: { models: unknown[] }) => item.models);
  expect(grouped).toHaveLength(3);
  const { client, db } = createDatabase(config.SQLITE_DB_PATH);
  const registry = new ModelRegistry(db);
  try {
    const main = registry.resolvePrimary();
    expect(main.profile).toMatchObject({ modelId: "primary", contextWindow: 32000, maxOutputTokens: 2048 });
    expect(registry.resolveRole("auxiliary").provider.id).toBe(main.provider.id);
    expect(registry.resolveRole("fallback")?.provider.id).not.toBe(main.provider.id);
    expect(registry.resolveRole("judge").profile.id).toBe(main.profile.id);
    registry.bootstrapFromEnv({ ...config, LLM_MODEL: "never-overwrite" });
    expect(await overview()).toEqual(initial);
    expect(JSON.stringify(initial)).not.toContain(config.LLM_API_KEY);
  } finally { client.close(); }
});

test("供应商密钥脱敏、保留和显式清空，连接测试与模型列表走真实 HTTP", async () => {
  const provider = await addProvider();
  const url = providers + "/" + provider.id;
  expect(provider).toMatchObject({ hasApiKey: true, apiKeyMasked: "sk-cust...3210" });
  expect(provider).not.toHaveProperty("apiKey");
  for (const payload of [{ name: "Updated" }, { apiKey: "" }]) {
    const update = await app.inject({ method: "PATCH", url, payload });
    expect(update.statusCode, update.body).toBe(200);
    expect(update.json().apiKeyMasked).toBe(provider.apiKeyMasked);
  }
  const discovery = await app.inject({ method: "POST", url: url + "/discover" });
  expect(discovery.json()).toEqual({ providerId: provider.id, models: [
    { id: "alpha", ownedBy: "team-a" }, { id: "zeta", ownedBy: "team-z" },
  ] });
  expect(calls.at(-1)?.authorization).toBe("Bearer sk-custom-76543210");
  const profile = await addProfile(provider.id);
  const saved = await app.inject({ method: "POST", url: profiles + "/" + profile.id + "/test" });
  expect(saved.json()).toMatchObject({ ok: true, resolvedModel: profile.modelId, error: null });
  expect(calls.at(-1)).toMatchObject({ model: profile.modelId, maxTokens: 16, authorization: "Bearer sk-custom-76543210" });
  const draft = await app.inject({ method: "POST", url: "/api/models/test",
    payload: { providerId: provider.id, baseUrl, modelId: "missing" } });
  expect(draft.json()).toMatchObject({ ok: false, resolvedModel: null, error: expect.stringContaining("404") });
  expect(draft.body).not.toContain("sk-custom-76543210");
  expect(calls.at(-1)?.authorization).toBe("Bearer sk-custom-76543210");
  const rejected = await app.inject({ method: "POST", url: "/api/models/test",
    payload: { providerId: provider.id, baseUrl: "http://127.0.0.1:1/v1", modelId: "alpha" } });
  expect(rejected.statusCode).toBe(400);
  const cleared = await app.inject({ method: "PATCH", url, payload: { clearApiKey: true } });
  expect(cleared.json()).toMatchObject({ hasApiKey: false, apiKeyMasked: "" });
  const open = await app.inject({ method: "POST", url: url + "/discover" });
  expect(open.statusCode, open.body).toBe(200);
  expect(calls.at(-1)?.authorization).toBeUndefined();
});

test("默认角色原子切换，主模型受保护，删除普通模型和供应商清除会话绑定", async () => {
  const initial = (await overview()).defaults;
  expect((await app.inject({ method: "DELETE", url: profiles + "/" + initial.primaryProfileId })).statusCode).toBe(409);
  const provider = await addProvider();
  const profile = await addProfile(provider.id);
  const url = profiles + "/" + profile.id;
  const changed = await app.inject({ method: "PATCH", url, payload: { isDefaultPrimary: true, isDefaultAuxiliary: true,
    isDefaultFallback: true, isDefaultJudge: true } });
  expect(changed.statusCode, changed.body).toBe(200);
  const assignments = await overview();
  expect(Object.values(assignments.defaults)).toEqual(Array(4).fill(profile.id));
  const enabled = assignments.providers.flatMap((item: { models: unknown[] }) => item.models);
  expect(enabled.filter((item: { isDefaultPrimary: boolean }) => item.isDefaultPrimary)).toHaveLength(1);
  for (const payload of [{ enabled: false }, { isDefaultPrimary: false }]) {
    expect((await app.inject({ method: "PATCH", url, payload })).statusCode).toBe(409);
  }
  expect((await app.inject({ method: "DELETE", url: providers + "/" + provider.id })).statusCode).toBe(409);
  expect((await app.inject({ method: "PATCH", url: providers + "/" + provider.id, payload: { enabled: false } })).statusCode).toBe(409);
  expect((await app.inject({ method: "PATCH", url: profiles + "/" + initial.primaryProfileId,
    payload: { isDefaultPrimary: true } })).statusCode).toBe(200);

  const other = await addProfile(provider.id, { modelId: "other-writer" });
  for (const id of [profile.id, other.id]) {
    const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { modelProfileId: id } });
    expect(created.statusCode, created.body).toBe(201);
  }
  expect((await app.inject({ method: "PATCH", url: providers + "/" + provider.id, payload: { enabled: false } })).statusCode).toBe(200);
  expect((await app.inject({ method: "PATCH", url, payload: { isDefaultPrimary: true } })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/sessions", payload: { modelProfileId: profile.id } })).statusCode).toBe(400);
  const fallback = (await app.inject("/api/sessions")).json().sessions;
  expect(fallback).toHaveLength(2);
  expect(fallback.every((item: { effectiveModelProfileId: string }) => item.effectiveModelProfileId === initial.primaryProfileId)).toBe(true);
  expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(200);
  expect((await app.inject({ method: "DELETE", url: providers + "/" + provider.id })).statusCode).toBe(200);
  const sessions = (await app.inject("/api/sessions")).json().sessions;
  expect(sessions.every((item: { modelProfileId: string | null }) => item.modelProfileId === null)).toBe(true);
});

test("会话模型控制流式路由和独立 Token 上限，供应商更新即时生效", async () => {
  const provider = await addProvider();
  const profile = await addProfile(provider.id, { contextWindow: 24000, maxOutputTokens: 3072 });
  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { title: "动态模型" } });
  const first = created.json();
  const url = "/api/sessions/" + first.id;
  const switched = await app.inject({ method: "PATCH", url, payload: { modelProfileId: profile.id } });
  expect(switched.statusCode, switched.body).toBe(200);
  expect(switched.json()).toMatchObject({ modelProfileId: profile.id, effectiveModelProfileId: profile.id,
    modelName: profile.name, modelId: profile.modelId, contextWindow: 24000, systemPromptHash: first.systemPromptHash });
  const turn = async () => {
    const response = await fetch(origin + url + "/turns", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "继续" }), signal: AbortSignal.timeout(10000) });
    return response.text();
  };
  expect(await turn()).toContain('"contextWindow":24000');
  expect(calls.at(-1)).toMatchObject({ url: "/v1/chat/completions", model: profile.modelId, maxTokens: 3072 });
  expect((await app.inject({ method: "PATCH", url: providers + "/" + provider.id,
    payload: { baseUrl: new URL("/other", baseUrl).href, apiKey: "sk-updated-00000000" } })).statusCode).toBe(200);
  expect((await app.inject({ method: "PATCH", url: profiles + "/" + profile.id,
    payload: { contextWindow: 48000, maxOutputTokens: 4096, isDefaultPrimary: true, isDefaultAuxiliary: true, isDefaultJudge: true } })).statusCode).toBe(200);
  expect((await app.inject("/api/health")).json()).toMatchObject({ model: profile.modelId, auxModel: profile.modelId, contextWindow: 48000 });
  expect((await app.inject({ method: "PATCH", url, payload: { modelProfileId: null } })).json().modelProfileId).toBeNull();
  expect(await turn()).toContain('"contextWindow":48000');
  expect(calls.at(-1)).toMatchObject({ url: "/other/chat/completions", model: profile.modelId,
    maxTokens: 4096, authorization: "Bearer sk-updated-00000000" });
  const { client, db } = createDatabase(config.SQLITE_DB_PATH);
  try {
    const model = new ModelClient(new ModelRegistry(db));
    const prompt = [{ role: "user", content: "核对" }] as const;
    expect(await model.auxiliary([...prompt], AbortSignal.timeout(5000), 32)).toBe("YES");
    expect(calls.at(-1)).toMatchObject({ model: profile.modelId, maxTokens: 32 });
    expect(await model.judge([...prompt], AbortSignal.timeout(5000))).toEqual({ model: profile.modelId, passed: true });
  } finally { client.close(); }
});
