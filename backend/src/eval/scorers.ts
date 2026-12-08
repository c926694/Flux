import type { messages, traceEvents } from "../db/schema.js";

export type EvalCheck = { name: string; passed: boolean; message: string; seq?: number };
export type EvalCase = {
  caseId: string; title: string; passed: boolean; score: number; turnId?: string | null;
  failedEventSeq?: number | null; checks: EvalCheck[]; metrics?: Record<string, number | string | boolean>;
};

export function makeCase(caseId: string, title: string, checks: EvalCheck[], data: Partial<Pick<EvalCase, "turnId" | "metrics">> = {}): EvalCase {
  return { caseId, title, passed: checks.every((item) => item.passed),
    score: checks.length ? checks.filter((item) => item.passed).length / checks.length : 0,
    failedEventSeq: checks.find((item) => !item.passed && item.seq !== undefined)?.seq ?? null, checks, ...data };
}

type Event = typeof traceEvents.$inferSelect;
type Message = Pick<typeof messages.$inferSelect, "role" | "toolCallsJson" | "toolCallId" | "id">;
export type ToolExpectations = { requiredTools: string[]; forbiddenTools: string[] };

export function scoreTrace(turnId: string, events: Event[], history: Message[], expectations?: ToolExpectations) {
  const requests = events.filter((event) => event.kind === "model_request");
  const finished = events.filter((event) => event.kind === "turn_finished");
  const end = finished[0];
  const regular = new Set(requests.filter((event) => !event.payloadJson.grace).map((event) => event.payloadJson.iteration));
  const grace = requests.filter((event) => event.payloadJson.grace === true);
  const badGrace = grace.find((event) => !Array.isArray(event.payloadJson.toolNames) || event.payloadJson.toolNames.length !== 0);
  const badSeq = events.find((event, index) => event.seq !== index + 1);
  const usage = events.filter((event) => event.kind === "model_response").map((event) => event.payloadJson);
  const tokens = (key: string) => usage.reduce((sum, item) => sum + (typeof item[key] === "number" ? item[key] : 0), 0);
  const declared = events.find((event) => event.kind === "turn_started")?.payloadJson.maxIterations;
  const steps = typeof end?.payloadJson.iterationsUsed === "number" ? end.payloadJson.iterationsUsed : 0;
  const final = end?.payloadJson.assistantMessageId;
  const expectedFinal = end?.payloadJson.exitReason === "completed" || (end?.payloadJson.exitReason === "budget_exhausted" && !!final);
  let previousHash: unknown;
  let hashFailure: Event | undefined;
  for (const event of events) {
    if (event.kind === "context_compressed") previousHash = undefined;
    if (event.kind === "model_request") {
      const hash = event.payloadJson.systemPromptHash;
      if (previousHash !== undefined && previousHash !== hash) hashFailure ??= event;
      previousHash = hash;
    }
  }
  const offered = new Map<number, Set<unknown>>();
  for (const event of requests) {
    const index = Number(event.payloadJson.iteration);
    if (Array.isArray(event.payloadJson.toolNames)) offered.set(index, new Set(event.payloadJson.toolNames));
  }
  const invalidTool = events.find((event) => event.kind === "tool_call"
    && !offered.get(Number(event.payloadJson.iteration))?.has(event.payloadJson.toolName));
  const expectedTools = scoreToolExpectations(events, history, expectations, end?.seq);
  const checks: EvalCheck[] = [
    { name: "event_sequence", passed: !badSeq, message: "轨迹事件连续编号", seq: badSeq?.seq },
    { name: "tool_pairing", passed: paired(history), message: "每项助手调用恰好配对一个工具结果" },
    { name: "tool_allowed", passed: !invalidTool, message: "执行的工具出现在本轮工具定义中", seq: invalidTool?.seq },
    ...expectedTools,
    { name: "regular_budget", passed: typeof declared !== "number" || (regular.size <= declared && steps <= declared),
      message: "重试共享迭代编号，常规请求数量处于预算内" },
    { name: "toolless_grace", passed: !badGrace && new Set(grace.map((event) => event.payloadJson.iteration)).size <= 1,
      message: "最多一次逻辑收尾，且收尾停用工具", seq: badGrace?.seq },
    { name: "stable_prompt", passed: !hashFailure, message: "同一压缩边界内提示词哈希一致", seq: hashFailure?.seq },
    { name: "terminal_state", passed: finished.length === 1 && (!expectedFinal ||
      history.some((message) => message.id === final && message.role === "assistant" && !message.toolCallsJson?.length)),
      message: "退出事件唯一，完成状态对应助手回复", seq: end?.seq },
  ];
  return makeCase(turnId, "会话轨迹不变量", checks, { turnId, metrics: { steps, inputTokens: tokens("inputTokens"),
    outputTokens: tokens("outputTokens"), cachedTokens: tokens("cachedTokens"),
    toolAccuracy: (Number(!invalidTool) + expectedTools.filter(({ passed }) => passed).length) / (1 + expectedTools.length) } });
}

// 校验失败的调用也保存在助手消息中，评分仍须检查模型选用了什么工具。
function scoreToolExpectations(events: Event[], history: Message[], expectations?: ToolExpectations, endSeq?: number): EvalCheck[] {
  if (!expectations) return [];
  const toolEvents = events.filter(({ kind }) => kind === "tool_call" || kind === "tool_result");
  const calls = new Set<unknown>(history.flatMap(({ toolCallsJson }) => toolCallsJson?.map(({ name }) => name) ?? []));
  for (const { payloadJson } of toolEvents) calls.add(payloadJson.toolName);
  return [
    ...expectations.requiredTools.map((name) => ({
      name: "required_tool",
      passed: calls.has(name),
      message: `必须调用 ${name}`,
      seq: endSeq,
    })),
    ...expectations.forbiddenTools.map((name) => ({
      name: "forbidden_tool",
      passed: !calls.has(name),
      message: `禁止调用 ${name}`,
      seq: toolEvents.find(({ payloadJson }) => payloadJson.toolName === name)?.seq ?? endSeq,
    })),
  ];
}

function paired(rows: Message[]) {
  const waiting = new Set<string>();
  for (const row of rows) {
    if (row.role === "tool") {
      if (!row.toolCallId || !waiting.delete(row.toolCallId)) return false;
    } else {
      if (waiting.size) return false;
      for (const call of row.toolCallsJson ?? []) waiting.add(call.id);
      if (waiting.size !== (row.toolCallsJson?.length ?? 0)) return false;
    }
  }
  return waiting.size === 0;
}
