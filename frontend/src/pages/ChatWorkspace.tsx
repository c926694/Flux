import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  ArrowUp,
  Brain,
  FolderOpen,
  Hash,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Square,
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
import { getSessionModeMeta, SessionModeMenu } from "../components/SessionModeSelector";
import { SessionModelSelector } from "../components/SessionModelSelector";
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

const STARTER_PROMPTS = [
  "检查当前工作区目录结构并列出关键文件",
  "帮我创建一个任务清单并逐步推进",
  "检索我之前保存的长期记忆与可用技能",
];

export function ChatWorkspace() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSessionId = searchParams.get("session");

  const [showInspector, setShowInspector] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1120 : true,
  );
  const [showPromptModal, setShowPromptModal] = useState(false);
  const [titleDraft, setTitleDraft] = useState<{ id: string; value: string } | null>(null);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1024) setShowInspector(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const [input, setInput] = useState("");
  const [maxIterations, setMaxIterations] = useState(16);
  const [isStreaming, setIsStreaming] = useState(false);
  const [liveTurn, setLiveTurn] = useState<LiveTurnState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollBottomRef = useRef<HTMLDivElement | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["sessions", "all"],
    queryFn: () => api.listSessions({ limit: 60, includeCron: true }),
  });

  const sessions = sessionsQuery.data?.sessions ?? [];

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

  const switchModelMutation = useMutation({
    mutationFn: ({ id, modelProfileId }: { id: string; modelProfileId: string | null }) =>
      api.updateSession(id, { modelProfileId }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-detail", updated.id] });
    },
  });

  const renameSession = useMutation({
    mutationFn: ({ id, value }: { id: string; value: string }) =>
      api.updateSession(id, { title: value.trim() }),
    onSuccess: (updated) => {
      setTitleDraft((draft) => (draft?.id === updated.id ? null : draft));
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-detail", updated.id] });
    },
  });

  const activeTitleDraft = titleDraft?.id === activeSessionId ? titleDraft : null;

  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    messagesQuery.data?.messages.length,
    liveTurn?.assistantText,
    liveTurn?.tools.length,
    liveTurn?.approvals.length,
  ]);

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
        permissionMode: "normal",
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
        // 同时中断客户端 fetch 流
      }
    }
    abortRef.current?.abort();
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* 中央流式对话画布 */}
      <section
        className="flex min-w-0 flex-1 flex-col"
        style={{ backgroundColor: "var(--bg-app)" }}
      >
        {/* 48px 原生窗口顶栏 */}
        <header
          className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {activeTitleDraft ? (
              <form
                className="flex min-w-0 items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (activeTitleDraft.value.trim() && !renameSession.isPending) {
                    renameSession.mutate(activeTitleDraft);
                  }
                }}
              >
                <input
                  autoFocus
                  aria-label="会话标题"
                  maxLength={128}
                  value={activeTitleDraft.value}
                  disabled={renameSession.isPending}
                  onChange={(event) =>
                    setTitleDraft({ ...activeTitleDraft, value: event.target.value })
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !renameSession.isPending) setTitleDraft(null);
                  }}
                  className="flux-input min-w-0 max-w-64 px-2 py-1 text-[13px]"
                />
                <button
                  type="submit"
                  disabled={!activeTitleDraft.value.trim() || renameSession.isPending}
                  className="flux-btn-primary shrink-0 px-2 py-1 text-xs disabled:opacity-40"
                >
                  保存
                </button>
                <button
                  type="button"
                  disabled={renameSession.isPending}
                  onClick={() => setTitleDraft(null)}
                  className="flux-btn-ghost shrink-0 px-2 py-1 text-xs"
                >
                  取消
                </button>
              </form>
            ) : (
              <>
                <h1 className="truncate text-[14px] font-semibold tracking-tight">
                  {activeSession?.title || "Flux 工作台"}
                </h1>
                {activeSession && (
                  <button
                    type="button"
                    aria-label="编辑会话标题"
                    title="编辑会话标题"
                    onClick={() => {
                      renameSession.reset();
                      setTitleDraft({ id: activeSession.id, value: activeSession.title });
                    }}
                    className="flux-btn-ghost shrink-0 p-1"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}

            {activeSession?.workspacePath && (
              <span
                title={activeSession.workspacePath}
                className="hidden max-w-[260px] items-center gap-1.5 truncate rounded-md px-2 py-0.5 font-mono text-[11px] lg:flex"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <FolderOpen className="h-3 w-3 shrink-0" />
                <span className="truncate">{activeSession.workspacePath}</span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {activeSession?.systemPromptHash && (
              <button
                type="button"
                onClick={() => setShowPromptModal(true)}
                title="查看当前会话冻结的 System Prompt"
                className="flux-btn-secondary flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1 font-mono text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <Hash className="h-3 w-3 shrink-0" style={{ color: "var(--text-muted)" }} />
                {activeSession.systemPromptHash.slice(0, 8)}
              </button>
            )}

            {activeSession && (
              <SessionModeMenu
                value={activeSession.permissionMode}
                disabled={togglePermissionMutation.isPending}
                align="right"
                direction="down"
                onChange={(permissionMode) =>
                  togglePermissionMutation.mutate({
                    id: activeSession.id,
                    permissionMode,
                  })
                }
              />
            )}

            <button
              type="button"
              onClick={() => setShowInspector((v) => !v)}
              aria-label="切换右侧检视面板"
              title="切换右侧检视面板"
              className="flux-btn-ghost flex h-7 w-7 shrink-0 items-center justify-center"
            >
              {showInspector ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          </div>
        </header>

        {/* 消息滚动画布 */}
        <div className="flex-1 overflow-y-auto px-5 py-7">
          <div className="mx-auto max-w-[780px] space-y-6">
            {groupedMessages.raw.length === 0 && !liveTurn && (
              <div className="mt-16 flex flex-col items-center text-center">
                <div
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-base font-semibold"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  F
                </div>
                <h2 className="mt-4 text-lg font-semibold tracking-tight">
                  Flux 自主工作台
                </h2>
                <p
                  className="mt-1.5 max-w-md text-[13px] leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  受控工作区读写、分级审批、四层记忆检索与两阶段上下文压缩。直接输入任务即可开始。
                </p>

                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {STARTER_PROMPTS.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => setInput(sample)}
                      className="flux-btn-secondary px-3 py-1.5 text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {sample}
                    </button>
                  ))}
                </div>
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

              if (isUser) {
                return (
                  <div
                    key={msg.id}
                    className={`flex justify-end ${msg.isCompacted ? "opacity-55" : ""}`}
                  >
                    <div
                      className="max-w-[82%] rounded-xl px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap"
                      style={{
                        backgroundColor: "var(--bg-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {msg.content}
                      {msg.isCompacted && (
                        <div
                          className="mt-1 text-right font-mono text-[10px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          已折叠至检查点
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={msg.id}
                  className={`space-y-2 ${msg.isCompacted ? "opacity-55" : ""}`}
                >
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                      Flux
                    </span>
                    {msg.isCompacted && (
                      <span
                        className="rounded px-1.5 py-0.2 font-mono text-[10px]"
                        style={{
                          backgroundColor: "var(--bg-subtle)",
                          color: "var(--text-muted)",
                        }}
                      >
                        已压缩折叠
                      </span>
                    )}
                  </div>

                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div>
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

                  {msg.content && <MarkdownRenderer content={msg.content} />}
                </div>
              );
            })}

            {!liveTurn &&
              (approvalsQuery.data?.approvals ?? []).map((approval) => (
                <ApprovalCard
                  key={approval.id}
                  approval={approval}
                  onResolve={handleResolveApproval}
                />
              ))}

            {/* 实时流式 Turn */}
            {liveTurn && (
              <div className="space-y-5">
                <div className="flex justify-end">
                  <div
                    className="max-w-[82%] rounded-xl px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {liveTurn.userText}
                  </div>
                </div>

                {liveTurn.recalledMemories.length > 0 && (
                  <div
                    className="rounded-lg border px-3 py-2 text-xs"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      <Brain className="h-3.5 w-3.5" style={{ color: "var(--brand)" }} />
                      语义记忆召回 {liveTurn.recalledMemories.length} 条
                    </div>
                    <ul className="mt-1 space-y-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {liveTurn.recalledMemories.map((m) => (
                        <li key={m.id} className="truncate">
                          · {m.factText} ({Math.round(m.score * 100)}%)
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {liveTurn.prunedEvents.map((p, idx) => (
                  <ContextPrunedBanner
                    key={idx}
                    prunedCount={p.prunedCount}
                    savedChars={p.savedChars}
                  />
                ))}

                {liveTurn.compressedEvents.map((c) => (
                  <ContextCheckpointCard
                    key={c.checkpointMessageId}
                    content={c.summaryPreview}
                    beforeTokens={c.beforeTokens}
                    afterTokens={c.afterTokens}
                    compactedMessageCount={c.compactedMessageCount}
                    compressionCount={c.compressionCount}
                  />
                ))}

                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                      Flux
                    </span>
                    {isStreaming && (
                      <span
                        className="inline-flex items-center gap-1.5"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span
                          className="h-1.5 w-1.5 animate-pulse rounded-full"
                          style={{ backgroundColor: "var(--brand)" }}
                        />
                        处理中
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

                  {liveTurn.assistantText && <MarkdownRenderer content={liveTurn.assistantText} />}

                  {liveTurn.error && (
                    <div
                      className="rounded-lg border px-3 py-2 text-xs"
                      style={{
                        backgroundColor: "var(--danger-soft)",
                        borderColor: "var(--danger-border)",
                        color: "var(--danger)",
                      }}
                    >
                      {liveTurn.error}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div ref={scrollBottomRef} />
          </div>
        </div>

        {/* 底部原生桌面输入舱（悬浮微阴影） */}
        <div className="shrink-0 px-5 pb-4 pt-2">
          <div className="mx-auto max-w-[780px]">
            <div
              className="rounded-xl border p-3 transition-shadow"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-default)",
                boxShadow: "var(--shadow-sm)",
              }}
            >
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
                placeholder={getSessionModeMeta(activeSession?.permissionMode).placeholder}
                className="max-h-44 w-full resize-none bg-transparent text-[14px] leading-relaxed focus:outline-none"
                style={{ color: "var(--text-primary)" }}
              />

              <div
                className="mt-2 flex items-center justify-between gap-2 border-t pt-2"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {activeSession && (
                    <SessionModeMenu
                      value={activeSession.permissionMode}
                      disabled={togglePermissionMutation.isPending}
                      align="left"
                      direction="up"
                      compact
                      onChange={(permissionMode) =>
                        togglePermissionMutation.mutate({
                          id: activeSession.id,
                          permissionMode,
                        })
                      }
                    />
                  )}
                  {activeSession && (
                    <SessionModelSelector
                      value={activeSession.modelProfileId}
                      effectiveLabel={activeSession.modelName || activeSession.modelId}
                      disabled={isStreaming || switchModelMutation.isPending}
                      align="left"
                      direction="up"
                      compact
                      onChange={(modelProfileId) =>
                        switchModelMutation.mutate({
                          id: activeSession.id,
                          modelProfileId,
                        })
                      }
                    />
                  )}
                  <label className="flex items-center gap-1.5">
                    <span>步数上限</span>
                    <select
                      aria-label="步数上限"
                      value={maxIterations}
                      onChange={(e) => setMaxIterations(Number(e.target.value))}
                      className="flux-input px-1.5 py-0.5 font-mono text-[11px]"
                    >
                      {[8, 12, 16, 24, 32].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="hidden sm:inline">Enter 发送 · Shift+Enter 换行</span>
                </div>

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={() => void handleAbort()}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                    style={{ backgroundColor: "var(--danger)" }}
                  >
                    <Square className="h-3 w-3 fill-current" />
                    停止
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="发送消息"
                    disabled={!input.trim()}
                    onClick={() => void handleSend()}
                    className="flux-btn-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-lg disabled:opacity-35"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 右侧状态与工作区检视抽屉 */}
      {showInspector && <InspectorPanel session={activeSession} />}

      {/* 冻结 System Prompt 预览弹窗 */}
      {showPromptModal && sessionDetailQuery.data && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "var(--bg-overlay)" }}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-3xl flex-col rounded-xl border"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
              boxShadow: "var(--shadow-md)",
            }}
          >
            <div
              className="flex items-center justify-between border-b px-5 py-3.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div>
                <h3 className="text-sm font-semibold">当前会话冻结 System Prompt</h3>
                <div className="font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                  SHA-256: {sessionDetailQuery.data.systemPromptHash}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setShowPromptModal(false)}
                className="flux-btn-ghost p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre
              className="flex-1 overflow-auto whitespace-pre-wrap p-5 font-mono text-xs leading-relaxed"
              style={{
                backgroundColor: "var(--bg-code)",
                color: "var(--text-secondary)",
              }}
            >
              {sessionDetailQuery.data.systemPrompt || "首轮对话启动后将生成并冻结系统提示词。"}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
