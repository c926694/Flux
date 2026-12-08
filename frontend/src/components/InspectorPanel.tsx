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
  Zap,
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
      <aside className="flex w-76 shrink-0 flex-col border-l border-[#1d2232] bg-[#0f131c] p-4 text-xs text-zinc-500">
        请选择或新建一个会话以查看工作区与上下文指标。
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
    <aside className="flex w-80 shrink-0 flex-col divide-y divide-[#1d2232] overflow-y-auto border-l border-[#1d2232] bg-[#0f131c]">
      {/* 1. Token 与 Prefix Cache 仪表盘 */}
      <section className="p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Gauge className="h-3.5 w-3.5 text-sky-400" />
            上下文与缓存仪表盘
          </span>
          <span className="font-mono text-[11px] text-zinc-400">{contextPercent}%</span>
        </div>

        {/* 进度条 + 75% 压缩阈值标线 */}
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-[#1a2030]">
          <div
            className={[
              "h-full transition-all duration-300",
              contextPercent >= 75
                ? "bg-amber-400"
                : contextPercent >= 50
                  ? "bg-sky-400"
                  : "bg-emerald-400",
            ].join(" ")}
            style={{ width: `${contextPercent}%` }}
          />
          <div
            title="75% 自动压缩触发线"
            className="absolute top-0 h-full w-0.5 bg-amber-500/80"
            style={{ left: "75%" }}
          />
        </div>

        <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
          <span>估算 {usedContext.toLocaleString()} tok</span>
          <span>窗口 {Math.round(contextWindow / 1024)}K</span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-[#1f2637] bg-[#131826] p-2">
            <div className="flex items-center gap-1 text-[10px] text-zinc-400">
              <Zap className="h-3 w-3 text-emerald-400" />
              Cache 命中率
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-300">
              {cacheHitRate}%
            </div>
            <div className="font-mono text-[10px] text-zinc-500">
              {session.totalCachedTokens.toLocaleString()} cached
            </div>
          </div>

          <div className="rounded-lg border border-[#1f2637] bg-[#131826] p-2">
            <div className="text-[10px] text-zinc-400">累计消耗 / 压缩</div>
            <div className="mt-0.5 font-mono text-xs font-medium text-zinc-200">
              In {session.totalInputTokens.toLocaleString()}
            </div>
            <div className="font-mono text-[10px] text-zinc-500">
              Out {session.totalOutputTokens.toLocaleString()} · 压缩 {session.compressionCount} 次
            </div>
          </div>
        </div>
      </section>

      {/* 2. 会话待办清单 */}
      <section className="p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <ListTodo className="h-3.5 w-3.5 text-indigo-400" />
            会话待办 ({todos.length})
          </span>
        </div>

        {todos.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#232a3c] px-2.5 py-3 text-center text-[11px] text-zinc-500">
            暂无待办条目（Agent 调用 todo_list 后实时同步）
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
              const iconClass =
                item.status === "completed"
                  ? "text-emerald-400"
                  : item.status === "in_progress"
                    ? "text-sky-400 animate-spin"
                    : item.status === "cancelled"
                      ? "text-zinc-500"
                      : "text-zinc-400";
              return (
                <li
                  key={item.id}
                  className="flex items-start gap-2 rounded-lg border border-[#1c2232] bg-[#131824] px-2.5 py-1.5 text-xs"
                >
                  <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconClass}`} />
                  <span
                    className={
                      item.status === "completed" || item.status === "cancelled"
                        ? "text-zinc-500 line-through"
                        : "text-zinc-200"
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

      {/* 3. 工作区文件浏览器 */}
      <section className="flex min-h-0 flex-1 flex-col p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Folder className="h-3.5 w-3.5 text-amber-400" />
            工作区文件
          </span>
          {currentDir !== "." && (
            <button
              type="button"
              onClick={goParentDir}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[#1a2030] hover:text-zinc-100"
            >
              <CornerLeftUp className="h-3 w-3" />
              上级
            </button>
          )}
        </div>

        <div className="mb-2 truncate rounded bg-[#141926] px-2 py-1 font-mono text-[10px] text-zinc-400">
          {currentDir}
        </div>

        <div className="space-y-0.5">
          {entries.length === 0 ? (
            <div className="py-3 text-center text-[11px] text-zinc-500">当前目录为空</div>
          ) : (
            entries.map((entry) => (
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
                className={[
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
                  previewPath === entry.path
                    ? "bg-sky-500/15 text-sky-300"
                    : "text-zinc-300 hover:bg-[#171d2c]",
                ].join(" ")}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {entry.type === "directory" ? (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />
                  ) : (
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  )}
                  <span className="truncate font-mono text-[11px]">{entry.name}</span>
                </span>
                {entry.type === "file" && (
                  <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                    {entry.size < 1024 ? `${entry.size}B` : `${(entry.size / 1024).toFixed(1)}K`}
                  </span>
                )}
              </button>
            ))
          )}
        </div>

        {previewPath && (
          <div className="mt-3 overflow-hidden rounded-lg border border-[#242c3e] bg-[#0a0d14]">
            <div className="flex items-center justify-between border-b border-[#1c2233] px-2.5 py-1.5">
              <span className="truncate font-mono text-[11px] text-sky-300">{previewPath}</span>
              <button
                type="button"
                onClick={() => setPreviewPath(null)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <pre className="max-h-56 overflow-auto p-2.5 font-mono text-[11px] text-zinc-300">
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
