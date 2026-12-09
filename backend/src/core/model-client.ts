import { setTimeout as delay } from "node:timers/promises";
import { LRUCache } from "lru-cache";
import OpenAI from "openai";
import type {
  ChatCompletionChunk,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { ApiError } from "../errors.js";
import type { ModelRegistry, ModelProvider, ResolvedModel } from "./model-registry.js";
import type { ToolCall } from "../db/schema.js";

export type ModelUsage = { inputTokens: number; outputTokens: number; cachedTokens: number };
export type ModelResult = { text: string; toolCalls: ToolCall[]; usage: ModelUsage | null; finishReason: string | null };
type ToolDelta = NonNullable<ChatCompletionChunk.Choice.Delta["tool_calls"]>[number];
type ModelRoute = { client: OpenAI; model: string; deepSeek: boolean; maxOutputTokens: number };
type Connection = Pick<ModelProvider, "protocol" | "baseUrl" | "apiKey">;
type StreamInput = {
  modelProfileId?: string | null;
  primary?: ResolvedModel;
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionTool[];
  signal: AbortSignal;
  onDelta: (delta: string) => void;
  onAttempt: (route: { model: string; attempt: number; fallback: boolean }) => void;
  onRetryableFailure: () => void;
};

export class ToolCallAccumulator {
  #calls = new Map<number, ToolCall>();

  add(deltas: ToolDelta[]) {
    for (const delta of deltas) {
      const call = this.#calls.get(delta.index) ?? { id: "", name: "", arguments: "" };
      if (delta.id) call.id += delta.id;
      if (delta.function?.name) call.name += delta.function.name;
      if (delta.function?.arguments) call.arguments += delta.function.arguments;
      this.#calls.set(delta.index, call);
    }
  }

  finish(allowIncomplete = false): ToolCall[] {
    const calls = [...this.#calls].sort(([a], [b]) => a - b).map(([, call]) => ({ ...call }));
    if (!allowIncomplete && (calls.some((call) => !call.id || !call.name)
      || new Set(calls.map((call) => call.id)).size !== calls.length)) {
      throw new Error("模型返回了缺失或重复标识的工具调用");
    }
    return calls;
  }
}

export function readModelUsage(usage: ChatCompletionChunk["usage"]): ModelUsage | null {
  if (!usage) return null;
  const deepSeekUsage = usage as typeof usage & { prompt_cache_hit_tokens?: number };
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    cachedTokens: deepSeekUsage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0,
  };
}

function createClient({ baseUrl, apiKey }: Connection) {
  return new OpenAI({ baseURL: baseUrl, apiKey: apiKey || "unused", maxRetries: 0, timeout: 120_000,
    ...(apiKey ? {} : { defaultHeaders: { Authorization: null } }) });
}

function retryable(error: unknown) {
  return error instanceof OpenAI.APIConnectionError
    || (error instanceof OpenAI.APIError && (error.status === 429 || (error.status ?? 0) >= 500));
}

function retryDelay(error: unknown, attempt: number) {
  const header = error instanceof OpenAI.APIError ? error.headers?.get("retry-after") : null;
  const seconds = header !== null && header !== undefined ? Number(header) : NaN;
  const millis = Number.isFinite(seconds) ? seconds * 1000 : header ? Date.parse(header) - Date.now() : 0;
  return Math.min(10_000, Math.max(Number.isFinite(millis) ? millis : 0, 250 * 2 ** attempt));
}

export class ModelClient {
  readonly #clients = new LRUCache<string, { baseUrl: string; apiKey: string; updatedAt: number; client: OpenAI }>({ max: 128 });

  constructor(private readonly registry: ModelRegistry) {}

  resolvePrimary(profileId?: string | null) { return this.registry.resolvePrimary(profileId); }
  get auxiliaryModel() { return this.registry.resolveRole("auxiliary").profile.modelId; }

  // 已发送正文的流无法重播。只在对用户尚不可见时重试或切换模型。
  async stream(input: StreamInput): Promise<ModelResult> {
    const primary = input.primary ?? this.resolvePrimary(input.modelProfileId);
    const fallback = this.registry.resolveRole("fallback");
    const routes = [this.route(primary)];
    if (fallback && fallback.profile.id !== primary.profile.id) routes.push(this.route(fallback));
    let emitted = false;
    let lastError: unknown;
    for (const [routeIndex, route] of routes.entries()) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        input.signal.throwIfAborted();
        input.onAttempt({ model: route.model, attempt: attempt + 1, fallback: routeIndex > 0 });
        try {
          return await this.streamOnce(route, {
            ...input,
            onDelta: (delta) => {
              emitted = true;
              input.onDelta(delta);
            },
          });
        } catch (error) {
          input.signal.throwIfAborted();
          if (emitted || !retryable(error)) throw error;
          input.onRetryableFailure();
          lastError = error;
          if (attempt < 2) await delay(retryDelay(error, attempt), undefined, { signal: input.signal });
        }
      }
    }
    throw lastError;
  }

  async auxiliary(messages: ChatCompletionMessageParam[], signal: AbortSignal, maxTokens: number) {
    const result = await this.auxiliaryResult(messages, signal, maxTokens);
    if (result.finishReason !== "stop" || result.refusal || !result.text.trim()) throw new Error("辅助模型未返回完整文本");
    return result.text;
  }

  async auxiliaryResult(messages: ChatCompletionMessageParam[], signal: AbortSignal, maxTokens: number, fallback = false) {
    const resolved = fallback ? this.registry.resolveRole("fallback") : this.registry.resolveRole("auxiliary");
    if (!resolved) throw new Error("没有配置备用模型");
    return this.complete(this.route(resolved), messages, signal, maxTokens, fallback ? 1 : 3);
  }

  get hasFallback() { return this.registry.resolveRole("fallback") !== null; }

  get judgeModel() { return this.registry.resolveRole("judge").profile.modelId; }

  async judge(messages: ChatCompletionMessageParam[], signal: AbortSignal) {
    const result = await this.complete(this.route(this.registry.resolveRole("judge")), messages, signal, 16, 3);
    const verdict = result.text.trim().toUpperCase();
    if (result.finishReason !== "stop" || result.refusal || (verdict !== "YES" && verdict !== "NO")) {
      throw new Error("裁判模型未返回有效判定");
    }
    return { passed: verdict === "YES", model: result.model };
  }

  async testModel(input: Connection & { modelId: string }, signal: AbortSignal) {
    const started = performance.now();
    try {
      const result = await this.complete({
        client: createClient(input), model: input.modelId, maxOutputTokens: 16,
        deepSeek: new URL(input.baseUrl).hostname === "api.deepseek.com",
      }, [{ role: "user", content: "Reply OK." }], signal, 16, 1);
      return { ok: true, latencyMs: Math.round(performance.now() - started), resolvedModel: result.model, error: null };
    } catch (error) {
      signal.throwIfAborted();
      return { ok: false, latencyMs: Math.round(performance.now() - started), resolvedModel: null,
        error: error instanceof OpenAI.APIError && error.status ? `模型服务返回 HTTP ${error.status}` : "无法连接模型服务" };
    }
  }

  async discoverModels(connection: Connection, signal: AbortSignal) {
    const models = [];
    try {
      for await (const entry of createClient(connection).models.list({ signal })) {
        models.push({ id: entry.id, ownedBy: entry.owned_by });
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof OpenAI.APIError) throw new ApiError(502, "MODEL_DISCOVERY_FAILED", "无法读取供应商的模型列表");
      throw error;
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }

  // 供应商配置更新后重新建立客户端，同一供应商下的模型共用连接。
  private route({ provider, profile }: ResolvedModel): ModelRoute {
    const { baseUrl, apiKey } = provider;
    const updatedAt = provider.updatedAt.getTime();
    let cached = this.#clients.get(provider.id);
    if (!cached || cached.baseUrl !== baseUrl || cached.apiKey !== apiKey || cached.updatedAt !== updatedAt) {
      cached = { baseUrl, apiKey, updatedAt, client: createClient(provider) };
      this.#clients.set(provider.id, cached);
    }
    return { client: cached.client, model: profile.modelId, maxOutputTokens: profile.maxOutputTokens,
      deepSeek: new URL(baseUrl).hostname === "api.deepseek.com" };
  }

  // 非流式模型共用重试逻辑，同时保留服务端报告的模型版本。
  private async complete(route: ModelRoute, messages: ChatCompletionMessageParam[], signal: AbortSignal,
    maxTokens: number, attempts: number) {
    const parameters: ChatCompletionCreateParamsNonStreaming = {
      model: route.model,
      messages,
      max_tokens: maxTokens,
      ...this.optionsFor(route),
    };
    for (let attempt = 0; ; attempt += 1) {
      signal.throwIfAborted();
      try {
        const response = await route.client.chat.completions.create(parameters, { signal });
        const choice = response.choices[0];
        return { text: choice?.message.content ?? "", finishReason: choice?.finish_reason ?? null,
          refusal: choice?.message.refusal ?? null, model: response.model };
      } catch (error) {
        signal.throwIfAborted();
        if (attempt + 1 >= attempts || !retryable(error)) throw error;
        await delay(retryDelay(error, attempt), undefined, { signal });
      }
    }
  }

  // DeepSeek 的非思考模式支持工具调用，适合跨 provider 重放标准消息。
  private optionsFor(route: ModelRoute) {
    return route.deepSeek ? { thinking: { type: "disabled" } } : {};
  }

  // 按调用下标累计同一轮中交错返回的分片，完成后才交给执行器。
  private async streamOnce(route: ModelRoute, input: StreamInput): Promise<ModelResult> {
    const chunks = await route.client.chat.completions.create({
      model: route.model,
      messages: input.messages,
      stream: true,
      max_tokens: route.maxOutputTokens,
      stream_options: { include_usage: true },
      ...(input.tools.length ? { tools: input.tools } : {}),
      ...this.optionsFor(route),
    }, { signal: input.signal });

    const calls = new ToolCallAccumulator();
    let text = "";
    let usage: ModelUsage | null = null;
    let finishReason: string | null = null;
    for await (const chunk of chunks) {
      input.signal.throwIfAborted();
      usage = readModelUsage(chunk.usage) ?? usage;
      const choice = chunk.choices[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      if (choice.delta.tool_calls) calls.add(choice.delta.tool_calls);
      if (choice.delta.content) {
        text += choice.delta.content;
        input.onDelta(choice.delta.content);
      }
    }
    input.signal.throwIfAborted();
    // 异常结束由主循环记录用量和退出原因，残缺分片不会进入工具执行。
    const finished = finishReason === "stop" || finishReason === "tool_calls";
    return { text, toolCalls: calls.finish(!finished), usage, finishReason };
  }
}
