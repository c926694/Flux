import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import type { SystemPromptBuilder } from "../context/prompt-builder.js";
import { estimateTokens, TokenBudget } from "../context/token-budget.js";
import type { Database } from "../db/client.js";
import { sessions, type JsonRecord, type ToolCall } from "../db/schema.js";
import { ApiError } from "../errors.js";
import { StreamingContextScrubber } from "../memory/scrubber.js";
import type { EmitTurnEvent, ExitReason, RiskLevel, ToolOutcome } from "./events.js";
import { IterationBudget } from "./iteration-budget.js";
import type { ModelClient, ModelResult } from "./model-client.js";
import type { TitleGenerator } from "./title-generator.js";
import { TraceRecorder } from "./trace-recorder.js";
import { persistTurnStep, readNextSequence, readTurnHistory, type Message, type MessageWrite, type Session } from "./turn-store.js";

export type TurnInput = {
  sessionId: string;
  userText: string;
  maxIterations: number;
  signal: AbortSignal;
  scheduled?: { allowSideEffects: boolean };
};

export type TurnContext = {
  session: Session;
  turnId: string;
  userText: string;
  signal: AbortSignal;
  emit: EmitTurnEvent;
  scheduled?: TurnInput["scheduled"];
};

export type ToolContext = TurnContext & { iteration: number; toolCallId: string };

export interface ToolRegistry {
  definitions(context: TurnContext): ChatCompletionTool[];
  isReadOnly?(name: string): boolean;
  prepare(call: ToolCall, context: ToolContext): {
    arguments: JsonRecord;
    riskLevel: RiskLevel;
    execute(): Promise<{ status: ToolOutcome; output: string }>;
  };
}

export interface ContextCompressor {
  prepare(context: TurnContext, history: ChatCompletionMessageParam[], pressure: {
    prompt: string; tools: ChatCompletionTool[]; budget: TokenBudget; force?: boolean;
    transient?: ChatCompletionMessageParam[];
  }): Promise<ChatCompletionMessageParam[]>;
}

export interface MemoryManager {
  syncAll?(context: TurnContext, answer: string): void;
  recall(context: TurnContext): Promise<{
    content: string;
    items: { id: string; factText: string; score: number }[];
  }>;
}

type Dependencies = {
  db: Database;
  model: ModelClient;
  prompts: SystemPromptBuilder;
  titles: TitleGenerator;
  logger: FastifyBaseLogger;
  compressionRatio?: number;
  contextCompressor?: ContextCompressor;
  memoryManager?: MemoryManager;
  toolRegistry?: ToolRegistry;
};

type TurnState = {
  nextSeq: number;
  assistantMessageId: string | null;
  answer: string;
  pendingText: string;
  started: boolean;
  graceCallUsed: boolean;
};

const closingInstruction = "工具调用预算已用尽。请依据已有的观察给出最终回复，并明确剩余工作或无法确认的结论。";
const toolRecoveryInstruction = "刚才的工具调用达到单次输出上限，已被截断，任何调用均未执行。请缩小单次工具参数。若要写入大文件，先用 write_file 写入基础结构，再用 write_file（append: true）或 patch_file 分段补充，继续完成原任务。";
const textRecoveryInstruction = "请紧接上文末尾直接继续输出剩余内容，不要重复已输出部分。";
const modeInstructions = {
  ask: "当前处于询问模式。仅查阅资料并回答用户问题，禁止修改文件或执行改动操作。",
  plan: "当前处于计划模式。查阅必要资料并列出清晰、可执行的步骤，可使用 todo_list 记录计划。禁止修改文件或执行计划。",
};

export class ConversationLoop {
  constructor(private readonly deps: Dependencies) {}

  async run(input: TurnInput, session: Session, turnId: string, emit: EmitTurnEvent) {
    const trace = new TraceRecorder(this.deps.db, input.sessionId, turnId);
    const context: TurnContext = {
      session, turnId, userText: input.userText, signal: input.signal, scheduled: input.scheduled,
      emit: (name, payload) => {
        if (name === "approval_required" || name === "approval_resolved") trace.record("approval", payload);
        if (name === "context_pruned" || name === "context_compressed") trace.record(name, payload);
        emit(name, payload);
      },
    };
    const budget = new IterationBudget(input.maxIterations);
    const state: TurnState = {
      nextSeq: 0, assistantMessageId: null, answer: "", pendingText: "", started: false, graceCallUsed: false,
    };
    let exitReason: ExitReason;

    try {
      const history = await this.startTurn(context, state, trace, input.maxIterations);
      exitReason = await this.iterate(context, state, trace, budget, history);
    } catch (error) {
      exitReason = context.signal.aborted ? "cancelled" : "failed";
      if (state.started) await this.saveInterruptedText(context, state);
      if (exitReason === "failed") this.reportError(context, trace, error);
    }

    trace.record("turn_finished", {
      exitReason, assistantMessageId: state.assistantMessageId,
      iterationsUsed: budget.used, graceCallUsed: state.graceCallUsed,
    });
    await trace.flush();
    const mode = context.scheduled ? undefined : session.permissionMode;
    if (mode !== "ask" && mode !== "plan" && (exitReason === "completed" || exitReason === "budget_exhausted") && state.answer) {
      this.deps.memoryManager?.syncAll?.(context, state.answer);
    }
    emit("turn_done", {
      turnId, exitReason, assistantMessageId: state.assistantMessageId,
      iterationsUsed: budget.used, graceCallUsed: state.graceCallUsed,
    });
    if (exitReason === "completed" && session.title === "") await this.updateTitle(context, state.answer);
  }

  // 保存用户原文。召回内容和模型请求格式只作用于本轮请求副本。
  private async startTurn(context: TurnContext, state: TurnState, trace: TraceRecorder, maxIterations: number) {
    context.signal.throwIfAborted();
    const { db, prompts } = this.deps;
    const { history, nextSeq } = await readTurnHistory(db, context.session.id);
    const frozen = await prompts.getForSession(context.session);
    context.session.systemPromptHash = frozen.hash;
    context.signal.throwIfAborted();

    state.nextSeq = nextSeq;
    const user = this.message(context, state, { role: "user", content: context.userText });
    await persistTurnStep(db, context.session.id, [user]);
    state.started = true;
    trace.record("turn_started", { userMessageId: user.id, systemPromptHash: frozen.hash, maxIterations });
    await trace.flush();
    context.emit("turn_start", {
      turnId: context.turnId, sessionId: context.session.id,
      userMessageId: user.id, systemPromptHash: frozen.hash,
    });

    const recall = await this.deps.memoryManager?.recall(context);
    if (recall) {
      trace.record("memory_prefetch", { count: recall.items.length, ids: recall.items.map((item) => item.id) });
      context.emit("memory_recalled", { turnId: context.turnId, count: recall.items.length, items: recall.items });
    }

    const mode = context.scheduled ? undefined : context.session.permissionMode;
    const sections = [];
    if (mode === "ask" || mode === "plan") sections.push(`<session-mode>${mode}: ${modeInstructions[mode]}</session-mode>`);
    if (recall?.content) sections.push(`<memory-context>\n${recall.content}\n</memory-context>`);
    const content = [...sections, context.userText].join("\n\n");
    return [...history.map(toModelMessage), { role: "user", content } satisfies ChatCompletionMessageParam];
  }

  // 常规迭代耗尽后，最多运行一次停用工具的收尾请求。
  private async iterate(context: TurnContext, state: TurnState, trace: TraceRecorder, budget: IterationBudget,
    initialHistory: ChatCompletionMessageParam[]): Promise<ExitReason> {
    let history = initialHistory;
    const tools = this.deps.toolRegistry?.definitions(context) ?? [];
    const primary = this.deps.model.resolvePrimary(context.session.modelProfileId);
    const contextWindow = primary.profile.contextWindow;
    const tokenBudget = new TokenBudget(contextWindow, this.deps.compressionRatio);
    const recoveryHistory: ChatCompletionMessageParam[] = [];
    let recoveries = 0;
    let continuingText = false;
    let rejectedTokens: number | undefined;
    for (;;) {
      context.signal.throwIfAborted();
      const grace = budget.remaining === 0;
      const iteration = budget.used + 1;
      const activeTools = grace || continuingText ? [] : tools;
      if (this.deps.contextCompressor) {
        const current = await this.deps.prompts.getForSession(context.session);
        const count = context.session.compressionCount;
        history = await this.deps.contextCompressor.prepare(context, history, {
          prompt: current.prompt, tools: activeTools, budget: tokenBudget, force: rejectedTokens !== undefined,
          transient: recoveryHistory,
        });
        if (count !== context.session.compressionCount) {
          const [row] = await this.deps.db.select({ systemPromptHash: sessions.systemPromptHash })
            .from(sessions).where(eq(sessions.id, context.session.id));
          context.session.systemPromptHash = row?.systemPromptHash ?? null;
          state.nextSeq = await readNextSequence(this.deps.db, context.session.id);
        }
      }
      const frozen = await this.deps.prompts.getForSession(context.session);
      context.session.systemPromptHash = frozen.hash;
      const request: ChatCompletionMessageParam[] = [{ role: "system", content: frozen.prompt }, ...history, ...recoveryHistory];
      if (grace && !continuingText) request.push({ role: "user", content: closingInstruction });
      if (rejectedTokens !== undefined && estimateTokens(request) >= rejectedTokens) throw contextOverflowError();
      const scrubber = new StreamingContextScrubber();
      const pendingAtStart = state.pendingText.length;
      const emitText = (delta: string) => {
        if (!delta) return;
        state.pendingText += delta;
        context.emit("text_delta", { turnId: context.turnId, iteration, delta });
      };
      let modelResult: ModelResult;
      let requestSeq: number | undefined;
      try {
        modelResult = await this.deps.model.stream({
        messages: request, tools: activeTools, signal: context.signal, modelProfileId: context.session.modelProfileId, primary,
        onAttempt: ({ model, attempt, fallback }) => {
          if (!grace) budget.consume();
          state.graceCallUsed ||= grace;
          const seq = trace.record("model_request", {
            iteration, attempt, model, fallback, grace,
            systemPromptHash: frozen.hash, toolNames: activeTools.map((tool) => tool.type === "function" ? tool.function.name : tool.type),
            ...(requestSeq === undefined ? { messages: request } : { requestSeq }),
          });
          requestSeq ??= seq;
        },
        onRetryableFailure: () => {
          if (!grace) budget.refund();
        },
        onDelta: (delta) => emitText(scrubber.push(delta)),
        });
      } catch (error) {
        if (!contextOverflow(error)) throw error;
        if (rejectedTokens !== undefined || !this.deps.contextCompressor || state.pendingText.length > pendingAtStart) {
          throw contextOverflowError();
        }
        if (!grace) budget.refund();
        rejectedTokens = estimateTokens(request);
        continue;
      }
      rejectedTokens = undefined;
      emitText(scrubber.finish());
      modelResult.text = state.pendingText.slice(pendingAtStart);
      if (modelResult.usage) {
        tokenBudget.observe({ system: frozen.prompt, items: request.slice(1), tools: activeTools }, modelResult.usage);
      }

      if (modelResult.finishReason === "length") {
        const hasTools = modelResult.toolCalls.length > 0;
        if (hasTools) state.pendingText = state.pendingText.slice(0, pendingAtStart);
        if (!grace && recoveries < 2 && (hasTools || modelResult.text.trim())) {
          await this.saveModelStep(context, trace, iteration, request, [], modelResult, contextWindow);
          recoveries += 1;
          if (hasTools) {
            recoveryHistory.push({ role: "user", content: toolRecoveryInstruction });
          } else {
            // 续写时只请求正文，等回复结束后一次保存已发出的全部正文。
            continuingText = true;
            recoveryHistory.push({ role: "assistant", content: modelResult.text },
              { role: "user", content: textRecoveryInstruction });
          }
          continue;
        }
      }
      const combinedResult = { ...modelResult, text: state.pendingText };
      const modelError = invalidModelResult(combinedResult, grace || continuingText);
      if (modelError) {
        await this.saveModelStep(context, trace, iteration, request, [], modelResult, contextWindow);
        throw modelError;
      }
      const rows = await this.acceptModelResult(context, state, trace, iteration, combinedResult);
      await this.saveModelStep(context, trace, iteration, request, rows, modelResult, contextWindow);
      state.pendingText = "";
      const final = rows[0];
      if (modelResult.toolCalls.length === 0) {
        state.answer = combinedResult.text;
        state.assistantMessageId = final.id;
        return grace ? "budget_exhausted" : "completed";
      }
      history.push(...rows.map(toModelMessage));
      recoveryHistory.length = 0;
    }
  }

  // 为已发出的每个工具调用保存结果，包括中断后未执行的调用。
  private async acceptModelResult(context: TurnContext, state: TurnState, trace: TraceRecorder, iteration: number,
    result: ModelResult) {
    const assistant = this.message(context, state, {
      role: "assistant", content: result.text, toolCallsJson: result.toolCalls.length ? result.toolCalls : null,
    });
    const rows: [typeof assistant, ...(typeof assistant)[]] = [assistant];
    const readOnly = (call: ToolCall) => this.deps.toolRegistry?.isReadOnly?.(call.name) === true;
    for (let index = 0; index < result.toolCalls.length;) {
      const call = result.toolCalls[index];
      if (!call) break;
      let end = index + 1;
      if (readOnly(call)) {
        while (end < result.toolCalls.length && readOnly(result.toolCalls[end]!)) end += 1;
      }
      const batch = result.toolCalls.slice(index, end);
      const results = await Promise.all(batch.map(async (item) => ({
        call: item, output: await this.executeTool(context, trace, iteration, item),
      })));
      for (const item of results) rows.push(this.message(context, state, {
        role: "tool", content: item.output, toolName: item.call.name, toolCallId: item.call.id,
      }));
      index = end;
    }
    return rows;
  }

  // 工具失败以对应调用的错误结果交回模型，保持对话消息成对。
  private async executeTool(context: TurnContext, trace: TraceRecorder, iteration: number, call: ToolCall) {
    const identifiers = { turnId: context.turnId, iteration, toolCallId: call.id, toolName: call.name };
    const start = performance.now();
    let status: ToolOutcome = "rejected";
    let output: string;
    let started = false;
    try {
      context.signal.throwIfAborted();
      const registry = this.deps.toolRegistry;
      if (!registry) throw new ApiError(400, "TOOL_UNAVAILABLE", "本轮没有注册可用工具");
      const tool = registry.prepare(call, { ...context, iteration, toolCallId: call.id });
      const event = { ...identifiers, arguments: tool.arguments, riskLevel: tool.riskLevel };
      trace.record("tool_call", event);
      context.emit("tool_start", event);
      started = true;
      ({ status, output } = await tool.execute());
    } catch (error) {
      status = context.signal.aborted || !started ? "rejected" : "failed";
      if (!context.signal.aborted && !(error instanceof ApiError)) {
        this.deps.logger.error({ err: error, toolName: call.name, turnId: context.turnId }, "工具执行失败");
      }
      output = JSON.stringify({ error: context.signal.aborted ? "本轮已取消" : error instanceof ApiError ? error.message : "工具执行失败" });
    }

    const event = { ...identifiers, status, outputPreview: output.slice(0, 1024), durationMs: Math.round(performance.now() - start) };
    trace.record("tool_result", event);
    if (started) context.emit("tool_end", event);
    return output;
  }

  // 记录本次实际用量，并在提交会话累计值后推送前端。
  private async saveModelStep(context: TurnContext, trace: TraceRecorder, iteration: number,
    request: ChatCompletionMessageParam[], rows: MessageWrite[], result: ModelResult, contextWindow: number) {
    const usage = result.usage ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    const estimatedContextTokens = result.usage ? usage.inputTokens + usage.outputTokens : estimateTokens(request) + estimateTokens(result.text);
    const totals = await persistTurnStep(this.deps.db, context.session.id, rows, { ...usage, estimatedContextTokens });
    const event = {
      turnId: context.turnId, iteration, ...usage, ...totals, estimatedContextTokens, contextWindow,
    };
    trace.record("model_response", { iteration, ...usage, finishReason: result.finishReason, toolCallCount: result.toolCalls.length });
    await trace.flush();
    context.emit("usage_update", event);
  }

  private message(context: TurnContext, state: TurnState,
    data: Pick<MessageWrite, "role" | "content" | "toolCallsJson" | "toolName" | "toolCallId">) {
    return {
      ...data, id: `msg_${randomUUID()}`, sessionId: context.session.id,
      turnId: context.turnId, seq: state.nextSeq++,
    };
  }

  // 保留已经发给用户的正文分片，便于中断后从会话历史中查看。
  private async saveInterruptedText(context: TurnContext, state: TurnState) {
    if (!state.pendingText.trim()) return;
    const row = this.message(context, state, { role: "assistant", content: state.pendingText });
    await persistTurnStep(this.deps.db, context.session.id, [row]);
    state.assistantMessageId = row.id;
  }

  private reportError(context: TurnContext, trace: TraceRecorder, error: unknown) {
    this.deps.logger.error({ err: error, turnId: context.turnId, sessionId: context.session.id }, "对话执行失败");
    const code = error instanceof ApiError ? error.code : "INTERNAL_ERROR";
    const message = error instanceof ApiError ? error.message : "对话执行失败";
    trace.record("turn_error", { code, message });
    context.emit("turn_error", { turnId: context.turnId, code, message });
  }

  // 标题可异步生成，用户已填写的标题将保留。
  private async updateTitle(context: TurnContext, answer: string) {
    try {
      const title = await this.deps.titles.generate(context.session.id, context.userText, answer);
      if (title) context.emit("title_updated", { sessionId: context.session.id, title });
    } catch (error) {
      if (!context.signal.aborted) this.deps.logger.warn({ err: error, sessionId: context.session.id }, "会话标题生成失败");
    }
  }
}

function invalidModelResult(result: ModelResult, grace: boolean) {
  const hasTools = result.toolCalls.length > 0;
  if ((result.finishReason !== "stop" && result.finishReason !== "tool_calls")
    || (grace && hasTools) || (result.finishReason === "tool_calls" && !hasTools)) {
    return new ApiError(502, "MODEL_INCOMPLETE", "模型回复被截断或没有正常结束");
  }
  if (!hasTools && !result.text.trim()) {
    return new ApiError(502, "MODEL_INCOMPLETE", "模型没有返回可用回复");
  }
}

// 按 Chat Completions 格式恢复工具调用与结果的对应关系。
export function toModelMessage(message: Pick<Message, "role"> & Partial<Pick<Message, "content" | "toolCallsJson" | "toolCallId">>): ChatCompletionMessageParam {
  const content = message.content ?? "";
  if (message.role === "tool") {
    if (!message.toolCallId) throw new Error("工具结果缺少调用标识");
    return { role: "tool", tool_call_id: message.toolCallId, content };
  }
  if (message.role === "assistant" && message.toolCallsJson?.length) {
    return { role: "assistant", content: content || null, tool_calls: message.toolCallsJson.map((call) => ({
      id: call.id, type: "function", function: { name: call.name, arguments: call.arguments },
    })) };
  }
  return { role: message.role, content };
}

function contextOverflow(error: unknown) {
  return error instanceof OpenAI.APIError && (error.status === 413 ||
    (error.status === 400 && (error.code === "context_length_exceeded" || /context (?:length|window)|maximum.*tokens/iu.test(error.message))));
}

function contextOverflowError() {
  return new ApiError(502, "CONTEXT_LIMIT_EXCEEDED", "模型拒绝了过长的上下文，无法继续当前轮次");
}
