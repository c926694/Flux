import { useState } from "react";
import { ChevronDown, ChevronRight, Layers, Scissors } from "lucide-react";
import { MarkdownRenderer } from "./MarkdownRenderer";

interface ContextCheckpointCardProps {
  title?: string;
  content: string;
  beforeTokens?: number;
  afterTokens?: number;
  compactedMessageCount?: number;
  compressionCount?: number;
}

export function ContextCheckpointCard({
  title = "上下文压缩检查点",
  content,
  beforeTokens,
  afterTokens,
  compactedMessageCount,
  compressionCount,
}: ContextCheckpointCardProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      className="my-3 overflow-hidden rounded-lg border"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-default)",
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors"
        onMouseEnter={(e) => {
          e.currentTarget.style.backgroundColor = "var(--bg-subtle)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.backgroundColor = "transparent";
        }}
      >
        <div className="flex items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" style={{ color: "var(--text-muted)" }} />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" style={{ color: "var(--text-muted)" }} />
          )}
          <Layers className="h-3.5 w-3.5" style={{ color: "var(--brand)" }} />
          <span className="text-xs font-medium">{title}</span>
          {compressionCount !== undefined && (
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--brand-soft)",
                color: "var(--brand)",
              }}
            >
              #{compressionCount}
            </span>
          )}
        </div>

        <div
          className="flex items-center gap-2.5 font-mono text-[11px] tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          {compactedMessageCount !== undefined && <span>折叠 {compactedMessageCount} 条</span>}
          {beforeTokens !== undefined && afterTokens !== undefined && (
            <span>
              {beforeTokens.toLocaleString()} → {afterTokens.toLocaleString()} tok
            </span>
          )}
        </div>
      </button>

      {expanded && (
        <div
          className="border-t p-4"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-code)",
          }}
        >
          <MarkdownRenderer content={content} />
        </div>
      )}
    </div>
  );
}

export function ContextPrunedBanner({
  prunedCount,
  savedChars,
}: {
  prunedCount: number;
  savedChars: number;
}) {
  return (
    <div
      className="my-2 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs"
      style={{
        backgroundColor: "var(--bg-subtle)",
        borderColor: "var(--border-subtle)",
        color: "var(--text-secondary)",
      }}
    >
      <Scissors className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
      <span>
        零模型消耗剪枝：归档 {prunedCount} 条历史工具输出，释放{" "}
        <span className="font-mono tabular-nums">{savedChars.toLocaleString()}</span> 字符
      </span>
    </div>
  );
}
