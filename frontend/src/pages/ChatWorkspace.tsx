import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  ArrowUp,
  Bot,
  Brain,
  FolderOpen,
  Hash,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Shield,
  ShieldCheck,
  Square,
  Trash2,
  User,
  X,
} from "lucide-react";
import { api, streamSessionTurn } from "../api/client";
import type {
  MessageDTO,
  PermissionMode,
  SessionDTO,
  ToolApprovalDTO,
  TurnStreamEvent,
} from "../api/types";
import { ApprovalCard } from "../components/ApprovalCard";
import {
  ContextCheckpointCard,
  ContextPrunedBanner,
} from "../components/ContextCheckpointCard";
import { InspectorPanel } from "../components/InspectorPanel";
import { MarkdownRenderer } from "../components/MarkdownRenderer";
import { ToolCallCard, type ToolCallDisplay } from "../components/ToolCallCard";

interface LiveTurnState {
  turnId: string;
  userText: string;
  assistantText: string;
  recalledMemories: Array<{ id: string; factText: string; score: number }>;
  prunedEvents: Array<{ prunedCount: number; savedChars: number }>;
  compressedEvents: Array<{
    checkpointMessageId: string;
    beforeTokens: number;
    afterTokens: number;
    compactedMessageCount: number;
    compressionCount: number;
    summaryPreview: string;
  }>;
  tools: ToolCallDisplay[];
  approvals: ToolApprovalDTO[];
  error: string | null;
}

export function ChatWorkspace() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSessionId = searchParams.get("session");

  const [sourceFilter, setSourceFilter] = useState<"all" | "web" | "cron">("all");
  const [showInspector, setShowInspector] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1180 : true,
  );
  const [showNewModal, setShowNewModal] = useState(false);
  const [showPromptModal, setShowPromptModal] = useState(false);
  const [newWorkspace, setNewWorkspace] = useState("");
  const [newPermission, setNewPermission] = useState<PermissionMode>("tiered");
  const [titleDraft, setTitleDraft] = useState<{ id: string; value: string } | null>(null);

  const [input, setInput] = useState("");
  const [maxIterations, setMaxIterations] = useState(16);
  const [isStreaming, setIsStreaming] = useState(false);
  const [liveTurn, setLiveTurn] = useState<LiveTurnState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollBottomRef = useRef<HTMLDivElement | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["sessions", sourceFilter],
    queryFn: () =>
      api.listSessions({
        limit: 60,
        source: sourceFilter === "all" ? undefined : sourceFilter,
        includeCron: sourceFilter !== "web",
      }),
  });

  const sessions = sessionsQuery.data?.sessions ?? [];

  // 如果 URL 未指定会话且已有会话，自动选中最近一个
  useEffect(() => {
    if (!activeSessionId && sessions.length > 0) {
      setSearchParams({ session: sessions[0].id }, { replace: true });
    }
  }, [activeSessionId, sessions, setSearchParams]);

  const sessionDetailQuery = useQuery({
    queryKey: ["session-detail", activeSessionId],
    queryFn: () => api.getSession(activeSessionId!),
    enabled: Boolean(activeSessionId),
  });

  const messagesQuery = useQuery({
    queryKey: ["messages", activeSessionId],
    queryFn: () => api.getMessages(activeSessionId!, true),
    enabled: Boolean(activeSessionId),
  });

  const approvalsQuery = useQuery({
    queryKey: ["approvals", activeSessionId],
    queryFn: () => api.getApprovals(activeSessionId!, "pending"),
    enabled: Boolean(activeSessionId),
    refetchInterval: isStreaming ? 2500 : false,
  });

  const activeSession: SessionDTO | null =
    sessionDetailQuery.data ??
    sessions.find((s) => s.id === activeSessionId) ??
    null;

  const createSessionMutation = useMutation({
    mutationFn: api.createSession,
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      setSearchParams({ session: created.id });
      setShowNewModal(false);
      setNewWorkspace("");
    },
  });

  const deleteSessionMutation = useMutation({
    mutationFn: api.deleteSession,
    onSuccess: (_, deletedId) => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (activeSessionId === deletedId) {
        setSearchParams({});
      }
    },
  });

  const togglePermissionMutation = useMutation({
    mutationFn: ({ id, permissionMode }: { id: string; permissionMode: PermissionMode }) =>
      api.updateSession(id, { permissionMode }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-detail", updated.id] });
    },
  });

  const renameSession = useMutation({
    mutationFn: ({ id, value }: { id: string; value: string }) => api.updateSession(id, { title: value.trim() }),
    onSuccess: (updated) => {
      setTitleDraft((draft) => draft?.id === updated.id ? null : draft);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-detail", updated.id] });
    },
  });
  const activeTitleDraft = titleDraft?.id === activeSessionId ? titleDraft : null;

  // 消息更新时自动滚动至底部
  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messagesQuery.data?.messages.length, liveTurn?.assistantText, liveTurn?.tools.length, liveTurn?.approvals.length]);

  // 把数据库中的 tool 消息与前一条 assistant.toolCalls 按 toolCallId 关联组装
  const groupedMessages = useMemo(() => {
    const raw = messagesQuery.data?.messages ?? [];
    const toolResultMap = new Map<string, MessageDTO>();
    for (const msg of raw) {
      if (msg.role === "tool" && msg.toolCallId) {
        toolResultMap.set(msg.toolCallId, msg);
      }
    }
    return { raw, toolResultMap };
  }, [messagesQuery.data?.messages]);

  const handleResolveApproval = async (
    approvalId: string,
    decision: "approved" | "rejected",
    options?: { note?: string; enableFullAccess?: boolean },
  ) => {
    const result = await api.resolveApproval(approvalId, {
      decision,
      note: options?.note,
      enableFullAccess: options?.enableFullAccess,
    });
    setLiveTurn((prev) =>
      prev
        ? {
            ...prev,
            approvals: prev.approvals.map((a) => (a.id === approvalId ? result.approval : a)),
          }
        : prev,
    );
    void queryClient.invalidateQueries({ queryKey: ["approvals", activeSessionId] });
    void queryClient.invalidateQueries({ queryKey: ["session-detail", activeSessionId] });
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
  };

  const handleSend = async () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;

    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      const created = await createSessionMutation.mutateAsync({
        permissionMode: "tiered",
        source: "web",
      });
      targetSessionId = created.id;
    }

    setInput("");
    setIsStreaming(true);
    setLiveTurn({
      turnId: "pending",
      userText: trimmed,
      assistantText: "",
      recalledMemories: [],
      prunedEvents: [],
      compressedEvents: [],
      tools: [],
      approvals: [],
      error: null,
    });

    const controller = new AbortController();
    abortRef.current = controller;
    let turnDone = false;

    const finishTurn = async () => {
      if (turnDone) return;
      turnDone = true;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["messages", targetSessionId] }),
        queryClient.invalidateQueries({ queryKey: ["session-detail", targetSessionId] }),
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["todos", targetSessionId] }),
        queryClient.invalidateQueries({ queryKey: ["workspace-files", targetSessionId] }),
        queryClient.invalidateQueries({ queryKey: ["approvals", targetSessionId] }),
      ]);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLiveTurn((prev) => (prev?.error ? prev : null));
        setIsStreaming(false);
      }
    };

    const handleEvent = (event: TurnStreamEvent) => {
      switch (event.type) {
        case "turn_start":
          setLiveTurn((prev) => (prev ? { ...prev, turnId: event.data.turnId } : prev));
          break;
        case "memory_recalled":
          setLiveTurn((prev) =>
            prev ? { ...prev, recalledMemories: event.data.items } : prev,
          );
          break;
        case "context_pruned":
          setLiveTurn((prev) =>
            prev
              ? {
                  ...prev,
                  prunedEvents: [
                    ...prev.prunedEvents,
                    { prunedCount: event.data.prunedCount, savedChars: event.data.savedChars },
                  ],
                }
              : prev,
          );
          break;
        case "context_compressed":
          setLiveTurn((prev) =>
            prev
              ? {
                  ...prev,
                  compressedEvents: [...prev.compressedEvents, event.data],
                }
              : prev,
          );
          break;
        case "text_delta":
          setLiveTurn((prev) =>
            prev ? { ...prev, assistantText: prev.assistantText + event.data.delta } : prev,
          );
          break;
        case "tool_start":
          setLiveTurn((prev) =>
            prev
              ? {
                  ...prev,
                  tools: [
                    ...prev.tools,
                    {
                      toolCallId: event.data.toolCallId,
                      toolName: event.data.toolName,
                      arguments: event.data.arguments,
                      riskLevel: event.data.riskLevel,
                      status: "running",
                    },
                  ],
                }
              : prev,
          );
          break;
        case "approval_required":
          setLiveTurn((prev) =>
            prev
              ? {
                  ...prev,
                  approvals: [
                    ...prev.approvals.filter((a) => a.id !== event.data.approval.id),
                    event.data.approval,
                  ],
                }
              : prev,
          );
          break;
        case "approval_resolved":
          setLiveTurn((prev) =>
            prev
              ? {
                  ...prev,
                  approvals: prev.approvals.map((a) =>
                    a.id === event.data.approval.id ? event.data.approval : a,
                  ),
                }
              : prev,
          );
          break;
        case "tool_end":
          setLiveTurn((prev) =>
            prev
              ? {
                  ...prev,
                  tools: prev.tools.map((t) =>
                    t.toolCallId === event.data.toolCallId
                      ? {
                          ...t,
                          status: event.data.status,
                          output: event.data.outputPreview,
                          durationMs: event.data.durationMs,
                        }
                      : t,
                  ),
                }
              : prev,
          );
          void queryClient.invalidateQueries({ queryKey: ["todos", targetSessionId] });
          void queryClient.invalidateQueries({ queryKey: ["workspace-files", targetSessionId] });
          break;
        case "usage_update":
          queryClient.setQueryData<SessionDTO | undefined>(
            ["session-detail", targetSessionId],
            (old) =>
              old
                ? {
                    ...old,
                    totalInputTokens: event.data.totalInputTokens,
                    totalOutputTokens: event.data.totalOutputTokens,
                    totalCachedTokens: event.data.totalCachedTokens,
                    estimatedContextTokens: event.data.estimatedContextTokens,
                    contextWindow: event.data.contextWindow,
                  }
                : old,
          );
          break;
        case "title_updated":
          void queryClient.invalidateQueries({ queryKey: ["sessions"] });
          void queryClient.invalidateQueries({ queryKey: ["session-detail", targetSessionId] });
          break;
        case "turn_error":
          setLiveTurn((prev) =>
            prev ? { ...prev, error: `${event.data.code}: ${event.data.message}` } : prev,
          );
          break;
        case "turn_done":
          void finishTurn();
          break;
      }
    };

    try {
      await streamSessionTurn(
        targetSessionId,
        { content: trimmed, maxIterations },
        handleEvent,
        controller.signal,
      );
    } catch (err) {
      if (!turnDone && (err as Error).name !== "AbortError") {
        setLiveTurn((prev) =>
          prev ? { ...prev, error: (err as Error).message || "流式请求异常" } : prev,
        );
      }
    } finally {
      await finishTurn();
    }
  };

  const handleAbort = async () => {
    if (activeSessionId) {
      try {
        await api.abortSessionTurn(activeSessionId);
      } catch {
        // 客户端同时中断 fetch 连接
      }
    }
    abortRef.current?.abort();
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* 左侧会话列表侧边栏 */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-[#1d2232] bg-[#10131c]">
        <div className="flex items-center justify-between border-b border-[#1b2030] p-3">
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" />
            新建会话
          </button>
        </div>

        {/* 来源过滤标签 */}
        <div className="flex items-center gap-1 border-b border-[#1b2030] px-2.5 py-2 text-[11px]">
          {(["all", "web", "cron"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setSourceFilter(tab)}
              className={[
                "rounded-md px-2 py-0.5 capitalize transition-colors",
                sourceFilter === tab
                  ? "bg-[#1c2436] text-sky-300"
                  : "text-zinc-500 hover:text-zinc-300",
              ].join(" ")}
            >
              {tab === "all" ? "全部" : tab === "web" ? "交互" : "定时"}
            </button>
          ))}
        </div>

        {/* 会话列表 */}
        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {sessions.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-zinc-500">
              暂无会话，点击上方新建开始对话。
            </div>
          ) : (
            sessions.map((s) => {
              const selected = s.id === activeSessionId;
              return (
                <div
                  key={s.id}
                  onClick={() => setSearchParams({ session: s.id })}
                  className={[
                    "group flex cursor-pointer items-start justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors",
                    selected
                      ? "border-sky-500/35 bg-[#172033]"
                      : "border-transparent hover:bg-[#151a27]",
                  ].join(" ")}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-zinc-200">
                      {s.title || "未命名会话"}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                      <span className="rounded bg-[#1b2233] px-1 py-0.2 text-zinc-400">
                        {s.source}
                      </span>
                      <span>
                        {s.permissionMode === "full_access" ? "全权" : "审批"}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    title="删除会话"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteSessionMutation.mutate(s.id);
                    }}
                    className="rounded p-1 text-zinc-500 opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-rose-400 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* 中央流式对话与事件主区 */}
      <section className="flex min-w-0 flex-1 flex-col bg-[#0b0d12]">
        {/* 会话顶栏 */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#1c2232] bg-[#0e1118] px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            {activeTitleDraft ? (
              <form className="flex min-w-0 items-center gap-1.5" onSubmit={(event) => {
                event.preventDefault();
                if (activeTitleDraft.value.trim() && !renameSession.isPending) renameSession.mutate(activeTitleDraft);
              }}>
                <input autoFocus aria-label="会话标题" maxLength={128} value={activeTitleDraft.value}
                  disabled={renameSession.isPending}
                  onChange={(event) => setTitleDraft({ ...activeTitleDraft, value: event.target.value })}
                  onKeyDown={(event) => { if (event.key === "Escape" && !renameSession.isPending) setTitleDraft(null); }}
                  className="min-w-0 max-w-64 rounded border border-[#262f42] bg-[#0c1018] px-2 py-1 text-sm text-zinc-100" />
                <button type="submit" disabled={!activeTitleDraft.value.trim() || renameSession.isPending}
                  className="shrink-0 px-1 text-xs text-sky-300 disabled:opacity-40">保存标题</button>
                <button type="button" disabled={renameSession.isPending}
                  onClick={() => setTitleDraft(null)}
                  className="shrink-0 px-1 text-xs text-zinc-400">取消</button>
              </form>
            ) : (
              <>
                <h1 className="truncate text-sm font-semibold text-zinc-100">
                  {activeSession?.title || "Flux 工作台"}
                </h1>
                {activeSession && (
                  <button type="button" aria-label="编辑会话标题" title="编辑会话标题"
                    onClick={() => {
                      renameSession.reset();
                      setTitleDraft({ id: activeSession.id, value: activeSession.title });
                    }}
                    className="shrink-0 text-zinc-400 hover:text-zinc-100">
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
            {activeSession?.workspacePath && (
              <span
                title={activeSession.workspacePath}
                className="hidden max-w-[240px] items-center gap-1 truncate rounded-md border border-[#22293b] bg-[#141926] px-2 py-0.5 font-mono text-[11px] text-zinc-400 md:flex"
              >
                <FolderOpen className="h-3 w-3 shrink-0 text-amber-400" />
                <span className="truncate">{activeSession.workspacePath}</span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {activeSession?.systemPromptHash && (
              <button
                type="button"
                onClick={() => setShowPromptModal(true)}
                title="查看当前会话冻结的 System Prompt"
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#232b3e] bg-[#141926] px-2 py-1 font-mono text-[11px] text-zinc-400 hover:border-sky-500/40 hover:text-sky-300"
              >
                <Hash className="h-3 w-3 shrink-0 text-sky-400" />
                {activeSession.systemPromptHash.slice(0, 8)}
              </button>
            )}

            {activeSession && (
              <button
                type="button"
                onClick={() =>
                  togglePermissionMutation.mutate({
                    id: activeSession.id,
                    permissionMode:
                      activeSession.permissionMode === "tiered" ? "full_access" : "tiered",
                  })
                }
                className={[
                  "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                  activeSession.permissionMode === "full_access"
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                    : "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
                ].join(" ")}
              >
                {activeSession.permissionMode === "full_access" ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    完全访问
                  </>
                ) : (
                  <>
                    <Shield className="h-3.5 w-3.5" />
                    分级审批
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowInspector((v) => !v)}
              title="切换右侧检视面板"
              className="rounded-md border border-[#22293b] p-1.5 text-zinc-400 hover:bg-[#171d2c] hover:text-zinc-100"
            >
              {showInspector ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {activeTitleDraft && renameSession.isError && (
          <p role="alert" className="px-4 py-1 text-xs text-rose-300">{renameSession.error.message}</p>
        )}
        {/* 消息滚动列表 */}
        <div className="flex-1 overflow-y-auto px-4 py-5">
          <div className="mx-auto max-w-3xl space-y-5">
            {groupedMessages.raw.length === 0 && !liveTurn && (
              <div className="mt-16 flex flex-col items-center text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-500/30 bg-sky-500/10 text-sky-400">
                  <Bot className="h-6 w-6" />
                </div>
                <h2 className="mt-4 text-base font-semibold text-zinc-100">
                  Flux 通用自主工作台
                </h2>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-400">
                  支持受控工作区文件读写与命令执行、四层记忆检索与技能按需加载、零 LLM 工具剪枝与增量上下文压缩。输入任意任务即可开始。
                </p>
              </div>
            )}

            {groupedMessages.raw.map((msg) => {
              if (msg.isCheckpoint) {
                return (
                  <ContextCheckpointCard
                    key={msg.id}
                    content={msg.content}
                    title="上下文压缩检查点（历史已折叠）"
                  />
                );
              }
              if (msg.role === "tool") {
                return null;
              }

              const isUser = msg.role === "user";
              return (
                <div
                  key={msg.id}
                  className={[
                    "flex gap-3",
                    msg.isCompacted ? "opacity-55" : "",
                  ].join(" ")}
                >
                  <div
                    className={[
                      "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                      isUser
                        ? "border-zinc-700 bg-[#1a2030] text-zinc-300"
                        : "border-sky-500/30 bg-sky-500/10 text-sky-400",
                    ].join(" ")}
                  >
                    {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center gap-2 text-[11px] text-zinc-500">
                      <span className="font-medium text-zinc-300">
                        {isUser ? "你" : "Flux"}
                      </span>
                      {msg.isCompacted && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.2 text-[10px]">
                          已压缩折叠
                        </span>
                      )}
                    </div>

                    {msg.content && (
                      <div
                        className={
                          isUser
                            ? "rounded-xl border border-[#232b3e] bg-[#141926] px-3.5 py-2.5 text-sm text-zinc-100 whitespace-pre-wrap"
                            : ""
                        }
                      >
                        {isUser ? msg.content : <MarkdownRenderer content={msg.content} />}
                      </div>
                    )}

                    {/* 渲染该 assistant 消息发出的 tool_calls 及对应 tool 返回结果 */}
                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="mt-2">
                        {msg.toolCalls.map((call) => {
                          const toolRes = groupedMessages.toolResultMap.get(call.id);
                          return (
                            <ToolCallCard
                              key={call.id}
                              tool={{
                                toolCallId: call.id,
                                toolName: call.name,
                                arguments: call.arguments,
                                status: toolRes ? "succeeded" : "running",
                                output: toolRes?.content,
                                prunedArchiveId: toolRes?.prunedArchiveId,
                              }}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* 轮询到的历史挂起审批（刷新页面后仍可审批） */}
            {!liveTurn &&
              (approvalsQuery.data?.approvals ?? []).map((approval) => (
                <ApprovalCard
                  key={approval.id}
                  approval={approval}
                  onResolve={handleResolveApproval}
                />
              ))}

            {/* 正在进行中的实时流式 Turn */}
            {liveTurn && (
              <div className="space-y-4">
                <div className="flex gap-3">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-zinc-700 bg-[#1a2030] text-zinc-300">
                    <User className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 text-[11px] font-medium text-zinc-300">你</div>
                    <div className="rounded-xl border border-[#232b3e] bg-[#141926] px-3.5 py-2.5 text-sm text-zinc-100 whitespace-pre-wrap">
                      {liveTurn.userText}
                    </div>
                  </div>
                </div>

                {/* 召回记忆提示条 */}
                {liveTurn.recalledMemories.length > 0 && (
                  <div className="ml-10 rounded-lg border border-sky-500/25 bg-sky-950/20 px-3 py-2 text-xs text-sky-300">
                    <div className="flex items-center gap-1.5 font-medium">
                      <Brain className="h-3.5 w-3.5" />
                      从 Layer 3 语义记忆召回 {liveTurn.recalledMemories.length} 条事实
                    </div>
                    <ul className="mt-1 space-y-0.5 text-[11px] text-sky-200/80">
                      {liveTurn.recalledMemories.map((m) => (
                        <li key={m.id} className="truncate">
                          · {m.factText} ({Math.round(m.score * 100)}%)
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {liveTurn.prunedEvents.map((p, idx) => (
                  <div key={idx} className="ml-10">
                    <ContextPrunedBanner prunedCount={p.prunedCount} savedChars={p.savedChars} />
                  </div>
                ))}

                {liveTurn.compressedEvents.map((c) => (
                  <div key={c.checkpointMessageId} className="ml-10">
                    <ContextCheckpointCard
                      content={c.summaryPreview}
                      beforeTokens={c.beforeTokens}
                      afterTokens={c.afterTokens}
                      compactedMessageCount={c.compactedMessageCount}
                      compressionCount={c.compressionCount}
                    />
                  </div>
                ))}

                <div className="flex gap-3">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-400">
                    <Bot className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center gap-2 text-[11px]">
                      <span className="font-medium text-zinc-300">Flux</span>
                      {isStreaming && (
                        <span className="inline-flex items-center gap-1 text-sky-400">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
                          执行中
                        </span>
                      )}
                    </div>

                    {liveTurn.tools.map((tool) => (
                      <ToolCallCard key={tool.toolCallId} tool={tool} />
                    ))}

                    {liveTurn.approvals.map((approval) => (
                      <ApprovalCard
                        key={approval.id}
                        approval={approval}
                        onResolve={handleResolveApproval}
                      />
                    ))}

                    {liveTurn.assistantText && (
                      <MarkdownRenderer content={liveTurn.assistantText} />
                    )}

                    {liveTurn.error && (
                      <div className="mt-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                        {liveTurn.error}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div ref={scrollBottomRef} />
          </div>
        </div>

        {/* 底部输入舱（类似 Claude Code / Codex 交互栏） */}
        <div className="border-t border-[#1c2232] bg-[#0e1118] px-4 py-3">
          <div className="mx-auto max-w-3xl">
            <div className="rounded-xl border border-[#252d40] bg-[#131824] p-2.5 focus-within:border-sky-500/50">
              <textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="输入指令（Enter 发送，Shift+Enter 换行）..."
                className="max-h-40 w-full resize-none bg-transparent text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none"
              />

              <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#1e2536] pt-2">
                <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                  <label className="flex items-center gap-1.5">
                    <span>最大步数</span>
                    <select
                      value={maxIterations}
                      onChange={(e) => setMaxIterations(Number(e.target.value))}
                      className="rounded border border-[#262f42] bg-[#0e121b] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200 focus:outline-none"
                    >
                      {[8, 12, 16, 24, 32].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={() => void handleAbort()}
                    className="flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    停止生成
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!input.trim()}
                    onClick={() => void handleSend()}
                    className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-40"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                    发送
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 右侧状态与工作区检视面板 */}
      {showInspector && <InspectorPanel session={activeSession} />}

      {/* 新建会话弹窗 */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#262f42] bg-[#121622] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">新建工作区会话</h3>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-zinc-400">
                  受控工作区目录（留空则使用后端默认工作区）
                </label>
                <input
                  type="text"
                  value={newWorkspace}
                  onChange={(e) => setNewWorkspace(e.target.value)}
                  placeholder="例如：/Users/chenpeng/Projects/agent/flux/workspace-data/default"
                  className="w-full rounded-lg border border-[#262f42] bg-[#0c1018] px-3 py-2 font-mono text-xs text-zinc-200 focus:border-sky-500/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">权限模式</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewPermission("tiered")}
                    className={[
                      "rounded-lg border p-2.5 text-left",
                      newPermission === "tiered"
                        ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-200"
                        : "border-[#232b3e] bg-[#0e121b] text-zinc-400",
                    ].join(" ")}
                  >
                    <div className="font-medium">分级审批（推荐）</div>
                    <div className="mt-0.5 text-[11px] opacity-80">只读自动放行，写与命令需确认</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setNewPermission("full_access")}
                    className={[
                      "rounded-lg border p-2.5 text-left",
                      newPermission === "full_access"
                        ? "border-amber-500/50 bg-amber-500/10 text-amber-200"
                        : "border-[#232b3e] bg-[#0e121b] text-zinc-400",
                    ].join(" ")}
                  >
                    <div className="font-medium">完全访问</div>
                    <div className="mt-0.5 text-[11px] opacity-80">工作区内全部工具免审批执行</div>
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="rounded-lg border border-[#262f42] px-3 py-1.5 text-xs text-zinc-300 hover:bg-[#1a2030]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={createSessionMutation.isPending}
                onClick={() =>
                  createSessionMutation.mutate({
                    workspacePath: newWorkspace.trim() || undefined,
                    permissionMode: newPermission,
                    source: "web",
                  })
                }
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                创建会话
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 冻结 System Prompt 预览弹窗 */}
      {showPromptModal && sessionDetailQuery.data && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex max-h-[82vh] w-full max-w-3xl flex-col rounded-2xl border border-[#262f42] bg-[#121622] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#1f2637] px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">
                  当前会话冻结 System Prompt
                </h3>
                <div className="font-mono text-[11px] text-zinc-400">
                  SHA-256: {sessionDetailQuery.data.systemPromptHash}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPromptModal(false)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto whitespace-pre-wrap p-5 font-mono text-xs leading-relaxed text-zinc-300">
              {sessionDetailQuery.data.systemPrompt || "首轮对话启动后将生成并冻结系统提示词。"}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
