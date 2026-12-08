import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Clock,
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

  const runsQuery = useQuery({
    queryKey: ["cron-runs", selectedJobId],
    queryFn: () => api.listCronRuns(selectedJobId!),
    enabled: Boolean(selectedJobId),
    refetchInterval: 6000,
  });

  const skillsQuery = useQuery({ queryKey: ["skills"], queryFn: api.listSkills, enabled: mode === "agent" });

  const saveMutation = useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: Parameters<typeof api.createCronJob>[0] }) =>
      id ? api.updateCronJob(id, body) : api.createCronJob(body),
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
      setScanResult(await api.validateCronPrompt({ prompt, strict: true, skillName: skillName || undefined }));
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

  function startEditing(job: CronJobDTO) {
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
    saveMutation.mutate({ id: editingJobId, body: {
      name: name.trim(),
      scheduleType,
      scheduleExpr: scheduleExpr.trim(),
      mode,
      prompt: mode === "agent" ? prompt.trim() : null,
      skillName: mode === "agent" ? skillName || null : null,
      scriptPath: mode === "script" ? scriptPath.trim() : null,
      contextFromJobId: mode === "agent" ? contextFromJobId || null : null,
      maxRepeats: maxRepeats.trim() ? Number(maxRepeats) : null,
    } });
  };

  const jobs = jobsQuery.data?.jobs ?? [];
  const runs = runsQuery.data?.runs ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0d12]">
      <div className="flex items-center justify-between border-b border-[#1c2232] bg-[#0e1118] px-6 py-3">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-sky-400" />
          <h1 className="text-sm font-semibold text-zinc-100">定时任务调度看板</h1>
        </div>
        <span className="font-mono text-[11px] text-zinc-400">
          60s Ticker · PostgreSQL At-Most-Once 原子抢占
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* 创建表单 */}
          <div className="rounded-xl border border-[#22293b] bg-[#111520] p-5">
            <div className="mb-4 text-xs font-semibold text-zinc-200">
              {editingJobId ? "编辑定时任务" : "新建定时任务"}
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-4">
              <div>
                <label className="mb-1 block text-zinc-400">任务名称</label>
                <input
                  type="text"
                  aria-label="任务名称"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：每日工作区健康检查"
                  className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-zinc-100 focus:border-sky-500/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">调度类型</label>
                <select
                  value={scheduleType}
                  onChange={(e) => {
                    const next = e.target.value as "cron" | "interval" | "once";
                    setScheduleType(next);
                    if (next === "cron") setScheduleExpr("0 9 * * *");
                    if (next === "interval") setScheduleExpr("30m");
                    if (next === "once")
                      setScheduleExpr(new Date(Date.now() + 10 * 60 * 1000).toISOString());
                  }}
                  className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-zinc-200"
                >
                    <option value="cron">cron（UTC）</option>
                  <option value="interval">interval（例如 15m / 2h）</option>
                  <option value="once">once（ISO 时间戳）</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">时间表达式</label>
                <input
                  type="text"
                  aria-label="时间表达式"
                  value={scheduleExpr}
                  onChange={(e) => setScheduleExpr(e.target.value)}
                  className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-zinc-200 focus:border-sky-500/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">执行模式 / 重复上限</label>
                <div className="flex gap-2">
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as "agent" | "script")}
                    className="min-w-0 flex-1 whitespace-nowrap rounded-lg border border-[#262f42] bg-[#0c1018] px-2.5 py-2 font-mono text-zinc-200"
                  >
                    <option value="agent">agent</option>
                    <option value="script">工作区操作</option>
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={maxRepeats}
                    onChange={(e) => setMaxRepeats(e.target.value)}
                    placeholder="无限"
                    className="w-20 rounded-lg border border-[#262f42] bg-[#0c1018] px-2 py-2 font-mono text-zinc-200"
                  />
                </div>
              </div>
            </div>

            <div className="mt-3 text-xs">
              {mode === "agent" ? (
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-zinc-400">
                      任务提示词（写入前经过严格提示词注入与密钥外传扫描）
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleScanPrompt()}
                      className="text-[11px] text-sky-400 hover:underline"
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
                    className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] p-3 text-zinc-100 placeholder-zinc-500 focus:border-sky-500/50 focus:outline-none"
                  />
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-zinc-400">
                    工作区 JSON 操作文件路径或已登记的 Shell 文件名
                  </label>
                  <input
                    type="text"
                    value={scriptPath}
                    onChange={(e) => setScriptPath(e.target.value)}
                    placeholder="例如：checks/count-lines.json 或 daily-report.sh"
                    className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-zinc-200"
                  />
                </div>
              )}
            </div>

            {mode === "agent" && (
              <label className="mt-3 block text-xs text-zinc-400">
                任务技能（可选）
                <select value={skillName} onChange={(event) => { setSkillName(event.target.value); setScanResult(null); }}
                  className="mt-1 block w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-zinc-200">
                  <option value="">无</option>
                  {skillName && !skillsQuery.data?.skills.some(({ name }) => name === skillName) &&
                    <option value={skillName}>{skillName}</option>}
                  {skillsQuery.data?.skills.map(({ name }) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
            )}

            {mode === "agent" && jobs.some((job) => job.id !== editingJobId) && (
              <label className="mt-3 block text-xs text-zinc-400">
                前序任务
                <select
                  value={contextFromJobId}
                  onChange={(event) => setContextFromJobId(event.target.value)}
                  className="mt-1 block w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-zinc-200"
                >
                  <option value="">无</option>
                  {jobs.filter((job) => job.id !== editingJobId).map((job) => (
                    <option key={job.id} value={job.id}>{job.name}</option>
                  ))}
                </select>
              </label>
            )}

            {scanResult && (
              <div
                className={[
                  "mt-3 rounded-lg border px-3 py-2 text-xs",
                  scanResult.safe
                    ? "border-emerald-500/35 bg-emerald-950/20 text-emerald-300"
                    : "border-rose-500/40 bg-rose-950/25 text-rose-300",
                ].join(" ")}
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
              <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-950/25 px-3 py-2 text-xs text-rose-300">
                {formError}
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              {editingJobId && (
                <button type="button" onClick={resetForm} disabled={saveMutation.isPending}
                  className="rounded-lg border border-[#262f42] px-4 py-2 text-xs text-zinc-300 hover:bg-[#1a2234]">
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
                className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {editingJobId ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingJobId ? "保存定时任务" : "创建定时任务"}
              </button>
            </div>
          </div>

          {/* 任务列表 + 执行历史 */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
            <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4 md:col-span-3">
              <div className="mb-3 text-xs font-semibold text-zinc-200">
                任务列表 ({jobs.length})
              </div>

              {jobs.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  暂无定时任务，请在上方创建。
                </div>
              ) : (
                <div className="space-y-2">
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      onClick={() => setSelectedJobId(job.id)}
                      className={[
                        "cursor-pointer rounded-xl border p-3.5 transition-colors",
                        selectedJobId === job.id
                          ? "border-sky-500/40 bg-[#162033]"
                          : "border-[#1f2637] bg-[#0d1019] hover:bg-[#141a28]",
                      ].join(" ")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-semibold text-zinc-100">
                              {job.name}
                            </span>
                            <span
                              className={[
                                "rounded px-1.5 py-0.5 font-mono text-[10px]",
                                job.enabled
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-zinc-700/40 text-zinc-400",
                              ].join(" ")}
                            >
                              {job.enabled ? "运行中" : "已暂停"}
                            </span>
                            <span className="rounded bg-[#1a2234] px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                              {job.mode}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
                            <span>
                              {job.scheduleType}: {job.scheduleExpr}
                            </span>
                            <span>已执行 {job.runCount} 次</span>
                            {job.nextRunAt && (
                              <span>
                                下次: {new Date(job.nextRunAt).toLocaleString()}
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button type="button" aria-label={`编辑 ${job.name}`}
                            title="编辑任务" disabled={saveMutation.isPending} onClick={() => startEditing(job)}
                            className="rounded-md border border-[#262f42] p-1.5 text-zinc-300 hover:bg-[#1a2234]">
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="立即触发"
                            onClick={() => runNowMutation.mutate(job.id)}
                            className="rounded-md border border-sky-500/35 bg-sky-500/10 p-1.5 text-sky-300 hover:bg-sky-500/20"
                          >
                            <Zap className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title={job.enabled ? "暂停" : "恢复"}
                            onClick={() =>
                              toggleMutation.mutate({ id: job.id, enabled: !job.enabled })
                            }
                            className="rounded-md border border-[#262f42] p-1.5 text-zinc-300 hover:bg-[#1a2234]"
                          >
                            {job.enabled ? (
                              <Pause className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            title="删除"
                            onClick={() => deleteMutation.mutate(job.id)}
                            className="rounded-md border border-rose-500/30 p-1.5 text-rose-300 hover:bg-rose-500/15"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4 md:col-span-2">
              <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Terminal className="h-3.5 w-3.5 text-indigo-400" />
                运行历史 ({runs.length})
              </div>

              {!selectedJobId ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  点击左侧任务查看执行日志与独立会话记录。
                </div>
              ) : runs.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  该任务尚未产生运行记录，可点击闪电按钮立即触发一次。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {runs.map((run) => (
                    <div
                      key={run.id}
                      className="rounded-lg border border-[#1f2637] bg-[#0d1019] p-3 text-xs"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span
                          className={[
                            "rounded px-1.5 py-0.5",
                            run.status === "succeeded"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : run.status === "running"
                                ? "bg-sky-500/15 text-sky-300"
                                : "bg-rose-500/15 text-rose-300",
                          ].join(" ")}
                        >
                          {run.status}
                        </span>
                        <span className="text-zinc-500">
                          {run.durationMs !== null ? `${run.durationMs}ms` : "运行中"}
                        </span>
                      </div>

                      {run.outputSummary && (
                        <p className="mt-2 whitespace-pre-wrap text-[11px] text-zinc-300">
                          {run.outputSummary}
                        </p>
                      )}
                      {run.errorMessage && (
                        <p className="mt-2 font-mono text-[11px] text-rose-300">
                          {run.errorMessage}
                        </p>
                      )}

                      <div className="mt-2 flex items-center justify-between text-[10px] text-zinc-500">
                        <span>{new Date(run.createdAt).toLocaleString()}</span>
                        {run.sessionId && (
                          <button
                            type="button"
                            onClick={() => navigate(`/?session=${run.sessionId}`)}
                            className="flex items-center gap-1 text-sky-400 hover:underline"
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
