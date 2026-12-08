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

  const [compareSessionId, setCompareSessionId] = useState<string>("");
  const [newTarget, setNewTarget] = useState<"memory" | "user">("memory");
  const [newBuiltinContent, setNewBuiltinContent] = useState("");
  const [builtinError, setBuiltinError] = useState<string | null>(null);

  const [vectorQuery, setVectorQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [newExternalFact, setNewExternalFact] = useState("");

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
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-app)" }}
    >
      {/* 48px 原生顶栏 + 分段控件 */}
      <header
        className="flex h-12 shrink-0 items-center justify-between gap-4 border-b px-6"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <h1 className="text-[14px] font-semibold tracking-tight">记忆与技能中心</h1>

        <div
          className="flex items-center gap-0.5 rounded-lg p-0.5 text-xs"
          style={{ backgroundColor: "var(--bg-subtle)" }}
        >
          {[
            { id: "builtin" as const, label: "Layer 1 精选记忆", icon: Database },
            { id: "external" as const, label: "Layer 3 语义向量", icon: Brain },
            { id: "skills" as const, label: "Layer 4 Skills", icon: BookOpen },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-all"
                style={{
                  backgroundColor: active ? "var(--bg-surface)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  boxShadow: active ? "var(--shadow-xs)" : "none",
                }}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-5xl">
          {/* Layer 1 视图 */}
          {tab === "builtin" && (
            <div className="space-y-6">
              {/* 配额概览 */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flux-panel p-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">memory 分区（项目与环境事实）</span>
                    <span
                      className="font-mono tabular-nums"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {builtin?.usage.memory ?? 0} / {builtin?.limits.memory ?? 2200} 字符
                    </span>
                  </div>
                  <div
                    className="mt-2.5 h-1.5 overflow-hidden rounded-full"
                    style={{ backgroundColor: "var(--bg-subtle)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${memPercent}%`,
                        backgroundColor: "var(--text-primary)",
                      }}
                    />
                  </div>
                </div>

                <div className="flux-panel p-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">user 分区（用户画像与习惯）</span>
                    <span
                      className="font-mono tabular-nums"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {builtin?.usage.user ?? 0} / {builtin?.limits.user ?? 1375} 字符
                    </span>
                  </div>
                  <div
                    className="mt-2.5 h-1.5 overflow-hidden rounded-full"
                    style={{ backgroundColor: "var(--bg-subtle)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${userPercent}%`,
                        backgroundColor: "var(--brand)",
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* 新增条目 */}
              <div className="flux-panel p-4">
                <div className="mb-2.5 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  新增 Layer 1 长期记忆（写入前自动通过提示词注入扫描与 Unicode 配额校验）
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <select
                    aria-label="记忆分区"
                    value={newTarget}
                    onChange={(e) => setNewTarget(e.target.value as "memory" | "user")}
                    className="flux-input px-3 py-2 font-mono text-xs"
                  >
                    <option value="memory">memory</option>
                    <option value="user">user</option>
                  </select>
                  <input
                    type="text"
                    value={newBuiltinContent}
                    onChange={(e) => setNewBuiltinContent(e.target.value)}
                    placeholder="输入简洁陈述式事实，例如：后端 Fastify 监听 3010 端口"
                    className="flux-input flex-1 px-3 py-2 text-xs"
                  />
                  <button
                    type="button"
                    disabled={!newBuiltinContent.trim() || mutateBuiltinMutation.isPending}
                    onClick={() =>
                      mutateBuiltinMutation.mutate([
                        { action: "add", target: newTarget, content: newBuiltinContent.trim() },
                      ])
                    }
                    className="flux-btn-primary flex items-center justify-center gap-1.5 px-4 py-2 text-xs disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    写入
                  </button>
                </div>
                {builtinError && (
                  <div
                    className="mt-2.5 rounded-lg border px-3 py-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--danger-soft)",
                      borderColor: "var(--danger-border)",
                      color: "var(--danger)",
                    }}
                  >
                    {builtinError}
                  </div>
                )}
              </div>

              {/* 数据库条目 + 冻结快照对比 */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="flux-panel overflow-hidden">
                  <div
                    className="border-b px-4 py-3 text-xs font-semibold"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    数据库最新条目 ({builtin?.entries.length ?? 0})
                  </div>
                  <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                    {(builtin?.entries ?? []).length === 0 ? (
                      <div
                        className="py-10 text-center text-xs"
                        style={{ color: "var(--text-muted)" }}
                      >
                        暂无 Layer 1 记忆条目
                      </div>
                    ) : (
                      builtin?.entries.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex items-start justify-between gap-3 px-4 py-3 text-xs"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="mb-1 flex items-center gap-2 font-mono text-[10.5px]">
                              <span
                                className="rounded px-1.5 py-0.5"
                                style={{
                                  backgroundColor: "var(--bg-subtle)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {entry.target}
                              </span>
                              <span style={{ color: "var(--text-muted)" }}>
                                {entry.charLength} chars
                              </span>
                            </div>
                            <p className="leading-relaxed">{entry.content}</p>
                          </div>
                          <button
                            type="button"
                            aria-label="删除记忆条目"
                            onClick={() =>
                              mutateBuiltinMutation.mutate([
                                {
                                  action: "remove",
                                  target: entry.target,
                                  oldText: entry.content,
                                },
                              ])
                            }
                            className="flux-btn-ghost p-1"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="flux-panel overflow-hidden">
                  <div
                    className="flex items-center justify-between gap-2 border-b px-4 py-2.5"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <span className="text-xs font-semibold">会话冻结快照对比</span>
                    <select
                      aria-label="选择会话对比冻结快照"
                      value={compareSessionId}
                      onChange={(e) => setCompareSessionId(e.target.value)}
                      className="flux-input max-w-[210px] px-2 py-1 text-[11px]"
                    >
                      <option value="">选择会话对比冻结快照</option>
                      {(sessionsQuery.data?.sessions ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title || s.id.slice(0, 10)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="p-4">
                    {builtin?.frozenSnapshot ? (
                      <div className="space-y-3 font-mono text-[11px]">
                        <div style={{ color: "var(--text-muted)" }}>
                          Hash: {builtin.frozenSnapshot.systemPromptHash ?? "未生成"}
                        </div>
                        <div>
                          <div className="mb-1 text-[10.5px] uppercase" style={{ color: "var(--text-muted)" }}>
                            Frozen memory block
                          </div>
                          <pre
                            className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border p-2.5"
                            style={{
                              backgroundColor: "var(--bg-code)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {builtin.frozenSnapshot.memoryBlock || "(空)"}
                          </pre>
                        </div>
                        <div>
                          <div className="mb-1 text-[10.5px] uppercase" style={{ color: "var(--text-muted)" }}>
                            Frozen user block
                          </div>
                          <pre
                            className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border p-2.5"
                            style={{
                              backgroundColor: "var(--bg-code)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {builtin.frozenSnapshot.userBlock || "(空)"}
                          </pre>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="py-8 text-center text-xs"
                        style={{ color: "var(--text-muted)" }}
                      >
                        选择一个已有会话，对比其冻结的 System Prompt 记忆快照与数据库最新状态。
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Layer 3 语义向量视图 */}
          {tab === "external" && (
            <div className="space-y-5">
              <div className="flux-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4" style={{ color: "var(--success)" }} />
                  <span className="font-medium">PgVectorMemoryProvider 熔断门控</span>
                  <span
                    className="rounded px-2 py-0.5 font-mono text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {externalQuery.data?.circuitBreaker.state ?? "closed"}
                  </span>
                </div>
                <div
                  className="flex items-center gap-4 font-mono text-[11px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>连续超时: {externalQuery.data?.circuitBreaker.consecutiveTimeouts ?? 0}</span>
                  <span>在途并发: {externalQuery.data?.circuitBreaker.inFlight ?? 0}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="flux-panel p-4">
                  <div className="mb-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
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
                      placeholder="输入自然语言测试余弦相似度召回..."
                      className="flux-input flex-1 px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setSubmittedQuery(vectorQuery.trim())}
                      className="flux-btn-primary flex items-center gap-1 px-3.5 py-2 text-xs"
                    >
                      <Search className="h-3.5 w-3.5" />
                      检索
                    </button>
                  </div>
                </div>

                <div className="flux-panel p-4">
                  <div className="mb-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    手动写入 Layer 3 语义事实（自动脱敏并计算 384 维向量）
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newExternalFact}
                      onChange={(e) => setNewExternalFact(e.target.value)}
                      placeholder="输入要归档的跨会话事实..."
                      className="flux-input flex-1 px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={!newExternalFact.trim() || createExternalMutation.isPending}
                      onClick={() =>
                        createExternalMutation.mutate({ factText: newExternalFact.trim() })
                      }
                      className="flux-btn-secondary flex items-center gap-1 px-3.5 py-2 text-xs disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加
                    </button>
                  </div>
                </div>
              </div>

              <div className="flux-panel overflow-hidden">
                <div
                  className="flex items-center justify-between border-b px-4 py-3"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <span className="text-xs font-semibold">
                    语义事实条目 ({externalQuery.data?.items.length ?? 0})
                  </span>
                  <div
                    className="flex gap-0.5 rounded-md p-0.5 text-[11px]"
                    style={{ backgroundColor: "var(--bg-subtle)" }}
                  >
                    {["all", "active", "superseded", "deleted"].map((st) => {
                      const active = statusFilter === st;
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setStatusFilter(st)}
                          className="rounded px-2 py-0.5 font-mono transition-all"
                          style={{
                            backgroundColor: active ? "var(--bg-surface)" : "transparent",
                            color: active ? "var(--text-primary)" : "var(--text-muted)",
                            boxShadow: active ? "var(--shadow-xs)" : "none",
                          }}
                        >
                          {st}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                  {(externalQuery.data?.items ?? []).length === 0 ? (
                    <div
                      className="py-10 text-center text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      暂无匹配的语义记忆条目
                    </div>
                  ) : (
                    externalQuery.data?.items.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-3 px-4 py-3 text-xs"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2 font-mono text-[10.5px]">
                            <span
                              className="rounded px-1.5 py-0.5"
                              style={{
                                backgroundColor:
                                  item.status === "active"
                                    ? "var(--success-soft)"
                                    : item.status === "superseded"
                                      ? "var(--warning-soft)"
                                      : "var(--bg-subtle)",
                                color:
                                  item.status === "active"
                                    ? "var(--success)"
                                    : item.status === "superseded"
                                      ? "var(--warning)"
                                      : "var(--text-muted)",
                              }}
                            >
                              {item.status}
                            </span>
                            {item.score != null && (
                              <span
                                className="rounded px-1.5 py-0.5 tabular-nums"
                                style={{
                                  backgroundColor: "var(--brand-soft)",
                                  color: "var(--brand)",
                                }}
                              >
                                相似度 {(item.score * 100).toFixed(1)}%
                              </span>
                            )}
                            {item.supersededById && (
                              <span style={{ color: "var(--text-muted)" }}>
                                被 {item.supersededById.slice(0, 10)} 覆盖
                              </span>
                            )}
                          </div>
                          <p className="leading-relaxed">{item.factText}</p>
                        </div>

                        {item.status !== "deleted" && (
                          <button
                            type="button"
                            aria-label="删除语义记忆"
                            onClick={() => deleteExternalMutation.mutate(item.id)}
                            className="flux-btn-ghost p-1"
                            style={{ color: "var(--text-muted)" }}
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
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="flux-panel overflow-hidden">
                <div
                  className="flex items-center justify-between border-b px-4 py-3"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <span className="text-xs font-semibold">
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
                    className="flux-btn-primary flex items-center gap-1 px-2.5 py-1 text-[11px]"
                  >
                    <Plus className="h-3 w-3" />
                    新建
                  </button>
                </div>

                <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                  {(skillsQuery.data?.skills ?? []).map((skill) => {
                    const active = selectedSkill === skill.name && !isCreatingSkill;
                    return (
                      <button
                        key={skill.name}
                        type="button"
                        onClick={() => {
                          setIsCreatingSkill(false);
                          setSelectedSkill(skill.name);
                        }}
                        className="w-full px-4 py-3 text-left transition-colors"
                        style={{
                          backgroundColor: active ? "var(--bg-subtle)" : "transparent",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div className="font-mono text-xs font-medium">{skill.name}</div>
                        <div
                          className="mt-1 line-clamp-2 text-[11px] leading-relaxed"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {skill.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flux-panel p-5 md:col-span-2">
                {selectedSkill || isCreatingSkill ? (
                  <div className="space-y-3.5 text-xs">
                    <div
                      className="flex items-center justify-between border-b pb-3"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <span className="font-semibold">
                        {isCreatingSkill ? "新建 SKILL.md" : `编辑技能：${selectedSkill}`}
                      </span>
                      <div className="flex items-center gap-2">
                        {!isCreatingSkill && selectedSkill && (
                          <button
                            type="button"
                            onClick={() => deleteSkillMutation.mutate(selectedSkill)}
                            className="flux-btn-ghost px-2.5 py-1 text-xs"
                            style={{ color: "var(--danger)" }}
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
                          className="flux-btn-primary flex items-center gap-1 px-3 py-1.5 text-xs disabled:opacity-40"
                        >
                          <Save className="h-3.5 w-3.5" />
                          保存
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                          技能标识（目录名）
                        </label>
                        <input
                          type="text"
                          disabled={!isCreatingSkill}
                          value={editSkillName}
                          onChange={(e) => setEditSkillName(e.target.value)}
                          placeholder="例如：release-checklist"
                          className="flux-input w-full px-3 py-1.5 font-mono disabled:opacity-60"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                          标签（逗号分隔）
                        </label>
                        <input
                          type="text"
                          value={editSkillTags}
                          onChange={(e) => setEditSkillTags(e.target.value)}
                          placeholder="engineering, workflow"
                          className="flux-input w-full px-3 py-1.5 font-mono"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                        精简描述（注入 System Prompt 索引）
                      </label>
                      <input
                        type="text"
                        value={editSkillDesc}
                        onChange={(e) => setEditSkillDesc(e.target.value)}
                        className="flux-input w-full px-3 py-1.5"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block" style={{ color: "var(--text-secondary)" }}>
                        SKILL.md 正文
                      </label>
                      <textarea
                        rows={14}
                        value={
                          skillDetailQuery.isLoading && !isCreatingSkill
                            ? "加载中..."
                            : editSkillBody
                        }
                        onChange={(e) => setEditSkillBody(e.target.value)}
                        className="flux-input w-full p-3 font-mono text-xs leading-relaxed"
                      />
                    </div>
                  </div>
                ) : (
                  <div
                    className="py-16 text-center text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    从左侧列表选择技能进行查看或编辑，或点击“新建”沉淀新的流程技能。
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
