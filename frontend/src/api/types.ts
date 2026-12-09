// 与 flux/docs/api-spec.md 对应的前端类型定义

export type SessionSource = "web" | "cron" | "subagent" | "eval";
export type PermissionMode = "ask" | "plan" | "normal" | "full_access";
export type ModelProtocol = "openai";
export type RiskLevel = "safe" | "medium" | "high";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";
export type ExitReason = "completed" | "budget_exhausted" | "cancelled" | "failed";

export interface CircuitBreakerStatus {
  state: "closed" | "open" | "half_open";
  consecutiveTimeouts: number;
  inFlight: number;
  lastOpenedAt?: string | null;
}

export interface HealthResponse {
  status: string;
  database: string;
  model: string;
  auxModel: string;
  contextWindow: number;
  executionEnv: string;
  memoryCircuitBreaker: CircuitBreakerStatus;
}

export interface ModelProfileDTO {
  id: string;
  providerId: string;
  name: string;
  modelId: string;
  contextWindow: number;
  maxOutputTokens: number;
  isDefaultPrimary: boolean;
  isDefaultAuxiliary: boolean;
  isDefaultFallback: boolean;
  isDefaultJudge: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModelProviderDTO {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  models: ModelProfileDTO[];
}

export interface ModelsOverviewResponse {
  providers: ModelProviderDTO[];
  defaults: {
    primaryProfileId: string | null;
    auxiliaryProfileId: string | null;
    fallbackProfileId: string | null;
    judgeProfileId: string | null;
  };
}

export interface ModelTestResult {
  ok: boolean;
  latencyMs: number;
  resolvedModel: string | null;
  error: string | null;
}

export interface DiscoveredModelItem {
  id: string;
  ownedBy?: string;
}

export interface ProviderDiscoverResponse {
  providerId: string;
  models: DiscoveredModelItem[];
}

export interface SessionDTO {
  id: string;
  userId: string;
  lineageRootId: string;
  parentSessionId: string | null;
  source: SessionSource;
  title: string;
  workspacePath: string;
  permissionMode: PermissionMode;
  modelProfileId: string | null;
  effectiveModelProfileId: string;
  modelName: string;
  modelId: string;
  systemPromptHash: string | null;
  compressionCount: number;
  compressionCooldownUntil: string | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  contextWindow: number;
  estimatedContextTokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface SessionDetailDTO extends SessionDTO {
  systemPrompt?: string | null;
  snapshotMemory?: {
    memoryBlock: string;
    userBlock: string;
  } | null;
}

export interface ToolCallItem {
  id: string;
  name: string;
  arguments: string;
}

export interface MessageDTO {
  id: string;
  sessionId: string;
  turnId: string;
  seq: number;
  role: "user" | "assistant" | "tool";
  content: string;
  toolName: string | null;
  toolCallId: string | null;
  toolCalls: ToolCallItem[] | null;
  prunedArchiveId: string | null;
  isCompacted: boolean;
  isCheckpoint: boolean;
  createdAt: string;
}

export interface PrunedArchiveDTO {
  id: string;
  sessionId: string;
  messageId: string;
  toolName: string;
  rawOutput: string;
  charCount: number;
  createdAt: string;
}

export interface ToolApprovalDTO {
  id: string;
  sessionId: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  riskLevel: "medium" | "high";
  status: ApprovalStatus;
  decisionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size: number;
  updatedAt: string;
}

export interface WorkspaceTreeResponse {
  workspacePath: string;
  currentPath: string;
  entries: WorkspaceFileEntry[];
}

export interface WorkspaceFileContentResponse {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
}

export interface TodoItemDTO {
  id: string;
  sessionId: string;
  itemKey: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  sortOrder: number;
  updatedAt: string;
}

export interface BuiltinMemoryEntry {
  id: string;
  target: "memory" | "user";
  content: string;
  charLength: number;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BuiltinMemoryResponse {
  limits: { memory: number; user: number };
  usage: { memory: number; user: number };
  entries: BuiltinMemoryEntry[];
  frozenSnapshot?: {
    sessionId: string;
    systemPromptHash: string | null;
    memoryBlock: string;
    userBlock: string;
  } | null;
}

export interface ExternalMemoryItem {
  id: string;
  userId: string;
  sessionId: string | null;
  factText: string;
  status: "active" | "superseded" | "deleted";
  supersededById: string | null;
  score?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalMemoryResponse {
  circuitBreaker: CircuitBreakerStatus;
  items: ExternalMemoryItem[];
}

export interface SkillSummaryDTO {
  name: string;
  description: string;
  tags: string[];
  filePath: string;
  updatedAt: string;
}

export interface SkillDetailDTO extends SkillSummaryDTO {
  body: string;
  rawContent?: string;
}

export interface FilesystemDirEntry {
  name: string;
  path: string;
}

export interface FilesystemDirsResponse {
  homePath: string;
  currentPath: string;
  parentPath: string | null;
  entries: FilesystemDirEntry[];
}

export interface CronJobDTO {
  id: string;
  userId: string;
  sessionId: string;
  workspacePath: string;
  name: string;
  scheduleType: "cron" | "interval" | "once";
  scheduleExpr: string;
  prompt: string;
  allowSideEffects: boolean;
  skillName: string | null;
  contextFromJobId: string | null;
  enabled: boolean;
  maxRepeats: number | null;
  runCount: number;
  nextRunAt: string | null;
  lastRunStatus?: string | null;
  lastRunAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CronRunDTO {
  id: string;
  jobId: string;
  sessionId: string | null;
  status: "running" | "succeeded" | "failed" | "timed_out";
  outputSummary: string | null;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface PromptScanFinding {
  rule: string;
  message: string;
  snippet: string;
}

export interface PromptScanResult {
  safe: boolean;
  findings: PromptScanFinding[];
}

export interface TraceEventDTO {
  id: string;
  sessionId: string;
  turnId: string;
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface SessionTraceSummaryDTO {
  turnId: string;
  eventCount: number;
  exitReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  createdAt: string;
}

export interface EvalDatasetDTO {
  name: string;
  description: string;
  caseCount: number;
  type: "trace_invariants" | "compaction_fidelity" | "live_agent";
}

export interface EvalCaseResult {
  caseId: string;
  title: string;
  passed: boolean;
  score: number;
  turnId?: string | null;
  failedEventSeq?: number | null;
  checks: Array<{
    name: string;
    passed: boolean;
    message: string;
    seq?: number;
  }>;
  metrics?: Record<string, number | string | boolean>;
}

export interface EvalRunDTO {
  id: string;
  datasetName: string;
  configSnapshot: Record<string, unknown>;
  results: EvalCaseResult[];
  summary: {
    totalCases: number;
    passedCases: number;
    passRate: number;
    avgScore: number;
    toolAccuracy?: number;
    avgSteps?: number;
    cacheHitRate?: number;
    compactionFidelity?: number;
    totalTokens?: number;
  };
  createdAt: string;
}

// SSE 流式事件联合类型
export type TurnStreamEvent =
  | {
      type: "turn_start";
      data: {
        turnId: string;
        sessionId: string;
        userMessageId: string;
        systemPromptHash: string;
      };
    }
  | {
      type: "memory_recalled";
      data: {
        turnId: string;
        count: number;
        items: Array<{ id: string; factText: string; score: number }>;
      };
    }
  | {
      type: "context_pruned";
      data: {
        turnId: string;
        prunedCount: number;
        savedChars: number;
        archiveIds: string[];
      };
    }
  | {
      type: "context_compressed";
      data: {
        turnId: string;
        checkpointMessageId: string;
        beforeTokens: number;
        afterTokens: number;
        compactedMessageCount: number;
        compressionCount: number;
        summaryPreview: string;
      };
    }
  | {
      type: "text_delta";
      data: {
        turnId: string;
        iteration: number;
        delta: string;
      };
    }
  | {
      type: "tool_start";
      data: {
        turnId: string;
        iteration: number;
        toolCallId: string;
        toolName: string;
        arguments: Record<string, unknown>;
        riskLevel: RiskLevel;
      };
    }
  | {
      type: "approval_required";
      data: {
        turnId: string;
        approval: ToolApprovalDTO;
      };
    }
  | {
      type: "approval_resolved";
      data: {
        turnId: string;
        approval: ToolApprovalDTO;
      };
    }
  | {
      type: "tool_end";
      data: {
        turnId: string;
        iteration: number;
        toolCallId: string;
        toolName: string;
        status: "succeeded" | "failed" | "rejected";
        outputPreview: string;
        durationMs: number;
      };
    }
  | {
      type: "usage_update";
      data: {
        turnId: string;
        iteration: number;
        inputTokens: number;
        outputTokens: number;
        cachedTokens: number;
        totalInputTokens: number;
        totalOutputTokens: number;
        totalCachedTokens: number;
        estimatedContextTokens: number;
        contextWindow: number;
      };
    }
  | {
      type: "title_updated";
      data: {
        sessionId: string;
        title: string;
      };
    }
  | {
      type: "turn_done";
      data: {
        turnId: string;
        assistantMessageId: string | null;
        exitReason: ExitReason;
        iterationsUsed: number;
        graceCallUsed: boolean;
      };
    }
  | {
      type: "turn_error";
      data: {
        turnId: string;
        code: string;
        message: string;
      };
    };
