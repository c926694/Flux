import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  FlaskConical,
  Layers,
  Play,
  Search,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import type { EvalRunDTO } from "../api/types";

const trendMetrics = [
  { key: "passRate", label: "通过率", percent: true },
  { key: "toolAccuracy", label: "工具选择准确率", percent: true },
  { key: "avgSteps", label: "平均步数", percent: false },
  { key: "cacheHitRate", label: "缓存命中率", percent: true },
  { key: "totalTokens", label: "Token 消耗", percent: false },
] as const satisfies ReadonlyArray<{ key: keyof EvalRunDTO["summary"]; label: string; percent: boolean }>;
type TrendMetric = (typeof trendMetrics)[number];

function formatMetric(value: number | undefined, metric: TrendMetric) {
  if (value === undefined) return "—";
  if (metric.percent) return `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function EvalDashboard() {
  const queryClient = useQueryClient();

  const [selectedDataset, setSelectedDataset] = useState("builtin-invariants");
  const [targetSessionId, setTargetSessionId] = useState("");
  const [enableLlmJudge, setEnableLlmJudge] = useState(false);
  const [requiredTools, setRequiredTools] = useState("");
  const [forbiddenTools, setForbiddenTools] = useState("");
  const [trendKey, setTrendKey] = useState<TrendMetric["key"]>("passRate");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const tracePanel = useRef<HTMLElement>(null);

  const datasetsQuery = useQuery({
    queryKey: ["eval-datasets"],
    queryFn: api.listEvalDatasets,
  });

  const sessionsQuery = useQuery({
    queryKey: ["sessions", "eval-select"],
    queryFn: () => api.listSessions({ limit: 30 }),
  });

  const runsQuery = useQuery({
    queryKey: ["eval-runs"],
    queryFn: api.listEvalRuns,
  });

  const runDetailQuery = useQuery({
    queryKey: ["eval-run-detail", selectedRunId],
    queryFn: () => api.getEvalRun(selectedRunId!),
    enabled: Boolean(selectedRunId),
  });

  const sessionTracesQuery = useQuery({
    queryKey: ["session-traces", targetSessionId],
    queryFn: () => api.listSessionTraces(targetSessionId),
    enabled: Boolean(targetSessionId),
  });

  const traceDetailQuery = useQuery({
    queryKey: ["trace-detail", selectedTurnId],
    queryFn: () => api.getTraceEvents(selectedTurnId!),
    enabled: Boolean(selectedTurnId),
  });

  const triggerEvalMutation = useMutation({
    mutationFn: api.createEvalRun,
    onSuccess: (created) => {
      setSelectedRunId(created.id);
      void queryClient.invalidateQueries({ queryKey: ["eval-runs"] });
    },
  });

  const runs = runsQuery.data?.runs ?? [];
  const activeRun = runDetailQuery.data ?? runs[0] ?? null;
  const trendMetric = trendMetrics.find(({ key }) => key === trendKey) ?? trendMetrics[0];
  const trend = runs.slice(0, 12).reverse().flatMap((run) => {
    const value = run.summary[trendMetric.key];
    return value === undefined ? [] : [{ run, value }];
  });
  const trendMax = trendMetric.percent ? 1 : Math.max(1, ...trend.map(({ value }) => value));
  const events = traceDetailQuery.data?.events ?? [];
  const frameIndex = Math.max(0, events.findIndex((event) => event.seq === selectedSeq));
  const frame = events[frameIndex];
  const requestSeq = frame?.payload.requestSeq;
  const requestMessages = frame?.payload.messages ?? (typeof requestSeq === "number"
    ? events.find(({ seq }) => seq === requestSeq)?.payload.messages : undefined);
  const checkTools = selectedDataset === "builtin-invariants";

  function openTrace(turnId: string | null, seq: number | null = null) {
    setSelectedTurnId(turnId);
    setSelectedSeq(seq);
    if (turnId) tracePanel.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0d12]">
      <div className="flex items-center justify-between border-b border-[#1c2232] bg-[#0e1118] px-6 py-3">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-sky-400" />
          <h1 className="text-sm font-semibold text-zinc-100">评测与轨迹回放面板</h1>
        </div>
        <span className="font-mono text-[11px] text-zinc-400">
          确定性不变量断言 · 压缩保真度基准 · Trace 逐帧回放
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* 触发评测控制区 */}
          <div className="rounded-xl border border-[#22293b] bg-[#111520] p-5">
            <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-4">
              <div>
                <label className="mb-1 block text-zinc-400">评测数据集</label>
                <select
                  value={selectedDataset}
                  onChange={(e) => setSelectedDataset(e.target.value)}
                  className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-zinc-200"
                >
                  {!datasetsQuery.data && (
                    <option value="builtin-invariants">
                      {datasetsQuery.isError ? "数据集加载失败" : "正在加载数据集"}
                    </option>
                  )}
                  {(datasetsQuery.data?.datasets ?? []).map((ds) => (
                    <option key={ds.name} value={ds.name}>
                      {ds.name} ({ds.caseCount} cases)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">
                  关联会话（可选）
                </label>
                <select
                  value={targetSessionId}
                  disabled={selectedDataset === "live-agent"}
                  onChange={(e) => setTargetSessionId(e.target.value)}
                  className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-zinc-200"
                >
                  <option value="">使用数据集默认样本</option>
                  {(sessionsQuery.data?.sessions ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || s.id.slice(0, 12)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-zinc-300">
                  <input
                    type="checkbox"
                    checked={!checkTools && enableLlmJudge}
                    disabled={checkTools}
                    onChange={(e) => setEnableLlmJudge(e.target.checked)}
                    className="rounded border-zinc-600"
                  />
                  启用 LLM-as-a-Judge 语义评分
                </label>
              </div>

              <div className="flex items-end justify-end">
                <button
                  type="button"
                  disabled={triggerEvalMutation.isPending || !datasetsQuery.data}
                  onClick={() =>
                    triggerEvalMutation.mutate({
                      datasetName: selectedDataset,
                      enableLlmJudge: !checkTools && enableLlmJudge,
                      sessionId: selectedDataset === "live-agent" ? undefined : targetSessionId || undefined,
                      toolExpectations: checkTools && (requiredTools.trim() || forbiddenTools.trim()) ? {
                        requiredTools: requiredTools.split(/[\s,，]+/u).filter(Boolean),
                        forbiddenTools: forbiddenTools.split(/[\s,，]+/u).filter(Boolean),
                      } : undefined,
                    })
                  }
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 md:w-auto"
                >
                  <Play className="h-3.5 w-3.5" />
                  {triggerEvalMutation.isPending ? "评测执行中..." : "运行评测"}
                </button>
              </div>
            </div>
            {checkTools && (
              <div className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
                <label className="grid gap-1 text-zinc-400">
                  必用工具
                  <input value={requiredTools} onChange={(event) => setRequiredTools(event.target.value)}
                    placeholder="read_file, list_dir"
                    className="rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-zinc-200" />
                </label>
                <label className="grid gap-1 text-zinc-400">
                  禁用工具
                  <input value={forbiddenTools} onChange={(event) => setForbiddenTools(event.target.value)}
                    placeholder="write_file, delete_file"
                    className="rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-zinc-200" />
                </label>
              </div>
            )}
            {triggerEvalMutation.isError && (
              <p role="alert" className="mt-3 text-xs text-rose-300">{triggerEvalMutation.error.message}</p>
            )}
          </div>

          {/* 历史批次对比表 */}
          <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
            <div className="mb-3 text-xs font-semibold text-zinc-200">
              历史评测批次对比 ({runs.length})
            </div>

            {runs.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500">
                尚未运行评测批次，请点击上方按钮触发首次离线评测。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#22293b] font-mono text-[11px] text-zinc-400">
                      <th className="px-3 py-2">批次 ID</th>
                      <th className="px-3 py-2">数据集</th>
                      <th className="px-3 py-2">通过率</th>
                      <th className="px-3 py-2">平均分</th>
                      {trendMetrics.slice(1).map(({ key, label }) => <th key={key} className="px-3 py-2">{label}</th>)}
                      <th className="px-3 py-2">压缩保真度</th>
                      <th className="px-3 py-2">执行时间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2030]">
                    {runs.map((run) => {
                      const selected = activeRun?.id === run.id;
                      return (
                        <tr
                          key={run.id}
                          onClick={() => setSelectedRunId(run.id)}
                          className={[
                            "cursor-pointer transition-colors",
                            selected ? "bg-[#172033]" : "hover:bg-[#141a28]",
                          ].join(" ")}
                        >
                          <td className="px-3 py-2 font-mono text-sky-300">
                            {run.id.slice(0, 12)}
                          </td>
                          <td className="px-3 py-2 font-mono text-zinc-200">
                            {run.datasetName}
                          </td>
                          <td className="px-3 py-2 font-mono">
                            <span
                              className={
                                run.summary.passRate >= 0.8
                                  ? "text-emerald-300"
                                  : "text-amber-300"
                              }
                            >
                              {Math.round(run.summary.passRate * 100)}% ({run.summary.passedCases}/
                              {run.summary.totalCases})
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-zinc-200">
                            {(run.summary.avgScore * 100).toFixed(1)}
                          </td>
                          {trendMetrics.slice(1).map((metric) => (
                            <td key={metric.key} className="px-3 py-2 font-mono text-zinc-300">
                              {formatMetric(run.summary[metric.key], metric)}
                            </td>
                          ))}
                          <td className="px-3 py-2 font-mono text-zinc-300">
                            {run.summary.compactionFidelity !== undefined
                              ? `${Math.round(run.summary.compactionFidelity * 100)}%`
                              : "-"}
                          </td>
                          <td className="px-3 py-2 text-zinc-500">
                            {new Date(run.createdAt).toLocaleString()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {runs.length > 0 && (
            <section aria-label="评测批次趋势" className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-xs font-semibold text-zinc-200">最近 12 批次趋势</h2>
                <select aria-label="趋势指标" value={trendKey}
                  onChange={({ target }) => {
                    const metric = trendMetrics.find(({ key }) => key === target.value);
                    if (metric) setTrendKey(metric.key);
                  }}
                  className="rounded border border-[#262f42] bg-[#0c1018] px-2 py-1 text-xs text-zinc-200">
                  {trendMetrics.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                </select>
              </div>
              {trend.length ? (
                <ol className="space-y-2">
                  {trend.map(({ run, value }) => (
                    <li key={run.id}>
                      <button type="button" onClick={() => setSelectedRunId(run.id)} aria-pressed={activeRun?.id === run.id}
                        className="grid w-full grid-cols-[8rem_minmax(0,1fr)_5rem] items-center gap-3 rounded px-2 py-1 text-left text-xs text-zinc-300 hover:bg-[#172033] aria-pressed:bg-[#172033]">
                        <span className="truncate" title={run.datasetName}>{run.datasetName}</span>
                        <span aria-hidden="true" className="h-2 rounded bg-[#22293b]">
                          <span className="block h-full rounded bg-sky-500" style={{ width: `${Math.min(100, value / trendMax * 100)}%` }} />
                        </span>
                        <span className="text-right font-mono">{formatMetric(value, trendMetric)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : <p className="text-xs text-zinc-400">这些批次没有记录此指标。</p>}
            </section>
          )}

          {/* 逐用例检查证据 + Trace 逐帧回放 */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">
                  用例检查明细 {activeRun ? `(${activeRun.datasetName})` : ""}
                </span>
              </div>

              {!activeRun ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  选择一个评测批次查看明细。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {activeRun.results.map((item) => (
                    <div
                      key={item.caseId}
                      className="rounded-lg border border-[#1f2637] bg-[#0d1019] p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {item.passed ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                          ) : (
                            <XCircle className="h-4 w-4 text-rose-400" />
                          )}
                          <span className="font-medium text-zinc-100">{item.title}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-zinc-400">
                            得分 {(item.score * 100).toFixed(0)}
                          </span>
                          {item.turnId && (
                            <button
                              type="button"
                              onClick={() => openTrace(item.turnId ?? null, item.failedEventSeq ?? null)}
                              className="rounded border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-sky-500/20"
                            >
                              {item.failedEventSeq == null ? "回放 Trace" : `定位事件 #${item.failedEventSeq}`}
                            </button>
                          )}
                        </div>
                      </div>

                      {typeof item.metrics?.beforeTokens === "number" && typeof item.metrics.afterTokens === "number" && (
                        <p className="mt-2 font-mono text-[11px] text-zinc-400">
                          原历史 {item.metrics.beforeTokens} Token → {(item.metrics.applied ?? item.metrics.triggered) === false ? "保留原文" : "检查点"} {item.metrics.afterTokens} Token
                          {typeof item.metrics.threshold === "number" && typeof item.metrics.window === "number" &&
                            `，触发线 ${item.metrics.threshold} / ${item.metrics.window} Token`}
                          {typeof item.metrics.tokenReductionRatio === "number" &&
                            `，Token 降幅 ${(item.metrics.tokenReductionRatio * 100).toFixed(1)}%`}
                          {item.metrics.applied === true &&
                            `，保留头部 ${item.metrics.headMessages} 条、尾部 ${item.metrics.tailMessages} 条，摘要覆盖 ${item.metrics.compactedMessages} 条`}
                        </p>
                      )}
                      <ul className="mt-2 space-y-1 text-[11px]">
                        {item.checks.map((chk, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <span
                              className={
                                chk.passed ? "text-emerald-400" : "text-rose-400"
                              }
                            >
                              {chk.passed ? "✓" : "✗"}
                            </span>
                            <span className="font-mono text-zinc-400">{chk.name}:</span>
                            <span className="text-zinc-300">{chk.message}</span>
                            {!chk.passed && chk.seq !== undefined && item.turnId && (
                              <button type="button" onClick={() => openTrace(item.turnId ?? null, chk.seq ?? null)}
                                className="text-sky-300 hover:underline">查看事件 #{chk.seq}</button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Trace 逐帧回放器 */}
            <section ref={tracePanel} aria-label="Trace 逐帧回放器" className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                  <Layers className="h-3.5 w-3.5 text-indigo-400" />
                  Trace 逐帧回放器
                </span>
                {sessionTracesQuery.data && sessionTracesQuery.data.turns.length > 0 && (
                  <select
                    value={selectedTurnId ?? ""}
                    aria-label="选择会话内轮次"
                    onChange={(e) => openTrace(e.target.value || null)}
                    className="max-w-[200px] rounded border border-[#262f42] bg-[#0c1018] px-2 py-1 font-mono text-[11px] text-zinc-200"
                  >
                    <option value="">选择会话内 Turn 回放</option>
                    {sessionTracesQuery.data.turns.map((t) => (
                      <option key={t.turnId} value={t.turnId}>
                        {t.turnId.slice(0, 10)} ({t.eventCount} events)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {!selectedTurnId ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  <Search className="mx-auto mb-2 h-5 w-5 text-zinc-600" />
                  点击左侧用例的“回放 Trace”或在上方选择一个真实会话与轮次查看逐帧事件。
                </div>
              ) : traceDetailQuery.isLoading ? (
                <div className="py-10 text-center text-xs text-zinc-400">加载轨迹中...</div>
              ) : traceDetailQuery.isError ? (
                <div role="alert" className="py-10 text-center text-xs text-rose-300">{traceDetailQuery.error.message}</div>
              ) : !frame ? (
                <div className="py-10 text-center text-xs text-zinc-400">该轮次暂无事件。</div>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button type="button" disabled={frameIndex === 0}
                      onClick={() => setSelectedSeq(events[frameIndex - 1]?.seq ?? null)}
                      className="rounded border border-[#262f42] px-2 py-1.5 text-zinc-200 disabled:opacity-40">
                      上一条
                    </button>
                    <select aria-label="选择轨迹事件" value={frame.seq}
                      onChange={(event) => setSelectedSeq(Number(event.target.value))}
                      className="max-w-full rounded border border-[#262f42] bg-[#0c1018] px-2 py-1.5 font-mono text-zinc-200">
                      {events.map((event) => <option key={event.id} value={event.seq}>#{event.seq} · {event.kind}</option>)}
                    </select>
                    <button type="button" disabled={frameIndex >= events.length - 1}
                      onClick={() => setSelectedSeq(events[frameIndex + 1]?.seq ?? null)}
                      className="rounded border border-[#262f42] px-2 py-1.5 text-zinc-200 disabled:opacity-40">
                      下一条
                    </button>
                    <a href={`/api/traces/${encodeURIComponent(selectedTurnId)}?format=jsonl`}
                      download={`${selectedTurnId}.jsonl`} className="text-sky-300 hover:underline">导出轮次 JSONL</a>
                    {traceDetailQuery.data?.sessionId && (
                      <a href={`/api/sessions/${encodeURIComponent(traceDetailQuery.data.sessionId)}/traces?format=jsonl`}
                        download={`${traceDetailQuery.data.sessionId}.jsonl`} className="text-sky-300 hover:underline">导出会话 JSONL</a>
                    )}
                  </div>
                  <div aria-live="polite" className="rounded-lg border border-[#1f2637] bg-[#0a0d14] p-2.5 text-xs">
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="text-sky-300">#{frame.seq} · {frame.kind}</span>
                      <span className="text-zinc-500">{new Date(frame.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <pre className="mt-1.5 max-h-80 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-zinc-300">
                      {JSON.stringify(requestMessages === undefined ? frame.payload : { ...frame.payload, messages: requestMessages }, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
