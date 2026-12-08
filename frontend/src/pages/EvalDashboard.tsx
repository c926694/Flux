import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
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
] as const satisfies ReadonlyArray<{
  key: keyof EvalRunDTO["summary"];
  label: string;
  percent: boolean;
}>;
type TrendMetric = (typeof trendMetrics)[number];

function formatMetric(value: number | undefined, metric: TrendMetric) {
  if (value === undefined) return "—";
  if (metric.percent)
    return `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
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
  const trend = runs
    .slice(0, 12)
    .reverse()
    .flatMap((run) => {
      const value = run.summary[trendMetric.key];
      return value === undefined ? [] : [{ run, value }];
    });
  const trendMax = trendMetric.percent ? 1 : Math.max(1, ...trend.map(({ value }) => value));
  const events = traceDetailQuery.data?.events ?? [];
  const frameIndex = Math.max(
    0,
    events.findIndex((event) => event.seq === selectedSeq),
  );
  const frame = events[frameIndex];
  const requestSeq = frame?.payload.requestSeq;
  const requestMessages =
    frame?.payload.messages ??
    (typeof requestSeq === "number"
      ? events.find(({ seq }) => seq === requestSeq)?.payload.messages
      : undefined);
  const checkTools = selectedDataset === "builtin-invariants";

  function openTrace(turnId: string | null, seq: number | null = null) {
    setSelectedTurnId(turnId);
    setSelectedSeq(seq);
    if (turnId) tracePanel.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-app)" }}
    >
      <header
        className="flex h-12 shrink-0 items-center justify-between border-b px-6"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <h1 className="text-[14px] font-semibold tracking-tight">评测与轨迹回放</h1>
        <span className="font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
          不变量断言 · 压缩保真度 · Trace 逐帧回放
        </span>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* 评测触发栏 */}
          <div className="flux-panel p-5">
            <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-4">
              <div>
                <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                  评测数据集
                </label>
                <select
                  aria-label="评测数据集"
                  value={selectedDataset}
                  onChange={(e) => setSelectedDataset(e.target.value)}
                  className="flux-input w-full px-3 py-2 font-mono"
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
                <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                  关联会话（可选）
                </label>
                <select
                  aria-label="关联会话"
                  value={targetSessionId}
                  disabled={selectedDataset === "live-agent"}
                  onChange={(e) => setTargetSessionId(e.target.value)}
                  className="flux-input w-full px-3 py-2 disabled:opacity-50"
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
                <label
                  className="flux-input flex w-full cursor-pointer items-center gap-2 px-3 py-2"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <input
                    type="checkbox"
                    checked={!checkTools && enableLlmJudge}
                    disabled={checkTools}
                    onChange={(e) => setEnableLlmJudge(e.target.checked)}
                    className="rounded"
                  />
                  启用 LLM-as-a-Judge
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
                      sessionId:
                        selectedDataset === "live-agent" ? undefined : targetSessionId || undefined,
                      toolExpectations:
                        checkTools && (requiredTools.trim() || forbiddenTools.trim())
                          ? {
                              requiredTools: requiredTools.split(/[\s,，]+/u).filter(Boolean),
                              forbiddenTools: forbiddenTools.split(/[\s,，]+/u).filter(Boolean),
                            }
                          : undefined,
                    })
                  }
                  className="flux-btn-primary flex w-full items-center justify-center gap-1.5 px-4 py-2 text-xs disabled:opacity-40 md:w-auto"
                >
                  <Play className="h-3.5 w-3.5" />
                  {triggerEvalMutation.isPending ? "评测执行中..." : "运行评测"}
                </button>
              </div>
            </div>

            {checkTools && (
              <div className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
                <label className="grid gap-1" style={{ color: "var(--text-secondary)" }}>
                  必用工具
                  <input
                    value={requiredTools}
                    onChange={(event) => setRequiredTools(event.target.value)}
                    placeholder="read_file, list_dir"
                    className="flux-input px-3 py-2 font-mono"
                  />
                </label>
                <label className="grid gap-1" style={{ color: "var(--text-secondary)" }}>
                  禁用工具
                  <input
                    value={forbiddenTools}
                    onChange={(event) => setForbiddenTools(event.target.value)}
                    placeholder="write_file, delete_file"
                    className="flux-input px-3 py-2 font-mono"
                  />
                </label>
              </div>
            )}

            {triggerEvalMutation.isError && (
              <p role="alert" className="mt-3 text-xs" style={{ color: "var(--danger)" }}>
                {triggerEvalMutation.error.message}
              </p>
            )}
          </div>

          {/* 历史批次对比表 */}
          <div className="flux-panel overflow-hidden">
            <div
              className="border-b px-4 py-3 text-xs font-semibold"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              历史评测批次对比 ({runs.length})
            </div>

            {runs.length === 0 ? (
              <div
                className="py-10 text-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                尚未运行评测批次，请点击上方按钮触发首次离线评测。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr
                      className="border-b font-mono text-[11px]"
                      style={{
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-muted)",
                      }}
                    >
                      <th className="px-4 py-2.5 font-medium">批次 ID</th>
                      <th className="px-4 py-2.5 font-medium">数据集</th>
                      <th className="px-4 py-2.5 font-medium">通过率</th>
                      <th className="px-4 py-2.5 font-medium">平均分</th>
                      {trendMetrics.slice(1).map(({ key, label }) => (
                        <th key={key} className="px-4 py-2.5 font-medium">
                          {label}
                        </th>
                      ))}
                      <th className="px-4 py-2.5 font-medium">压缩保真度</th>
                      <th className="px-4 py-2.5 font-medium">执行时间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                    {runs.map((run) => {
                      const selected = activeRun?.id === run.id;
                      return (
                        <tr
                          key={run.id}
                          onClick={() => setSelectedRunId(run.id)}
                          className="cursor-pointer transition-colors"
                          style={{
                            backgroundColor: selected ? "var(--bg-subtle)" : "transparent",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <td className="px-4 py-2.5 font-mono font-medium">
                            {run.id.slice(0, 12)}
                          </td>
                          <td className="px-4 py-2.5 font-mono" style={{ color: "var(--text-secondary)" }}>
                            {run.datasetName}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums">
                            <span
                              style={{
                                color:
                                  run.summary.passRate >= 0.8
                                    ? "var(--success)"
                                    : "var(--warning)",
                              }}
                            >
                              {Math.round(run.summary.passRate * 100)}% ({run.summary.passedCases}/
                              {run.summary.totalCases})
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums">
                            {(run.summary.avgScore * 100).toFixed(1)}
                          </td>
                          {trendMetrics.slice(1).map((metric) => (
                            <td
                              key={metric.key}
                              className="px-4 py-2.5 font-mono tabular-nums"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {formatMetric(run.summary[metric.key], metric)}
                            </td>
                          ))}
                          <td
                            className="px-4 py-2.5 font-mono tabular-nums"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {run.summary.compactionFidelity !== undefined
                              ? `${Math.round(run.summary.compactionFidelity * 100)}%`
                              : "—"}
                          </td>
                          <td className="px-4 py-2.5" style={{ color: "var(--text-muted)" }}>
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

          {/* 趋势对比 */}
          {runs.length > 0 && (
            <section aria-label="评测批次趋势" className="flux-panel p-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-xs font-semibold">最近 12 批次趋势</h2>
                <select
                  aria-label="趋势指标"
                  value={trendKey}
                  onChange={({ target }) => {
                    const metric = trendMetrics.find(({ key }) => key === target.value);
                    if (metric) setTrendKey(metric.key);
                  }}
                  className="flux-input px-2 py-1 text-xs"
                >
                  {trendMetrics.map(({ key, label }) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {trend.length ? (
                <ol className="space-y-1.5">
                  {trend.map(({ run, value }) => {
                    const active = activeRun?.id === run.id;
                    return (
                      <li key={run.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedRunId(run.id)}
                          aria-pressed={active}
                          className="grid w-full grid-cols-[9rem_minmax(0,1fr)_5rem] items-center gap-3 rounded-md px-2 py-1.5 text-left text-xs transition-colors"
                          style={{
                            backgroundColor: active ? "var(--bg-subtle)" : "transparent",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <span className="truncate font-mono" title={run.datasetName}>
                            {run.datasetName}
                          </span>
                          <span
                            aria-hidden="true"
                            className="h-1.5 overflow-hidden rounded-full"
                            style={{ backgroundColor: "var(--bg-active)" }}
                          >
                            <span
                              className="block h-full rounded-full"
                              style={{
                                width: `${Math.min(100, (value / trendMax) * 100)}%`,
                                backgroundColor: "var(--text-primary)",
                              }}
                            />
                          </span>
                          <span className="text-right font-mono tabular-nums">
                            {formatMetric(value, trendMetric)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                  这些批次没有记录此指标。
                </p>
              )}
            </section>
          )}

          {/* 逐用例检查证据 + Trace 逐帧回放 */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="flux-panel overflow-hidden">
              <div
                className="border-b px-4 py-3 text-xs font-semibold"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                用例检查明细 {activeRun ? `(${activeRun.datasetName})` : ""}
              </div>

              {!activeRun ? (
                <div
                  className="py-12 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  选择一个评测批次查看明细。
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                  {activeRun.results.map((item) => (
                    <div
                      key={item.caseId}
                      className="p-4 text-xs"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {item.passed ? (
                            <CheckCircle2 className="h-4 w-4" style={{ color: "var(--success)" }} />
                          ) : (
                            <XCircle className="h-4 w-4" style={{ color: "var(--danger)" }} />
                          )}
                          <span className="font-medium">{item.title}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className="font-mono text-[11px] tabular-nums"
                            style={{ color: "var(--text-muted)" }}
                          >
                            得分 {(item.score * 100).toFixed(0)}
                          </span>
                          {item.turnId && (
                            <button
                              type="button"
                              onClick={() =>
                                openTrace(item.turnId ?? null, item.failedEventSeq ?? null)
                              }
                              className="flux-btn-secondary px-2 py-0.5 font-mono text-[10.5px]"
                            >
                              {item.failedEventSeq == null
                                ? "回放 Trace"
                                : `定位事件 #${item.failedEventSeq}`}
                            </button>
                          )}
                        </div>
                      </div>

                      {typeof item.metrics?.beforeTokens === "number" &&
                        typeof item.metrics.afterTokens === "number" && (
                          <p
                            className="mt-2 font-mono text-[11px] leading-relaxed"
                            style={{ color: "var(--text-muted)" }}
                          >
                            原历史 {item.metrics.beforeTokens} Token →{" "}
                            {(item.metrics.applied ?? item.metrics.triggered) === false
                              ? "保留原文"
                              : "检查点"}{" "}
                            {item.metrics.afterTokens} Token
                            {typeof item.metrics.threshold === "number" &&
                              typeof item.metrics.window === "number" &&
                              `，触发线 ${item.metrics.threshold} / ${item.metrics.window} Token`}
                            {typeof item.metrics.tokenReductionRatio === "number" &&
                              `，Token 降幅 ${(item.metrics.tokenReductionRatio * 100).toFixed(1)}%`}
                            {item.metrics.applied === true &&
                              `，保留头部 ${item.metrics.headMessages} 条、尾部 ${item.metrics.tailMessages} 条，摘要覆盖 ${item.metrics.compactedMessages} 条`}
                          </p>
                        )}

                      <ul className="mt-2.5 space-y-1 text-[11px]">
                        {item.checks.map((chk, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <span
                              style={{
                                color: chk.passed ? "var(--success)" : "var(--danger)",
                              }}
                            >
                              {chk.passed ? "✓" : "✗"}
                            </span>
                            <span className="font-mono" style={{ color: "var(--text-muted)" }}>
                              {chk.name}:
                            </span>
                            <span style={{ color: "var(--text-secondary)" }}>{chk.message}</span>
                            {!chk.passed && chk.seq !== undefined && item.turnId && (
                              <button
                                type="button"
                                onClick={() => openTrace(item.turnId ?? null, chk.seq ?? null)}
                                className="hover:underline"
                                style={{ color: "var(--brand)" }}
                              >
                                查看事件 #{chk.seq}
                              </button>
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
            <section
              ref={tracePanel}
              aria-label="Trace 逐帧回放器"
              className="flux-panel overflow-hidden"
            >
              <div
                className="flex items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <Layers className="h-3.5 w-3.5" style={{ color: "var(--text-muted)" }} />
                  Trace 逐帧回放器
                </span>
                {sessionTracesQuery.data && sessionTracesQuery.data.turns.length > 0 && (
                  <select
                    value={selectedTurnId ?? ""}
                    aria-label="选择会话内轮次"
                    onChange={(e) => openTrace(e.target.value || null)}
                    className="flux-input max-w-[200px] px-2 py-1 font-mono text-[11px]"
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

              <div className="p-4">
                {!selectedTurnId ? (
                  <div
                    className="py-12 text-center text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Search className="mx-auto mb-2 h-5 w-5 opacity-50" />
                    点击用例的“回放 Trace”或在上方选择一个会话与轮次查看逐帧事件。
                  </div>
                ) : traceDetailQuery.isLoading ? (
                  <div
                    className="py-10 text-center text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    加载轨迹中...
                  </div>
                ) : traceDetailQuery.isError ? (
                  <div
                    role="alert"
                    className="py-10 text-center text-xs"
                    style={{ color: "var(--danger)" }}
                  >
                    {traceDetailQuery.error.message}
                  </div>
                ) : !frame ? (
                  <div
                    className="py-10 text-center text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    该轮次暂无事件。
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        disabled={frameIndex === 0}
                        onClick={() => setSelectedSeq(events[frameIndex - 1]?.seq ?? null)}
                        className="flux-btn-secondary px-2.5 py-1 text-xs disabled:opacity-40"
                      >
                        上一条
                      </button>
                      <select
                        aria-label="选择轨迹事件"
                        value={frame.seq}
                        onChange={(event) => setSelectedSeq(Number(event.target.value))}
                        className="flux-input max-w-full px-2.5 py-1 font-mono text-xs"
                      >
                        {events.map((event) => (
                          <option key={event.id} value={event.seq}>
                            #{event.seq} · {event.kind}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={frameIndex >= events.length - 1}
                        onClick={() => setSelectedSeq(events[frameIndex + 1]?.seq ?? null)}
                        className="flux-btn-secondary px-2.5 py-1 text-xs disabled:opacity-40"
                      >
                        下一条
                      </button>
                      <a
                        href={`/api/traces/${encodeURIComponent(selectedTurnId)}?format=jsonl`}
                        download={`${selectedTurnId}.jsonl`}
                        className="text-xs font-medium hover:underline"
                        style={{ color: "var(--brand)" }}
                      >
                        导出轮次 JSONL
                      </a>
                      {traceDetailQuery.data?.sessionId && (
                        <a
                          href={`/api/sessions/${encodeURIComponent(traceDetailQuery.data.sessionId)}/traces?format=jsonl`}
                          download={`${traceDetailQuery.data.sessionId}.jsonl`}
                          className="text-xs font-medium hover:underline"
                          style={{ color: "var(--brand)" }}
                        >
                          导出会话 JSONL
                        </a>
                      )}
                    </div>

                    <div
                      aria-live="polite"
                      className="rounded-lg border p-3 text-xs"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-medium">
                          #{frame.seq} · {frame.kind}
                        </span>
                        <span style={{ color: "var(--text-muted)" }}>
                          {new Date(frame.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <pre
                        className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {JSON.stringify(
                          requestMessages === undefined
                            ? frame.payload
                            : { ...frame.payload, messages: requestMessages },
                          null,
                          2,
                        )}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
