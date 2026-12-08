import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Brain,
  Database,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api } from "../api/client";

type MemoryTab = "builtin" | "external" | "skills";

export function MemoryCenter() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<MemoryTab>("builtin");

  // Layer 1 状态
  const [compareSessionId, setCompareSessionId] = useState<string>("");
  const [newTarget, setNewTarget] = useState<"memory" | "user">("memory");
  const [newBuiltinContent, setNewBuiltinContent] = useState("");
  const [builtinError, setBuiltinError] = useState<string | null>(null);

  // Layer 3 状态
  const [vectorQuery, setVectorQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [newExternalFact, setNewExternalFact] = useState("");

  // Layer 4 Skills 状态
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [editSkillName, setEditSkillName] = useState("");
  const [editSkillDesc, setEditSkillDesc] = useState("");
  const [editSkillTags, setEditSkillTags] = useState("");
  const [editSkillBody, setEditSkillBody] = useState("");
  const [isCreatingSkill, setIsCreatingSkill] = useState(false);

  const sessionsQuery = useQuery({
    queryKey: ["sessions", "memory-compare"],
    queryFn: () => api.listSessions({ limit: 20 }),
  });

  const builtinQuery = useQuery({
    queryKey: ["memory-builtin", compareSessionId],
    queryFn: () => api.getBuiltinMemory(compareSessionId || undefined),
  });

  const mutateBuiltinMutation = useMutation({
    mutationFn: api.mutateBuiltinMemory,
    onSuccess: () => {
      setNewBuiltinContent("");
      setBuiltinError(null);
      void queryClient.invalidateQueries({ queryKey: ["memory-builtin"] });
    },
    onError: (err: Error) => setBuiltinError(err.message),
  });

  const externalQuery = useQuery({
    queryKey: ["memory-external", submittedQuery, statusFilter],
    queryFn: () =>
      api.getExternalMemory({
        q: submittedQuery || undefined,
        status: statusFilter,
        limit: 40,
      }),
    enabled: tab === "external",
  });

  const createExternalMutation = useMutation({
    mutationFn: api.createExternalMemory,
    onSuccess: () => {
      setNewExternalFact("");
      void queryClient.invalidateQueries({ queryKey: ["memory-external"] });
    },
  });

  const deleteExternalMutation = useMutation({
    mutationFn: api.deleteExternalMemory,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["memory-external"] });
    },
  });

  const skillsQuery = useQuery({
    queryKey: ["skills"],
    queryFn: api.listSkills,
    enabled: tab === "skills",
  });

  const skillDetailQuery = useQuery({
    queryKey: ["skill-detail", selectedSkill],
    queryFn: async () => {
      const detail = await api.getSkill(selectedSkill!);
      setEditSkillName(detail.name);
      setEditSkillDesc(detail.description);
      setEditSkillTags(detail.tags.join(", "));
      setEditSkillBody(detail.body);
      return detail;
    },
    enabled: Boolean(tab === "skills" && selectedSkill && !isCreatingSkill),
  });

  const saveSkillMutation = useMutation({
    mutationFn: ({
      name,
      description,
      tags,
      body,
    }: {
      name: string;
      description: string;
      tags: string[];
      body: string;
    }) => api.saveSkill(name, { description, tags, body }),
    onSuccess: (saved) => {
      setIsCreatingSkill(false);
      setSelectedSkill(saved.name);
      void queryClient.invalidateQueries({ queryKey: ["skills"] });
      void queryClient.invalidateQueries({ queryKey: ["skill-detail", saved.name] });
    },
  });

  const deleteSkillMutation = useMutation({
    mutationFn: api.deleteSkill,
    onSuccess: () => {
      setSelectedSkill(null);
      void queryClient.invalidateQueries({ queryKey: ["skills"] });
    },
  });

  const builtin = builtinQuery.data;
  const memPercent = builtin
    ? Math.min(100, Math.round((builtin.usage.memory / builtin.limits.memory) * 100))
    : 0;
  const userPercent = builtin
    ? Math.min(100, Math.round((builtin.usage.user / builtin.limits.user) * 100))
    : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0d12]">
      {/* 顶部标签栏 */}
      <div className="flex items-center justify-between border-b border-[#1c2232] bg-[#0e1118] px-6 py-3">
        <div className="flex items-center gap-2">
          <Brain className="h-4 w-4 text-sky-400" />
          <h1 className="text-sm font-semibold text-zinc-100">记忆与技能中心</h1>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#22293b] bg-[#121622] p-1 text-xs">
          {[
            { id: "builtin" as const, label: "Layer 1 精选记忆", icon: Database },
            { id: "external" as const, label: "Layer 3 语义向量", icon: Brain },
            { id: "skills" as const, label: "Layer 4 Skills", icon: BookOpen },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={[
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
                  tab === item.id
                    ? "bg-sky-600 text-white"
                    : "text-zinc-400 hover:text-zinc-100",
                ].join(" ")}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl">
          {/* Layer 1 视图 */}
          {tab === "builtin" && (
            <div className="space-y-6">
              {/* 容量进度条 */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-zinc-200">
                      memory 分区（项目与环境事实）
                    </span>
                    <span className="font-mono text-zinc-400">
                      {builtin?.usage.memory ?? 0} / {builtin?.limits.memory ?? 2200} 字符
                    </span>
                  </div>
                  <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-[#1b2233]">
                    <div
                      className="h-full bg-sky-400 transition-all"
                      style={{ width: `${memPercent}%` }}
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-zinc-200">
                      user 分区（用户画像与习惯）
                    </span>
                    <span className="font-mono text-zinc-400">
                      {builtin?.usage.user ?? 0} / {builtin?.limits.user ?? 1375} 字符
                    </span>
                  </div>
                  <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-[#1b2233]">
                    <div
                      className="h-full bg-emerald-400 transition-all"
                      style={{ width: `${userPercent}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* 新增条目表单 */}
              <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                <div className="mb-2.5 text-xs font-semibold text-zinc-200">
                  新增 Layer 1 长期记忆（写入前自动通过提示词注入扫描与 Unicode 字符配额校验）
                </div>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <select
                    value={newTarget}
                    onChange={(e) => setNewTarget(e.target.value as "memory" | "user")}
                    className="rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-xs text-zinc-200"
                  >
                    <option value="memory">memory</option>
                    <option value="user">user</option>
                  </select>
                  <input
                    type="text"
                    value={newBuiltinContent}
                    onChange={(e) => setNewBuiltinContent(e.target.value)}
                    placeholder="输入简洁陈述式事实，例如：后端 Fastify 监听 3010 端口"
                    className="flex-1 rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500/50 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!newBuiltinContent.trim() || mutateBuiltinMutation.isPending}
                    onClick={() =>
                      mutateBuiltinMutation.mutate([
                        { action: "add", target: newTarget, content: newBuiltinContent.trim() },
                      ])
                    }
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    写入
                  </button>
                </div>
                {builtinError && (
                  <div className="mt-2 rounded-lg border border-rose-500/35 bg-rose-950/25 px-3 py-1.5 text-xs text-rose-300">
                    {builtinError}
                  </div>
                )}
              </div>

              {/* 数据库最新条目 + 冻结快照对比 */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                  <div className="mb-3 text-xs font-semibold text-zinc-200">
                    数据库最新条目 ({builtin?.entries.length ?? 0})
                  </div>
                  <div className="space-y-2">
                    {(builtin?.entries ?? []).length === 0 ? (
                      <div className="py-8 text-center text-xs text-zinc-500">
                        暂无 Layer 1 记忆条目
                      </div>
                    ) : (
                      builtin?.entries.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex items-start justify-between gap-2 rounded-lg border border-[#1f2637] bg-[#0d1019] p-3 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="mb-1 flex items-center gap-2 font-mono text-[10px]">
                              <span
                                className={
                                  entry.target === "memory"
                                    ? "rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300"
                                    : "rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300"
                                }
                              >
                                {entry.target}
                              </span>
                              <span className="text-zinc-500">{entry.charLength} chars</span>
                            </div>
                            <p className="text-zinc-200">{entry.content}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              mutateBuiltinMutation.mutate([
                                {
                                  action: "remove",
                                  target: entry.target,
                                  oldText: entry.content,
                                },
                              ])
                            }
                            className="rounded p-1 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-200">
                      会话冻结快照对比
                    </span>
                    <select
                      value={compareSessionId}
                      onChange={(e) => setCompareSessionId(e.target.value)}
                      className="max-w-[200px] rounded-md border border-[#262f42] bg-[#0c1018] px-2 py-1 text-[11px] text-zinc-300"
                    >
                      <option value="">选择会话对比冻结快照</option>
                      {(sessionsQuery.data?.sessions ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title || s.id.slice(0, 10)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {builtin?.frozenSnapshot ? (
                    <div className="space-y-3 font-mono text-[11px]">
                      <div className="text-zinc-500">
                        Hash: {builtin.frozenSnapshot.systemPromptHash ?? "未生成"}
                      </div>
                      <div>
                        <div className="mb-1 text-sky-300">Frozen memory block</div>
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-[#1f2637] bg-[#0a0d14] p-2.5 text-zinc-300">
                          {builtin.frozenSnapshot.memoryBlock || "(空)"}
                        </pre>
                      </div>
                      <div>
                        <div className="mb-1 text-emerald-300">Frozen user block</div>
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-[#1f2637] bg-[#0a0d14] p-2.5 text-zinc-300">
                          {builtin.frozenSnapshot.userBlock || "(空)"}
                        </pre>
                      </div>
                    </div>
                  ) : (
                    <div className="py-8 text-center text-xs text-zinc-500">
                      选择一个已有会话，即可对比其冻结的 System Prompt 记忆快照与数据库当前最新状态。
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Layer 3 pgvector 语义向量视图 */}
          {tab === "external" && (
            <div className="space-y-5">
              {/* 熔断器健康状态条 */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#22293b] bg-[#111520] px-4 py-3 text-xs">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <span className="font-medium text-zinc-200">
                    PgVectorMemoryProvider 熔断门控状态：
                  </span>
                  <span className="rounded bg-[#1a2234] px-2 py-0.5 font-mono text-sky-300">
                    {externalQuery.data?.circuitBreaker.state ?? "closed"}
                  </span>
                </div>
                <div className="flex items-center gap-4 font-mono text-[11px] text-zinc-400">
                  <span>
                    连续超时: {externalQuery.data?.circuitBreaker.consecutiveTimeouts ?? 0}
                  </span>
                  <span>
                    在途并发: {externalQuery.data?.circuitBreaker.inFlight ?? 0}
                  </span>
                </div>
              </div>

              {/* 即时语义搜索 + 手动新增 */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                  <div className="mb-2 text-xs font-semibold text-zinc-200">
                    pgvector HNSW Top-K 即时语义召回测试
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={vectorQuery}
                      onChange={(e) => setVectorQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setSubmittedQuery(vectorQuery.trim());
                      }}
                      placeholder="输入自然语言问题测试余弦相似度召回..."
                      className="flex-1 rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setSubmittedQuery(vectorQuery.trim())}
                      className="flex items-center gap-1 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500"
                    >
                      <Search className="h-3.5 w-3.5" />
                      检索
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                  <div className="mb-2 text-xs font-semibold text-zinc-200">
                    手动写入 Layer 3 语义事实（自动脱敏并计算 384 维向量）
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newExternalFact}
                      onChange={(e) => setNewExternalFact(e.target.value)}
                      placeholder="输入要归档的跨会话事实..."
                      className="flex-1 rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={!newExternalFact.trim() || createExternalMutation.isPending}
                      onClick={() =>
                        createExternalMutation.mutate({ factText: newExternalFact.trim() })
                      }
                      className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加
                    </button>
                  </div>
                </div>
              </div>

              {/* 过滤与列表 */}
              <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">
                    语义事实条目 ({externalQuery.data?.items.length ?? 0})
                  </span>
                  <div className="flex gap-1 text-[11px]">
                    {["all", "active", "superseded", "deleted"].map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={[
                          "rounded px-2 py-0.5 font-mono",
                          statusFilter === st
                            ? "bg-sky-500/20 text-sky-300"
                            : "text-zinc-500 hover:text-zinc-300",
                        ].join(" ")}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  {(externalQuery.data?.items ?? []).length === 0 ? (
                    <div className="py-8 text-center text-xs text-zinc-500">
                      暂无匹配的语义记忆条目
                    </div>
                  ) : (
                    externalQuery.data?.items.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-3 rounded-lg border border-[#1f2637] bg-[#0d1019] p-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2 font-mono text-[10px]">
                            <span
                              className={[
                                "rounded px-1.5 py-0.5",
                                item.status === "active"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : item.status === "superseded"
                                    ? "bg-amber-500/15 text-amber-300"
                                    : "bg-zinc-700/40 text-zinc-400",
                              ].join(" ")}
                            >
                              {item.status}
                            </span>
                            {typeof item.score === "number" && (
                              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
                                相似度 {(item.score * 100).toFixed(1)}%
                              </span>
                            )}
                            {item.supersededById && (
                              <span className="text-zinc-500">
                                被 {item.supersededById.slice(0, 10)} 覆盖
                              </span>
                            )}
                          </div>
                          <p className="text-zinc-200">{item.factText}</p>
                        </div>

                        {item.status !== "deleted" && (
                          <button
                            type="button"
                            onClick={() => deleteExternalMutation.mutate(item.id)}
                            className="rounded p-1 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Layer 4 Skills 技能库视图 */}
          {tab === "skills" && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">
                    技能列表 ({skillsQuery.data?.skills.length ?? 0})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingSkill(true);
                      setSelectedSkill(null);
                      setEditSkillName("");
                      setEditSkillDesc("");
                      setEditSkillTags("");
                      setEditSkillBody("# 新技能步骤\n\n1. ");
                    }}
                    className="flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
                  >
                    <Plus className="h-3 w-3" />
                    新建
                  </button>
                </div>

                <div className="space-y-1.5">
                  {(skillsQuery.data?.skills ?? []).map((skill) => (
                    <button
                      key={skill.name}
                      type="button"
                      onClick={() => {
                        setIsCreatingSkill(false);
                        setSelectedSkill(skill.name);
                      }}
                      className={[
                        "w-full rounded-lg border p-2.5 text-left transition-colors",
                        selectedSkill === skill.name && !isCreatingSkill
                          ? "border-sky-500/40 bg-[#172033]"
                          : "border-[#1f2637] bg-[#0d1019] hover:bg-[#151b29]",
                      ].join(" ")}
                    >
                      <div className="font-mono text-xs font-medium text-sky-300">
                        {skill.name}
                      </div>
                      <div className="mt-1 line-clamp-2 text-[11px] text-zinc-400">
                        {skill.description}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[#22293b] bg-[#111520] p-4 lg:col-span-2">
                {selectedSkill || isCreatingSkill ? (
                  <div className="space-y-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-200">
                        {isCreatingSkill ? "新建 SKILL.md" : `编辑技能: ${selectedSkill}`}
                      </span>
                      <div className="flex items-center gap-2">
                        {!isCreatingSkill && selectedSkill && (
                          <button
                            type="button"
                            onClick={() => deleteSkillMutation.mutate(selectedSkill)}
                            className="rounded-lg border border-rose-500/35 px-2.5 py-1 text-rose-300 hover:bg-rose-500/15"
                          >
                            删除
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!editSkillName.trim() || saveSkillMutation.isPending}
                          onClick={() =>
                            saveSkillMutation.mutate({
                              name: editSkillName.trim(),
                              description: editSkillDesc.trim(),
                              tags: editSkillTags
                                .split(",")
                                .map((t) => t.trim())
                                .filter(Boolean),
                              body: editSkillBody,
                            })
                          }
                          className="flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          <Save className="h-3.5 w-3.5" />
                          保存
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-zinc-400">技能标识（目录名）</label>
                        <input
                          type="text"
                          disabled={!isCreatingSkill}
                          value={editSkillName}
                          onChange={(e) => setEditSkillName(e.target.value)}
                          placeholder="例如：release-checklist"
                          className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-1.5 font-mono text-zinc-200 disabled:opacity-60"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-zinc-400">标签（逗号分隔）</label>
                        <input
                          type="text"
                          value={editSkillTags}
                          onChange={(e) => setEditSkillTags(e.target.value)}
                          placeholder="engineering, workflow"
                          className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-1.5 font-mono text-zinc-200"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-zinc-400">
                        精简描述（注入 System Prompt 索引）
                      </label>
                      <input
                        type="text"
                        value={editSkillDesc}
                        onChange={(e) => setEditSkillDesc(e.target.value)}
                        className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-1.5 text-zinc-200"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-zinc-400">SKILL.md 正文</label>
                      <textarea
                        rows={14}
                        value={
                          skillDetailQuery.isLoading && !isCreatingSkill
                            ? "加载中..."
                            : editSkillBody
                        }
                        onChange={(e) => setEditSkillBody(e.target.value)}
                        className="w-full rounded-lg border border-[#262f42] bg-[#0a0d14] p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-sky-500/50 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="py-16 text-center text-xs text-zinc-500">
                    在左侧选择一个技能查看或编辑，或点击“新建”沉淀新的流程技能。
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
