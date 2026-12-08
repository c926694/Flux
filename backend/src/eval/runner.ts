import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { alignCutBoundary } from "../context/compressor.js";
import { toModelMessage } from "../core/agent-loop.js";
import type { InternalTurns } from "../core/internal-turn.js";
import type { ModelClient } from "../core/model-client.js";
import type { Database } from "../db/client.js";
import { evalRuns, messages, sessions, traceEvents } from "../db/schema.js";
import { ApiError } from "../errors.js";
import { COMPACTION_JUDGE_PROMPT, compactionCaseCount, evaluateCompaction } from "./compaction-eval.js";
import { makeCase, scoreTrace, type EvalCase, type ToolExpectations } from "./scorers.js";

export const datasetNames = ["builtin-invariants", "compaction-fidelity", "live-agent"] as const;
const toolNames = z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/u)).max(64).transform((names) => [...new Set(names)]);
export const evalInput = z.object({
  datasetName: z.enum(datasetNames), enableLlmJudge: z.boolean().default(false), sessionId: z.string().min(1).max(64).optional(),
  toolExpectations: z.object({ requiredTools: toolNames.default([]), forbiddenTools: toolNames.default([]) }).optional(),
}).superRefine(({ datasetName, toolExpectations }, context) => {
  if (!toolExpectations) return;
  if (datasetName !== "builtin-invariants") {
    context.addIssue({ code: "custom", path: ["toolExpectations"], message: "工具要求仅适用于已保存的轨迹" });
  }
  const forbidden = new Set(toolExpectations.forbiddenTools);
  if (toolExpectations.requiredTools.some((name) => forbidden.has(name))) {
    context.addIssue({ code: "custom", path: ["toolExpectations"], message: "同一工具不能同时要求和禁止调用" });
  }
});
const live = { id: "live-identifier", title: "实时 Agent 回复", prompt: "只输出 71 乘以 3 的十进制结果，不调用工具，不添加标点。", expected: "213" };
const LIVE_JUDGE_PROMPT = "判断候选答案是否等于标准答案。只输出 YES 或 NO。";

export class EvalRunner {
  constructor(private readonly db: Database, private readonly model: ModelClient, private readonly turns: InternalTurns,
    private readonly userId: string, private readonly modelName: string, private readonly auxModel: string) {}

  async datasets() {
    const count = await this.availableCount();
    return [
      { name: datasetNames[0], description: "检查已保存的会话轨迹、工具配对、预算和退出结果", caseCount: count, type: "trace_invariants" },
      { name: datasetNames[1], description: "比较压缩触发线、摘要策略、事实召回与 Token 用量", caseCount: compactionCaseCount, type: "compaction_fidelity" },
      { name: datasetNames[2], description: "真实请求模型并检查固定任务的输出", caseCount: 1, type: "live_agent" },
    ];
  }

  async run(input: z.infer<typeof evalInput>, requestSignal: AbortSignal) {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(120_000)]);
    const useJudge = input.enableLlmJudge && input.datasetName !== "builtin-invariants";
    const options = { userId: this.userId, model: this.modelName, auxModel: this.auxModel,
      enableLlmJudge: useJudge, sessionId: input.sessionId ?? null,
      ...(input.toolExpectations ? { toolExpectations: input.toolExpectations } : {}),
      ...(useJudge ? { judgeModel: this.model.judgeModel,
        judgePrompt: input.datasetName === "compaction-fidelity" ? COMPACTION_JUDGE_PROMPT : LIVE_JUDGE_PROMPT } : {}) };
    let results: EvalCase[];
    if (input.datasetName === "builtin-invariants") results = await this.scoreSessions(input.sessionId, input.toolExpectations);
    else if (input.datasetName === "compaction-fidelity") results = await evaluateCompaction(
      this.model, signal, useJudge, input.sessionId ? await this.transcript(input.sessionId) : undefined,
    );
    else {
      const run = await this.turns.run("eval", live.title, live.prompt, signal);
      const [trace] = await this.scoreSessions(run.sessionId);
      const verdict = useJudge ? await this.model.judge([{ role: "system", content: LIVE_JUDGE_PROMPT },
        { role: "user", content: JSON.stringify({ gold: live.expected, candidate: run.answer }) }], signal) : undefined;
      const check = verdict?.passed ?? (run.answer.trim() === live.expected);
      const metrics = verdict ? { ...trace?.metrics, judgeModel: verdict.model } : trace?.metrics;
      results = [makeCase(live.id, live.title, [{ name: "expected_answer", passed: check, message: "比对真实回复与标准值" },
        ...(trace?.checks ?? [])], { turnId: run.turnId, metrics })];
    }
    const summary = aggregate(results);
    const [stored] = await this.db.insert(evalRuns).values({ id: `eval_${randomUUID()}`, datasetName: input.datasetName,
      configSnapshotJson: options, resultsJson: results, summaryJson: summary }).returning();
    if (!stored) throw new Error("评测结果未返回记录");
    return dto(stored);
  }

  async list() {
    const rows = await this.db.select().from(evalRuns).where(this.owner()).orderBy(desc(evalRuns.createdAt)).limit(50);
    return rows.map(dto);
  }

  async read(id: string) {
    const [row] = await this.db.select().from(evalRuns).where(and(eq(evalRuns.id, id), this.owner()));
    if (!row) throw new ApiError(404, "NOT_FOUND", "评测批次不存在");
    return dto(row);
  }

  private owner() { return sql`${evalRuns.configSnapshotJson}->>'userId' = ${this.userId}`; }

  // 限制样本体积，同时保留消息顺序和完整的工具调用组。
  private async transcript(id: string) {
    const [session] = await this.db.select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.userId, this.userId)));
    if (!session) throw new ApiError(404, "NOT_FOUND", "会话不存在");
    const limit = 80;
    const rows = await this.db.select({ role: messages.role, content: sql<string>`left(${messages.content}, 800)`,
      toolCallsJson: messages.toolCallsJson, toolCallId: messages.toolCallId })
      .from(messages).where(and(eq(messages.sessionId, id), eq(messages.isCheckpoint, false))).orderBy(asc(messages.seq)).limit(limit + 1);
    if (!rows.length) throw new ApiError(409, "CONFLICT", "当前会话没有可评测的历史消息");
    const history = rows.map(toModelMessage);
    return history.length > limit ? history.slice(0, alignCutBoundary(history, limit)) : history;
  }

  private async availableCount() {
    const ids = await this.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, this.userId));
    if (!ids.length) return 0;
    const [row] = await this.db.select({ n: sql<number>`count(*)::int` }).from(traceEvents)
      .where(and(inArray(traceEvents.sessionId, ids.map(({ id }) => id)), eq(traceEvents.kind, "turn_finished")));
    return Math.min(30, row?.n ?? 0);
  }

  // 先查用户会话，再批量读取轮次轨迹和消息。
  private async scoreSessions(sessionId?: string, expectations?: ToolExpectations) {
    const owned = await this.db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.userId, this.userId),
      sessionId ? eq(sessions.id, sessionId) : undefined));
    if (sessionId && !owned.length) throw new ApiError(404, "NOT_FOUND", "会话不存在");
    const finished = owned.length ? await this.db.select({ id: traceEvents.turnId }).from(traceEvents).where(and(
      inArray(traceEvents.sessionId, owned.map(({ id }) => id)), eq(traceEvents.kind, "turn_finished")))
      .orderBy(desc(traceEvents.createdAt)).limit(30) : [];
    const ids = [...new Set(finished.map(({ id }) => id))];
    if (!ids.length) throw new ApiError(409, "CONFLICT", "当前范围没有已完成的对话轨迹");
    const [events, history] = await Promise.all([
      this.db.select().from(traceEvents).where(inArray(traceEvents.turnId, ids)).orderBy(asc(traceEvents.seq)),
      this.db.select().from(messages).where(inArray(messages.turnId, ids)).orderBy(asc(messages.seq)),
    ]);
    return ids.map((id) => scoreTrace(id, events.filter((event) => event.turnId === id),
      history.filter((row) => row.turnId === id && !row.isCheckpoint), expectations));
  }
}

function aggregate(results: EvalCase[]) {
  const totalCases = results.length;
  const passedCases = results.filter((item) => item.passed).length;
  const mean = (key: string) => {
    const values = results.flatMap((item) => typeof item.metrics?.[key] === "number" ? [item.metrics[key] as number] : []);
    return values.length ? values.reduce((sum, item) => sum + item, 0) / values.length : undefined;
  };
  const input = mean("inputTokens");
  const output = mean("outputTokens");
  const cached = mean("cachedTokens");
  return { totalCases, passedCases, passRate: passedCases / totalCases,
    avgScore: results.reduce((sum, item) => sum + item.score, 0) / totalCases,
    avgSteps: mean("steps"), toolAccuracy: mean("toolAccuracy"), compactionFidelity: mean("compactionFidelity"),
    cacheHitRate: input && cached !== undefined ? cached / input : undefined,
    totalTokens: input !== undefined && output !== undefined ? (input + output) * totalCases : undefined };
}

function dto({ configSnapshotJson, resultsJson, summaryJson, ...row }: typeof evalRuns.$inferSelect) {
  return { ...row, configSnapshot: configSnapshotJson, results: resultsJson, summary: summaryJson };
}
