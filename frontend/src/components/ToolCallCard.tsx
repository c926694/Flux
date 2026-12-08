import { useState } from "react";
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  ShieldAlert,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import type { RiskLevel } from "../api/types";

export interface ToolCallDisplay {
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown> | string;
  riskLevel?: RiskLevel;
  status: "running" | "succeeded" | "failed" | "rejected";
  output?: string;
  durationMs?: number;
  prunedArchiveId?: string | null;
}

interface ToolCallCardProps {
  tool: ToolCallDisplay;
}

export function ToolCallCard({ tool }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(tool.status === "failed" || tool.status === "rejected");
  const [archiveText, setArchiveText] = useState<string | null>(null);
  const [loadingArchive, setLoadingArchive] = useState(false);

  const formattedArgs =
    typeof tool.arguments === "string"
      ? tryFormatJson(tool.arguments)
      : JSON.stringify(tool.arguments, null, 2);

  const handleLoadArchive = async () => {
    if (!tool.prunedArchiveId || loadingArchive) return;
    setLoadingArchive(true);
    try {
      const archive = await api.getArchive(tool.prunedArchiveId);
      setArchiveText(archive.rawOutput);
      setExpanded(true);
    } finally {
      setLoadingArchive(false);
    }
  };

  const StatusIcon =
    tool.status === "running"
      ? Loader2
      : tool.status === "succeeded"
        ? CheckCircle2
        : tool.status === "rejected"
          ? ShieldAlert
          : XCircle;

  const statusColor =
    tool.status === "running"
      ? "text-sky-400 animate-spin"
      : tool.status === "succeeded"
        ? "text-emerald-400"
        : tool.status === "rejected"
          ? "text-amber-400"
          : "text-rose-400";

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[#22293a] bg-[#121622]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-[#171d2c]"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          )}
          {tool.toolName === "terminal" ? (
            <Terminal className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          ) : (
            <Wrench className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          )}
          <span className="truncate font-mono text-xs font-medium text-zinc-200">
            {tool.toolName}
          </span>
          {tool.riskLevel && tool.riskLevel !== "safe" && (
            <span
              className={[
                "rounded px-1.5 py-0.5 font-mono text-[10px]",
                tool.riskLevel === "high"
                  ? "bg-rose-500/15 text-rose-300"
                  : "bg-amber-500/15 text-amber-300",
              ].join(" ")}
            >
              {tool.riskLevel}
            </span>
          )}
          {tool.prunedArchiveId && (
            <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
              已剪枝归档
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {tool.durationMs !== undefined && (
            <span className="flex items-center gap-1 font-mono text-[11px] text-zinc-500">
              <Clock className="h-3 w-3" />
              {tool.durationMs}ms
            </span>
          )}
          <StatusIcon className={`h-4 w-4 ${statusColor}`} />
        </div>
      </button>

      {expanded && (
        <div className="space-y-2.5 border-t border-[#1e2435] bg-[#0e121b] p-3 text-xs">
          <div>
            <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Arguments
            </div>
            <pre className="max-h-48 overflow-auto rounded-lg border border-[#1e2435] bg-[#090c12] p-2.5 font-mono text-[11px] text-zinc-300">
              {formattedArgs}
            </pre>
          </div>

          {(tool.output !== undefined || archiveText !== null) && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  {archiveText !== null ? "Raw Archived Output" : "Output"}
                </span>
                {tool.prunedArchiveId && archiveText === null && (
                  <button
                    type="button"
                    onClick={() => void handleLoadArchive()}
                    disabled={loadingArchive}
                    className="flex items-center gap-1 rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[11px] text-violet-300 hover:bg-violet-500/20 disabled:opacity-50"
                  >
                    <Archive className="h-3 w-3" />
                    {loadingArchive ? "加载中..." : "查看完整归档原文"}
                  </button>
                )}
              </div>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[#1e2435] bg-[#090c12] p-2.5 font-mono text-[11px] text-zinc-300">
                {archiveText ?? tool.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function tryFormatJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
