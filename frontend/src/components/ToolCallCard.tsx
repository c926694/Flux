import { useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldAlert,
  Terminal,
  Wrench,
  X,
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
        ? Check
        : tool.status === "rejected"
          ? ShieldAlert
          : X;

  const statusColor =
    tool.status === "running"
      ? "var(--brand)"
      : tool.status === "succeeded"
        ? "var(--success)"
        : tool.status === "rejected"
          ? "var(--warning)"
          : "var(--danger)";

  return (
    <div
      className="my-1.5 overflow-hidden rounded-lg border"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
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
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
          )}
          {tool.toolName === "terminal" ? (
            <Terminal className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
          ) : (
            <Wrench className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
          )}
          <span className="truncate font-mono text-xs font-medium">{tool.toolName}</span>

          {tool.riskLevel && tool.riskLevel !== "safe" && (
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: tool.riskLevel === "high" ? "var(--danger-soft)" : "var(--warning-soft)",
                color: tool.riskLevel === "high" ? "var(--danger)" : "var(--warning)",
              }}
            >
              {tool.riskLevel}
            </span>
          )}

          {tool.prunedArchiveId && (
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--bg-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              已归档
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {tool.durationMs !== undefined && (
            <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--text-muted)" }}>
              {tool.durationMs}ms
            </span>
          )}
          <StatusIcon
            className={`h-3.5 w-3.5 ${tool.status === "running" ? "animate-spin" : ""}`}
            style={{ color: statusColor }}
          />
        </div>
      </button>

      {expanded && (
        <div
          className="divide-y border-t text-xs"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-code)",
          }}
        >
          <div className="p-3" style={{ borderColor: "var(--border-subtle)" }}>
            <div
              className="mb-1.5 font-mono text-[10px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Arguments
            </div>
            <pre
              className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {formattedArgs}
            </pre>
          </div>

          {(tool.output !== undefined || archiveText !== null) && (
            <div className="p-3" style={{ borderColor: "var(--border-subtle)" }}>
              <div className="mb-1.5 flex items-center justify-between">
                <span
                  className="font-mono text-[10px] uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  {archiveText !== null ? "Raw Archived Output" : "Output"}
                </span>
                {tool.prunedArchiveId && archiveText === null && (
                  <button
                    type="button"
                    onClick={() => void handleLoadArchive()}
                    disabled={loadingArchive}
                    className="flux-btn-secondary flex items-center gap-1 px-2 py-0.5 text-[11px] disabled:opacity-50"
                  >
                    <Archive className="h-3 w-3" />
                    {loadingArchive ? "加载中..." : "查看完整归档"}
                  </button>
                )}
              </div>
              <pre
                className="max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed"
                style={{ color: "var(--text-primary)" }}
              >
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
