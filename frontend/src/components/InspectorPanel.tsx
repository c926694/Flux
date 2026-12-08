import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  Circle,
  CornerLeftUp,
  FileCode2,
  Folder,
  Gauge,
  ListTodo,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import type { SessionDTO } from "../api/types";

interface InspectorPanelProps {
  session: SessionDTO | null;
}

export function InspectorPanel({ session }: InspectorPanelProps) {
  const [currentDir, setCurrentDir] = useState(".");
  const [previewPath, setPreviewPath] = useState<string | null>(null);

  const todosQuery = useQuery({
    queryKey: ["todos", session?.id],
    queryFn: () => api.getTodos(session!.id),
    enabled: Boolean(session?.id),
    refetchInterval: 4000,
  });

  const filesQuery = useQuery({
    queryKey: ["workspace-files", session?.id, currentDir],
    queryFn: () => api.listWorkspaceFiles(session!.id, currentDir),
    enabled: Boolean(session?.id),
  });

  const previewQuery = useQuery({
    queryKey: ["workspace-file-content", session?.id, previewPath],
    queryFn: () => api.readWorkspaceFile(session!.id, previewPath!),
    enabled: Boolean(session?.id && previewPath),
  });

  if (!session) {
    return (
      <aside
        className="flex w-[288px] shrink-0 flex-col border-l p-5 text-xs"
        style={{
          backgroundColor: "var(--bg-sidebar)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-muted)",
        }}
      >
        选择或新建一个会话后查看上下文指标、待办与工作区文件。
      </aside>
    );
  }

  const contextWindow = Math.max(session.contextWindow || 131072, 1);
  const usedContext = session.estimatedContextTokens || 0;
  const contextPercent = Math.min(100, Math.round((usedContext / contextWindow) * 1000) / 10);
  const cacheHitRate =
    session.totalInputTokens > 0
      ? Math.round((session.totalCachedTokens / session.totalInputTokens) * 1000) / 10
      : 0;

  const goParentDir = () => {
    if (currentDir === "." || !currentDir) return;
    const parts = currentDir.split("/").filter(Boolean);
    parts.pop();
    setCurrentDir(parts.length === 0 ? "." : parts.join("/"));
  };

  const todos = todosQuery.data?.todos ?? [];
  const entries = filesQuery.data?.entries ?? [];

  return (
    <aside
      className="flex w-[288px] shrink-0 flex-col divide-y overflow-y-auto border-l"
      style={{
        backgroundColor: "var(--bg-sidebar)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* 1. 上下文与缓存指标 */}
      <section className="p-4" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="mb-3 flex items-center justify-between">
          <span
            className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            <Gauge className="h-3.5 w-3.5" />
            上下文与缓存
          </span>
          <span className="font-mono text-xs font-medium tabular-nums">
            {contextPercent}%
          </span>
        </div>

        <div
          className="relative h-1.5 w-full overflow-hidden rounded-full"
          style={{ backgroundColor: "var(--bg-active)" }}
        >
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${contextPercent}%`,
              backgroundColor:
                contextPercent >= 75 ? "var(--warning)" : "var(--text-primary)",
            }}
          />
          <div
            title="75% 自动压缩触发线"
            className="absolute top-0 h-full w-px"
            style={{ left: "75%", backgroundColor: "var(--text-muted)" }}
          />
        </div>

        <div
          className="mt-1.5 flex justify-between font-mono text-[10.5px] tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          <span>{usedContext.toLocaleString()} tok</span>
          <span>窗口 {Math.round(contextWindow / 1024)}K</span>
        </div>

        <dl
          className="mt-3.5 grid grid-cols-2 gap-x-3 gap-y-2.5 border-t pt-3 text-xs"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div>
            <dt className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              缓存命中率
            </dt>
            <dd
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums"
              style={{ color: cacheHitRate > 0 ? "var(--success)" : "var(--text-primary)" }}
            >
              {cacheHitRate}%
            </dd>
          </div>
          <div>
            <dt className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              命中 Token
            </dt>
            <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums">
              {session.totalCachedTokens.toLocaleString()}
            </dd>
          </div>
          <div>
            <dt className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              累计输入 / 输出
            </dt>
            <dd
              className="mt-0.5 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              {session.totalInputTokens.toLocaleString()} / {session.totalOutputTokens.toLocaleString()}
            </dd>
          </div>
          <div>
            <dt className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              压缩次数
            </dt>
            <dd
              className="mt-0.5 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              {session.compressionCount} 次
            </dd>
          </div>
        </dl>
      </section>

      {/* 2. 会话待办清单 */}
      <section className="p-4" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="mb-2.5 flex items-center justify-between">
          <span
            className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            <ListTodo className="h-3.5 w-3.5" />
            会话待办
          </span>
          <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--text-muted)" }}>
            {todos.length}
          </span>
        </div>

        {todos.length === 0 ? (
          <div className="py-2 text-xs" style={{ color: "var(--text-muted)" }}>
            暂无待办条目
          </div>
        ) : (
          <ul className="space-y-1.5">
            {todos.map((item) => {
              const Icon =
                item.status === "completed"
                  ? CheckCircle2
                  : item.status === "in_progress"
                    ? Loader2
                    : item.status === "cancelled"
                      ? XCircle
                      : Circle;
              const color =
                item.status === "completed"
                  ? "var(--success)"
                  : item.status === "in_progress"
                    ? "var(--brand)"
                    : "var(--text-muted)";
              return (
                <li
                  key={item.id}
                  className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs"
                >
                  <Icon
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${item.status === "in_progress" ? "animate-spin" : ""}`}
                    style={{ color }}
                  />
                  <span
                    className={
                      item.status === "completed" || item.status === "cancelled"
                        ? "line-through opacity-60"
                        : ""
                    }
                  >
                    {item.content}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 3. 工作区文件树 */}
      <section className="flex min-h-0 flex-1 flex-col p-4" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="mb-2 flex items-center justify-between">
          <span
            className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            <Folder className="h-3.5 w-3.5" />
            工作区文件
          </span>
          {currentDir !== "." && (
            <button
              type="button"
              onClick={goParentDir}
              className="flux-btn-ghost flex items-center gap-1 px-1.5 py-0.5 text-[11px]"
            >
              <CornerLeftUp className="h-3 w-3" />
              上级
            </button>
          )}
        </div>

        <div
          className="mb-2 truncate rounded-md px-2 py-1 font-mono text-[10.5px]"
          style={{
            backgroundColor: "var(--bg-subtle)",
            color: "var(--text-muted)",
          }}
        >
          {currentDir}
        </div>

        <div className="space-y-0.5">
          {entries.length === 0 ? (
            <div className="py-3 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              当前目录为空
            </div>
          ) : (
            entries.map((entry) => {
              const selected = previewPath === entry.path;
              return (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => {
                    if (entry.type === "directory") {
                      setCurrentDir(entry.path);
                      setPreviewPath(null);
                    } else {
                      setPreviewPath(entry.path);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors"
                  style={{
                    backgroundColor: selected ? "var(--bg-active)" : "transparent",
                    color: selected ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {entry.type === "directory" ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 opacity-75" />
                    ) : (
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-65" />
                    )}
                    <span className="truncate font-mono text-[11.5px]">{entry.name}</span>
                  </span>
                  {entry.type === "file" && (
                    <span
                      className="shrink-0 font-mono text-[10px] tabular-nums"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {entry.size < 1024 ? `${entry.size}B` : `${(entry.size / 1024).toFixed(1)}K`}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {previewPath && (
          <div
            className="mt-3 overflow-hidden rounded-lg border"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
            }}
          >
            <div
              className="flex items-center justify-between border-b px-2.5 py-1.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <span className="truncate font-mono text-[11px] font-medium">{previewPath}</span>
              <button
                type="button"
                aria-label="关闭文件预览"
                onClick={() => setPreviewPath(null)}
                className="flux-btn-ghost p-0.5"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <pre
              className="max-h-56 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed"
              style={{
                backgroundColor: "var(--bg-code)",
                color: "var(--text-primary)",
              }}
            >
              {previewQuery.isLoading
                ? "读取中..."
                : previewQuery.data?.content ?? "无法读取文件内容"}
            </pre>
          </div>
        )}
      </section>
    </aside>
  );
}
