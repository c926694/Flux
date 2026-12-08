import { useState } from "react";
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

export function EvalDashboard() {
  const queryClient = useQueryClient();

  const [selectedDataset, setSelectedDataset] = useState("builtin-invariants");
  const [targetSessionId, setTargetSessionId] = useState("");
  const [enableLlmJudge, setEnableLlmJudge] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);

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
                  {(
                    datasetsQuery.data?.datasets ?? [
                      {
                        name: "builtin-invariants",
                        description: "内置确定性不变量检查",
                        caseCount: 4,
                        type: "trace_invariants",
                      },
                      {
                        name: "compaction-fidelity",
                        description: "上下文压缩保真度基准",
                        caseCount: 2,
                        type: "compaction_fidelity",
                      },
                    ]
                  ).map((ds) => (
                    <option key={ds.name} value={ds.name}>
                      {ds.name} ({ds.caseCount} cases)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">
                  关联真实会话 Trace（可选）
                </label>
                <select
                  value={targetSessionId}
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
                    checked={enableLlmJudge}
                    onChange={(e) => setEnableLlmJudge(e.target.checked)}
                    className="rounded border-zinc-600"
                  />
                  启用 LLM-as-a-Judge 语义评分
                </label>
              </div>

              <div className="flex items-end justify-end">
                <button
                  type="button"
                  disabled={triggerEvalMutation.isPending}
                  onClick={() =>
                    triggerEvalMutation.mutate({
                      datasetName: selectedDataset,
                      enableLlmJudge,
                      sessionId: targetSessionId || undefined,
                    })
                  }
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 md:w-auto"
                >
                  <Play className="h-3.5 w-3.5" />
                  {triggerEvalMutation.isPending ? "评测执行中..." : "运行离线评测"}
                </button>
              </div>
            </div>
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
                      <th className="px-3 py-2">缓存命中率</th>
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
                          <td className="px-3 py-2 font-mono text-zinc-300">
                            {run.summary.cacheHitRate !== undefined
                              ? `${Math.round(run.summary.cacheHitRate * 100)}%`
                              : "-"}
                          </td>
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
                              onClick={() => setSelectedTurnId(item.turnId!)}
                              className="rounded border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-sky-500/20"
                            >
                              回放 Trace
                            </button>
                          )}
                        </div>
                      </div>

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
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Trace 逐帧回放器 */}
            <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                  <Layers className="h-3.5 w-3.5 text-indigo-400" />
                  Trace 逐帧回放器
                </span>
                {sessionTracesQuery.data && sessionTracesQuery.data.turns.length > 0 && (
                  <select
                    value={selectedTurnId ?? ""}
                    onChange={(e) => setSelectedTurnId(e.target.value || null)}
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
              ) : (
                <div className="max-h-[480px] space-y-2 overflow-y-auto pr-1">
                  {(traceDetailQuery.data?.events ?? []).map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-lg border border-[#1f2637] bg-[#0a0d14] p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-sky-300">
                          #{ev.seq} · {ev.kind}
                        </span>
                        <span className="text-zinc-500">
                          {new Date(ev.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-zinc-300">
                        {JSON.stringify(ev.payload, null, 2)}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
