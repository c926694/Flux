import type { JsonRecord } from "../db/schema.js";

export type ExitReason = "completed" | "budget_exhausted" | "cancelled" | "failed";
export type RiskLevel = "safe" | "medium" | "high";
export type ToolOutcome = "succeeded" | "failed" | "rejected";
export type ToolApprovalDTO = {
  id: string;
  sessionId: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  arguments: JsonRecord;
  riskLevel: Exclude<RiskLevel, "safe">;
  status: "pending" | "approved" | "rejected" | "expired";
  decisionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

export interface TurnEvents {
  turn_start: { turnId: string; sessionId: string; userMessageId: string; systemPromptHash: string };
  memory_recalled: { turnId: string; count: number; items: { id: string; factText: string; score: number }[] };
  context_pruned: { turnId: string; prunedCount: number; savedChars: number; archiveIds: string[] };
  context_compressed: {
    turnId: string; checkpointMessageId: string; beforeTokens: number; afterTokens: number;
    compactedMessageCount: number; compressionCount: number; summaryPreview: string;
  };
  text_delta: { turnId: string; iteration: number; delta: string };
  tool_start: { turnId: string; iteration: number; toolCallId: string; toolName: string; arguments: JsonRecord; riskLevel: RiskLevel };
  approval_required: { turnId: string; approval: ToolApprovalDTO };
  approval_resolved: { turnId: string; approval: ToolApprovalDTO };
  tool_end: {
    turnId: string; iteration: number; toolCallId: string; toolName: string;
    status: ToolOutcome; outputPreview: string; durationMs: number;
  };
  usage_update: {
    turnId: string; iteration: number; inputTokens: number; outputTokens: number; cachedTokens: number;
    totalInputTokens: number; totalOutputTokens: number; totalCachedTokens: number;
    estimatedContextTokens: number; contextWindow: number;
  };
  title_updated: { sessionId: string; title: string };
  turn_done: { turnId: string; assistantMessageId: string | null; exitReason: ExitReason; iterationsUsed: number; graceCallUsed: boolean };
  turn_error: { turnId: string; code: string; message: string };
}

export type EmitTurnEvent = <K extends keyof TurnEvents>(name: K, payload: TurnEvents[K]) => void;
