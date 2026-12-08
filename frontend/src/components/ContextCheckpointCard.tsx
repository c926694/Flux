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
    <div className="my-3 overflow-hidden rounded-xl border border-indigo-500/35 bg-indigo-950/20">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-indigo-950/30"
      >
        <div className="flex items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-4 w-4 text-indigo-400" />
          ) : (
            <ChevronRight className="h-4 w-4 text-indigo-400" />
          )}
          <Layers className="h-4 w-4 text-indigo-400" />
          <span className="text-xs font-medium text-indigo-200">{title}</span>
          {compressionCount !== undefined && (
            <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
              #{compressionCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] text-indigo-300/80">
          {compactedMessageCount !== undefined && (
            <span>折叠 {compactedMessageCount} 条消息</span>
          )}
          {beforeTokens !== undefined && afterTokens !== undefined && (
            <span>
              {beforeTokens.toLocaleString()} → {afterTokens.toLocaleString()} tokens
            </span>
          )}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-indigo-500/25 bg-[#0c0f18] p-4">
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
    <div className="my-2 flex items-center gap-2 rounded-lg border border-violet-500/25 bg-violet-950/15 px-3 py-1.5 text-xs text-violet-300">
      <Scissors className="h-3.5 w-3.5 shrink-0" />
      <span>
        零模型消耗剪枝：归档 {prunedCount} 条历史工具输出，释放{" "}
        <span className="font-mono">{savedChars.toLocaleString()}</span> 字符
      </span>
    </div>
  );
}
