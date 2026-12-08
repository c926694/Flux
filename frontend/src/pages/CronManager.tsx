import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ExternalLink,
  Pause,
  Pencil,
  Play,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import type { CronJobDTO, PromptScanResult } from "../api/types";

export function CronManager() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scheduleType, setScheduleType] = useState<"cron" | "interval" | "once">("cron");
  const [scheduleExpr, setScheduleExpr] = useState("0 9 * * *");
  const [mode, setMode] = useState<"agent" | "script">("agent");
  const [prompt, setPrompt] = useState("");
  const [skillName, setSkillName] = useState("");
  const [scriptPath, setScriptPath] = useState("");
  const [maxRepeats, setMaxRepeats] = useState("");
  const [contextFromJobId, setContextFromJobId] = useState("");
  const [scanResult, setScanResult] = useState<PromptScanResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const jobsQuery = useQuery({
    queryKey: ["cron-jobs"],
    queryFn: api.listCronJobs,
    refetchInterval: 10000,
  });

  const skillsQuery = useQuery({
    queryKey: ["skills"],
    queryFn: api.listSkills,
  });

  const runsQuery = useQuery({
    queryKey: ["cron-runs", selectedJobId],
    queryFn: () => api.listCronRuns(selectedJobId!),
    enabled: Boolean(selectedJobId),
    refetchInterval: 6000,
  });

  const saveMutation = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string | null;
      body: Parameters<typeof api.createCronJob>[0];
    }) => (id ? api.updateCronJob(id, body) : api.createCronJob({ ...body, enabled: true })),
    onSuccess: (saved) => {
      resetForm();
      setSelectedJobId(saved.id);
      void queryClient.invalidateQueries({ queryKey: ["cron-jobs"] });
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.updateCronJob(id, { enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["cron-jobs"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: api.deleteCronJob,
    onSuccess: (_, id) => {
      if (selectedJobId === id) setSelectedJobId(null);
      if (editingJobId === id) resetForm();
      void queryClient.invalidateQueries({ queryKey: ["cron-jobs"] });
    },
  });

  const runNowMutation = useMutation({
    mutationFn: api.runCronJobNow,
    onSuccess: (_, id) => {
      setSelectedJobId(id);
      void queryClient.invalidateQueries({ queryKey: ["cron-jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["cron-runs", id] });
    },
  });

  const handleScanPrompt = async () => {
    if (!prompt.trim()) return;
    setFormError(null);
    try {
      const res = await api.validateCronPrompt({
        prompt,
        strict: true,
        ...(skillName ? { skillName } : {}),
      });
      setScanResult(res);
    } catch (error) {
      setFormError((error as Error).message);
    }
  };

  function resetForm() {
    setEditingJobId(null);
    setName("");
    setScheduleType("cron");
    setScheduleExpr("0 9 * * *");
    setMode("agent");
    setPrompt("");
    setSkillName("");
    setScriptPath("");
    setMaxRepeats("");
    setContextFromJobId("");
    setScanResult(null);
    setFormError(null);
  }

  function startEdit(job: CronJobDTO) {
    setEditingJobId(job.id);
    setSelectedJobId(job.id);
    setName(job.name);
    setScheduleType(job.scheduleType);
    setScheduleExpr(job.scheduleExpr);
    setMode(job.mode);
    setPrompt(job.prompt ?? "");
    setSkillName(job.skillName ?? "");
    setScriptPath(job.scriptPath ?? "");
    setMaxRepeats(job.maxRepeats === null ? "" : String(job.maxRepeats));
    setContextFromJobId(job.contextFromJobId ?? "");
    setScanResult(null);
    setFormError(null);
  }

  const handleSave = () => {
    setFormError(null);
    saveMutation.mutate({
      id: editingJobId,
      body: {
        name: name.trim(),
        scheduleType,
        scheduleExpr: scheduleExpr.trim(),
        mode,
        prompt: mode === "agent" ? prompt.trim() : null,
        skillName: mode === "agent" ? skillName || null : null,
        scriptPath: mode === "script" ? scriptPath.trim() : null,
        contextFromJobId: mode === "agent" ? contextFromJobId || null : null,
        maxRepeats: maxRepeats.trim() ? Number(maxRepeats) : null,
      },
    });
  };

  const jobs = jobsQuery.data?.jobs ?? [];
  const runs = runsQuery.data?.runs ?? [];

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-app)" }}
    >
      <header
        className="flex h-12 shrink-0 items-center justify-between border-b px-6"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <h1 className="text-[14px] font-semibold tracking-tight">定时任务调度</h1>
        <span className="font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
          60s Ticker · PostgreSQL At-Most-Once
        </span>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* 创建/编辑表单 */}
          <div className="flux-panel p-5">
            <div className="mb-4 text-xs font-semibold">
              {editingJobId ? "编辑定时任务" : "新建定时任务"}
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-4">
              <div>
                <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                  任务名称
                </label>
                <input
                  type="text"
                  aria-label="任务名称"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：每日工作区健康检查"
                  className="flux-input w-full px-3 py-2"
                />
              </div>

              <div>
                <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                  调度类型
                </label>
                <select
                  aria-label="调度类型"
                  value={scheduleType}
                  onChange={(e) => {
                    const next = e.target.value as "cron" | "interval" | "once";
                    setScheduleType(next);
                    if (next === "cron") setScheduleExpr("0 9 * * *");
                    if (next === "interval") setScheduleExpr("30m");
                    if (next === "once")
                      setScheduleExpr(new Date(Date.now() + 10 * 60 * 1000).toISOString());
                  }}
                  className="flux-input w-full px-3 py-2 font-mono"
                >
                  <option value="cron">cron（UTC）</option>
                  <option value="interval">interval（15m / 2h）</option>
                  <option value="once">once（ISO 时间戳）</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                  时间表达式
                </label>
                <input
                  type="text"
                  aria-label="时间表达式"
                  value={scheduleExpr}
                  onChange={(e) => setScheduleExpr(e.target.value)}
                  className="flux-input w-full px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                  执行模式 / 重复上限
                </label>
                <div className="flex gap-2">
                  <select
                    aria-label="执行模式"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as "agent" | "script")}
                    className="flux-input min-w-0 flex-1 whitespace-nowrap px-2.5 py-2 font-mono"
                  >
                    <option value="agent">agent</option>
                    <option value="script">script</option>
                  </select>
                  <input
                    type="number"
                    aria-label="重复上限"
                    min={1}
                    value={maxRepeats}
                    onChange={(e) => setMaxRepeats(e.target.value)}
                    placeholder="无限"
                    className="flux-input w-20 px-2 py-2 font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="mt-3.5 text-xs">
              {mode === "agent" ? (
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label style={{ color: "var(--text-secondary)" }}>
                      任务提示词（写入前自动通过严格注入与凭据外传扫描）
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleScanPrompt()}
                      className="text-[11px] font-medium hover:underline"
                      style={{ color: "var(--brand)" }}
                    >
                      立即安全扫描预览
                    </button>
                  </div>
                  <textarea
                    aria-label="任务提示词"
                    rows={3}
                    value={prompt}
                    onChange={(e) => {
                      setPrompt(e.target.value);
                      setScanResult(null);
                    }}
                    placeholder="描述定时执行的 Agent 目标..."
                    className="flux-input w-full p-3 leading-relaxed"
                  />
                </div>
              ) : (
                <div>
                  <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                    工作区 JSON 操作文件路径或已登记的 Shell 文件名
                  </label>
                  <input
                    type="text"
                    value={scriptPath}
                    onChange={(e) => setScriptPath(e.target.value)}
                    placeholder="例如：checks/count-lines.json 或 daily-report.sh"
                    className="flux-input w-full px-3 py-2 font-mono"
                  />
                </div>
              )}
            </div>

            {mode === "agent" && (
              <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="cron-skill-select"
                    className="mb-1 block"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    任务技能（可选）
                  </label>
                  <select
                    id="cron-skill-select"
                    value={skillName}
                    onChange={(event) => {
                      setSkillName(event.target.value);
                      setScanResult(null);
                    }}
                    className="flux-input h-[34px] w-full px-3 text-xs"
                  >
                    <option value="">无</option>
                    {skillName &&
                      !skillsQuery.data?.skills.some(({ name: n }) => n === skillName) && (
                        <option value={skillName}>{skillName}</option>
                      )}
                    {skillsQuery.data?.skills.map(({ name: n }) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>

                {jobs.some((job) => job.id !== editingJobId) && (
                  <div>
                    <label
                      htmlFor="cron-context-job-select"
                      className="mb-1 block"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      前序任务输出引用（可选）
                    </label>
                    <select
                      id="cron-context-job-select"
                      value={contextFromJobId}
                      onChange={(event) => setContextFromJobId(event.target.value)}
                      className="flux-input h-[34px] w-full px-3 text-xs"
                    >
                      <option value="">无</option>
                      {jobs
                        .filter((job) => job.id !== editingJobId)
                        .map((job) => (
                          <option key={job.id} value={job.id}>
                            {job.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {scanResult && (
              <div
                className="mt-3 rounded-lg border px-3 py-2 text-xs"
                style={
                  scanResult.safe
                    ? {
                        backgroundColor: "var(--success-soft)",
                        borderColor: "var(--success-border)",
                        color: "var(--success)",
                      }
                    : {
                        backgroundColor: "var(--danger-soft)",
                        borderColor: "var(--danger-border)",
                        color: "var(--danger)",
                      }
                }
              >
                {scanResult.safe ? (
                  <div className="flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4" />
                    {skillName ? "任务提示词与所选技能通过扫描。" : "任务提示词通过严格扫描。"}
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center gap-1.5 font-medium">
                      <ShieldAlert className="h-4 w-4" />
                      命中安全拦截规则（{scanResult.findings.length} 项）：
                    </div>
                    <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                      {scanResult.findings.map((f, i) => (
                        <li key={i}>
                          [{f.rule}] {f.message} — {f.snippet}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {formError && (
              <div
                className="mt-3 rounded-lg border px-3 py-2 text-xs"
                style={{
                  backgroundColor: "var(--danger-soft)",
                  borderColor: "var(--danger-border)",
                  color: "var(--danger)",
                }}
              >
                {formError}
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              {editingJobId && (
                <button
                  type="button"
                  onClick={resetForm}
                  disabled={saveMutation.isPending}
                  className="flux-btn-secondary px-3.5 py-1.5 text-xs"
                >
                  取消编辑
                </button>
              )}
              <button
                type="button"
                disabled={
                  !name.trim() ||
                  !scheduleExpr.trim() ||
                  (mode === "agent" ? !prompt.trim() : !scriptPath.trim()) ||
                  saveMutation.isPending
                }
                onClick={handleSave}
                className="flux-btn-primary flex items-center gap-1.5 px-4 py-1.5 text-xs disabled:opacity-40"
              >
                {editingJobId ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingJobId ? "保存定时任务" : "创建定时任务"}
              </button>
            </div>
          </div>

          {/* 任务列表 + 执行历史 */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
            <div className="flux-panel overflow-hidden md:col-span-3">
              <div
                className="border-b px-4 py-3 text-xs font-semibold"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                任务列表 ({jobs.length})
              </div>

              {jobs.length === 0 ? (
                <div
                  className="py-12 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  暂无定时任务，请在上方创建。
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                  {jobs.map((job) => {
                    const selected = selectedJobId === job.id;
                    return (
                      <div
                        key={job.id}
                        onClick={() => setSelectedJobId(job.id)}
                        className="cursor-pointer px-4 py-3 transition-colors"
                        style={{
                          backgroundColor: selected ? "var(--bg-subtle)" : "transparent",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[13px] font-medium">{job.name}</span>
                              <span
                                className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                                style={
                                  job.enabled
                                    ? {
                                        backgroundColor: "var(--success-soft)",
                                        color: "var(--success)",
                                      }
                                    : {
                                        backgroundColor: "var(--bg-subtle)",
                                        color: "var(--text-muted)",
                                      }
                                }
                              >
                                {job.enabled ? "运行中" : "已暂停"}
                              </span>
                              <span
                                className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                                style={{
                                  backgroundColor: "var(--bg-subtle)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {job.mode}
                              </span>
                              {job.skillName && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                                  style={{
                                    backgroundColor: "var(--brand-soft)",
                                    color: "var(--brand)",
                                  }}
                                >
                                  skill:{job.skillName}
                                </span>
                              )}
                            </div>

                            <div
                              className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums"
                              style={{ color: "var(--text-muted)" }}
                            >
                              <span>
                                {job.scheduleType}: {job.scheduleExpr}
                              </span>
                              <span>已执行 {job.runCount} 次</span>
                              {job.nextRunAt && (
                                <span>下次: {new Date(job.nextRunAt).toLocaleString()}</span>
                              )}
                            </div>
                          </div>

                          <div
                            className="flex shrink-0 items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              aria-label="编辑任务"
                              title="编辑"
                              onClick={() => startEdit(job)}
                              className="flux-btn-ghost p-1.5"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label="立即触发"
                              title="立即触发"
                              onClick={() => runNowMutation.mutate(job.id)}
                              className="flux-btn-ghost p-1.5"
                              style={{ color: "var(--brand)" }}
                            >
                              <Zap className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={job.enabled ? "暂停任务" : "恢复任务"}
                              title={job.enabled ? "暂停" : "恢复"}
                              onClick={() =>
                                toggleMutation.mutate({ id: job.id, enabled: !job.enabled })
                              }
                              className="flux-btn-ghost p-1.5"
                            >
                              {job.enabled ? (
                                <Pause className="h-3.5 w-3.5" />
                              ) : (
                                <Play className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              aria-label="删除任务"
                              title="删除"
                              onClick={() => deleteMutation.mutate(job.id)}
                              className="flux-btn-ghost p-1.5"
                              style={{ color: "var(--danger)" }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flux-panel overflow-hidden md:col-span-2">
              <div
                className="flex items-center gap-1.5 border-b px-4 py-3 text-xs font-semibold"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <Terminal className="h-3.5 w-3.5" style={{ color: "var(--text-muted)" }} />
                运行历史 ({runs.length})
              </div>

              {!selectedJobId ? (
                <div
                  className="py-12 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  点击任务查看执行日志与独立会话记录。
                </div>
              ) : runs.length === 0 ? (
                <div
                  className="py-12 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  该任务尚未产生运行记录，可点击闪电按钮立即触发。
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                  {runs.map((run) => (
                    <div
                      key={run.id}
                      className="px-4 py-3 text-xs"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span
                          className="rounded px-1.5 py-0.5"
                          style={
                            run.status === "succeeded"
                              ? {
                                  backgroundColor: "var(--success-soft)",
                                  color: "var(--success)",
                                }
                              : run.status === "running"
                                ? {
                                    backgroundColor: "var(--brand-soft)",
                                    color: "var(--brand)",
                                  }
                                : {
                                    backgroundColor: "var(--danger-soft)",
                                    color: "var(--danger)",
                                  }
                          }
                        >
                          {run.status}
                        </span>
                        <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                          {run.durationMs !== null ? `${run.durationMs}ms` : "运行中"}
                        </span>
                      </div>

                      {run.outputSummary && (
                        <p
                          className="mt-2 whitespace-pre-wrap text-[11.5px] leading-relaxed"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {run.outputSummary}
                        </p>
                      )}
                      {run.errorMessage && (
                        <p className="mt-2 font-mono text-[11px]" style={{ color: "var(--danger)" }}>
                          {run.errorMessage}
                        </p>
                      )}

                      <div
                        className="mt-2 flex items-center justify-between text-[10.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>{new Date(run.createdAt).toLocaleString()}</span>
                        {run.sessionId && (
                          <button
                            type="button"
                            onClick={() => navigate(`/?session=${run.sessionId}`)}
                            className="flex items-center gap-1 font-medium hover:underline"
                            style={{ color: "var(--brand)" }}
                          >
                            查看会话
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                      </div>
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
