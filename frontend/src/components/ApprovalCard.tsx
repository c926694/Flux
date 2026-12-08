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
      className={[
        "my-3 rounded-xl border p-3.5 shadow-lg",
        isPending
          ? "border-amber-500/50 bg-amber-950/20"
          : approval.status === "approved"
            ? "border-emerald-500/30 bg-emerald-950/15"
            : "border-rose-500/30 bg-rose-950/15",
      ].join(" ")}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert
            className={[
              "h-4 w-4",
              isPending
                ? "text-amber-400"
                : approval.status === "approved"
                  ? "text-emerald-400"
                  : "text-rose-400",
            ].join(" ")}
          />
          <span className="text-sm font-medium text-zinc-100">
            高影响工具调用审批
          </span>
          <span className="rounded bg-[#1a2030] px-2 py-0.5 font-mono text-xs text-sky-300">
            {approval.toolName}
          </span>
          <span
            className={[
              "rounded px-1.5 py-0.5 font-mono text-[10px] uppercase",
              approval.riskLevel === "high"
                ? "bg-rose-500/20 text-rose-300"
                : "bg-amber-500/20 text-amber-300",
            ].join(" ")}
          >
            {approval.riskLevel}
          </span>
        </div>

        <span className="font-mono text-[11px] text-zinc-400">
          状态: {approval.status}
        </span>
      </div>

      <pre className="mt-2.5 max-h-48 overflow-auto rounded-lg border border-[#242c3e] bg-[#0a0d14] p-2.5 font-mono text-[11px] text-zinc-300">
        {JSON.stringify(approval.arguments, null, 2)}
      </pre>

      {isPending ? (
        <div className="mt-3 space-y-2.5">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="可选：填写批准备注或拒绝原因（回传给 Agent）"
            className="w-full rounded-lg border border-[#262f42] bg-[#0d1018] px-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-sky-500/60 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction("approved", false)}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              批准本次执行
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction("approved", true)}
              className="flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              批准并切换本会话为完全访问
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction("rejected", false)}
              className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/25 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              拒绝
            </button>
          </div>
        </div>
      ) : (
        approval.decisionNote && (
          <div className="mt-2 text-xs text-zinc-400">
            备注：{approval.decisionNote}
          </div>
        )
      )}
    </div>
  );
}
