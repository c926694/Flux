import { useState } from "react";
import { Check, ShieldAlert, ShieldCheck, X } from "lucide-react";
import type { ToolApprovalDTO } from "../api/types";

interface ApprovalCardProps {
  approval: ToolApprovalDTO;
  onResolve: (
    approvalId: string,
    decision: "approved" | "rejected",
    options?: { note?: string; enableFullAccess?: boolean },
  ) => Promise<void>;
}

export function ApprovalCard({ approval, onResolve }: ApprovalCardProps) {
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const isPending = approval.status === "pending";
  const accentColor = isPending
    ? "var(--warning)"
    : approval.status === "approved"
      ? "var(--success)"
      : "var(--danger)";

  const handleAction = async (
    decision: "approved" | "rejected",
    enableFullAccess = false,
  ) => {
    if (submitting || !isPending) return;
    setSubmitting(true);
    try {
      await onResolve(approval.id, decision, {
        note: note.trim() || undefined,
        enableFullAccess,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="my-3 overflow-hidden rounded-lg border p-3.5"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-default)",
        borderLeftWidth: "3px",
        borderLeftColor: accentColor,
        boxShadow: "var(--shadow-xs)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" style={{ color: accentColor }} />
          <span className="text-[13px] font-medium">需要审批确认</span>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[11px]"
            style={{
              backgroundColor: "var(--bg-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {approval.toolName}
          </span>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
            style={{
              backgroundColor: approval.riskLevel === "high" ? "var(--danger-soft)" : "var(--warning-soft)",
              color: approval.riskLevel === "high" ? "var(--danger)" : "var(--warning)",
            }}
          >
            {approval.riskLevel}
          </span>
        </div>

        <span className="font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
          {approval.status}
        </span>
      </div>

      <pre
        className="mt-2.5 max-h-48 overflow-auto rounded-md border p-2.5 font-mono text-[11px] leading-relaxed"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-secondary)",
        }}
      >
        {JSON.stringify(approval.arguments, null, 2)}
      </pre>

      {isPending ? (
        <div className="mt-3 space-y-2.5">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="可选：填写批准备注或拒绝说明（回传给 Agent）"
            className="flux-input w-full px-3 py-1.5 text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction("approved", false)}
              className="flux-btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              批准本次执行
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction("approved", true)}
              className="flux-btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              批准并开启本会话完全访问
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction("rejected", false)}
              className="flux-btn-ghost flex items-center gap-1.5 px-2.5 py-1.5 text-xs disabled:opacity-50"
              style={{ color: "var(--danger)" }}
            >
              <X className="h-3.5 w-3.5" />
              拒绝
            </button>
          </div>
        </div>
      ) : (
        approval.decisionNote && (
          <div className="mt-2 text-xs" style={{ color: "var(--text-secondary)" }}>
            备注：{approval.decisionNote}
          </div>
        )
      )}
    </div>
  );
}
