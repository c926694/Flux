import type {
  BuiltinMemoryResponse,
  CronJobDTO,
  CronRunDTO,
  EvalDatasetDTO,
  EvalRunDTO,
  ExternalMemoryItem,
  ExternalMemoryResponse,
  FilesystemDirsResponse,
  HealthResponse,
  MessageDTO,
  ModelProfileDTO,
  ModelProtocol,
  ModelProviderDTO,
  ModelsOverviewResponse,
  ModelTestResult,
  PermissionMode,
  PromptScanResult,
  ProviderDiscoverResponse,
  PrunedArchiveDTO,
  SessionDetailDTO,
  SessionDTO,
  SessionTraceSummaryDTO,
  SkillDetailDTO,
  SkillSummaryDTO,
  TodoItemDTO,
  ToolApprovalDTO,
  TraceEventDTO,
  TurnStreamEvent,
  WorkspaceFileContentResponse,
  WorkspaceTreeResponse,
} from "./types";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let code = "HTTP_ERROR";
    let message = `请求失败 (${response.status})`;
    let details: unknown;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string; details?: unknown };
        message?: string;
      };
      if (payload.error?.code) code = payload.error.code;
      if (payload.error?.message) message = payload.error.message;
      else if (payload.message) message = payload.message;
      details = payload.error?.details;
    } catch {
      // 响应体非 JSON 时保留默认错误信息
    }
    throw new ApiError(response.status, code, message, details);
  }

  return (await response.json()) as T;
}

// 解析单条 SSE 文本块（以空行分隔）
export function parseSseFrame(rawFrame: string): TurnStreamEvent | null {
  const lines = rawFrame.split(/\r?\n/);
  let eventName = "";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (!eventName || dataLines.length === 0) {
    return null;
  }

  const parsed = JSON.parse(dataLines.join("\n")) as unknown;
  return {
    type: eventName,
    data: parsed,
  } as TurnStreamEvent;
}

export async function streamSessionTurn(
  sessionId: string,
  payload: { content: string; maxIterations?: number },
  onEvent: (event: TurnStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/turns`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    let message = `对话请求失败 (${response.status})`;
    let code = "HTTP_ERROR";
    try {
      const err = (await response.json()) as { error?: { code?: string; message?: string } };
      if (err.error?.code) code = err.error.code;
      if (err.error?.message) message = err.error.message;
    } catch {
      // 保留状态码错误
    }
    throw new ApiError(response.status, code, message);
  }

  if (!response.body) {
    throw new Error("服务器未返回流式响应体");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const trimmed = frame.trim();
        if (!trimmed) continue;
        const parsed = parseSseFrame(trimmed);
        if (parsed) {
          onEvent(parsed);
        }
      }
    }

    const tail = buffer.trim();
    if (tail) {
      const parsed = parseSseFrame(tail);
      if (parsed) onEvent(parsed);
    }
  } finally {
    reader.releaseLock();
  }
}

export const api = {
  getHealth: () => requestJson<HealthResponse>("/api/health"),

  listSessions: (params?: { limit?: number; source?: string; includeCron?: boolean }) => {
    const search = new URLSearchParams();
    if (params?.limit) search.set("limit", String(params.limit));
    if (params?.source) search.set("source", params.source);
    if (params?.includeCron !== undefined) search.set("includeCron", String(params.includeCron));
    const qs = search.toString();
    return requestJson<{ sessions: SessionDTO[] }>(`/api/sessions${qs ? `?${qs}` : ""}`);
  },

  createSession: (body: {
    title?: string;
    workspacePath?: string;
    permissionMode?: PermissionMode;
    modelProfileId?: string | null;
    source?: "web" | "cron" | "subagent" | "eval";
  }) =>
    requestJson<SessionDTO>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getSession: (id: string) =>
    requestJson<SessionDetailDTO>(`/api/sessions/${encodeURIComponent(id)}`),

  updateSession: (
    id: string,
    body: { title?: string; permissionMode?: PermissionMode; modelProfileId?: string | null },
  ) =>
    requestJson<SessionDTO>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteSession: (id: string) =>
    requestJson<{ deleted: boolean; id: string }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  getMessages: (sessionId: string, includeCompacted = true) =>
    requestJson<{ messages: MessageDTO[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/messages?includeCompacted=${String(includeCompacted)}`,
    ),

  getArchive: (archiveId: string) =>
    requestJson<PrunedArchiveDTO>(`/api/archives/${encodeURIComponent(archiveId)}`),

  abortSessionTurn: (sessionId: string) =>
    requestJson<{ aborted: boolean; turnId: string | null }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/abort`,
      { method: "POST" },
    ),

  getApprovals: (sessionId: string, status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return requestJson<{ approvals: ToolApprovalDTO[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/approvals${qs}`,
    );
  },

  resolveApproval: (
    approvalId: string,
    body: { decision: "approved" | "rejected"; note?: string; enableFullAccess?: boolean },
  ) =>
    requestJson<{ approval: ToolApprovalDTO; permissionMode: PermissionMode }>(
      `/api/approvals/${encodeURIComponent(approvalId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),

  listFilesystemDirs: (path?: string, showHidden = false) => {
    const search = new URLSearchParams();
    if (path) search.set("path", path);
    if (showHidden) search.set("showHidden", "true");
    const qs = search.toString();
    return requestJson<FilesystemDirsResponse>(`/api/filesystem/dirs${qs ? `?${qs}` : ""}`);
  },

  listWorkspaceFiles: (sessionId: string, path = ".") =>
    requestJson<WorkspaceTreeResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/files?mode=tree&path=${encodeURIComponent(path)}`,
    ),

  readWorkspaceFile: (sessionId: string, path: string) =>
    requestJson<WorkspaceFileContentResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/files?mode=content&path=${encodeURIComponent(path)}`,
    ),

  getTodos: (sessionId: string) =>
    requestJson<{ todos: TodoItemDTO[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/todos`,
    ),

  getBuiltinMemory: (sessionId?: string) => {
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    return requestJson<BuiltinMemoryResponse>(`/api/memory/builtin${qs}`);
  },

  mutateBuiltinMemory: (operations: Array<Record<string, unknown>>) =>
    requestJson<BuiltinMemoryResponse & { results: Array<Record<string, unknown>> }>(
      "/api/memory/builtin/mutate",
      {
        method: "POST",
        body: JSON.stringify({ operations }),
      },
    ),

  getExternalMemory: (params?: { q?: string; status?: string; limit?: number }) => {
    const search = new URLSearchParams();
    if (params?.q) search.set("q", params.q);
    if (params?.status) search.set("status", params.status);
    if (params?.limit) search.set("limit", String(params.limit));
    const qs = search.toString();
    return requestJson<ExternalMemoryResponse>(`/api/memory/external${qs ? `?${qs}` : ""}`);
  },

  createExternalMemory: (body: { factText: string; sessionId?: string }) =>
    requestJson<ExternalMemoryItem>("/api/memory/external", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  deleteExternalMemory: (id: string) =>
    requestJson<{ deleted: boolean; id: string }>(
      `/api/memory/external/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),

  listSkills: () => requestJson<{ skills: SkillSummaryDTO[] }>("/api/skills"),

  getSkill: (name: string) =>
    requestJson<SkillDetailDTO>(`/api/skills/${encodeURIComponent(name)}`),

  saveSkill: (name: string, body: { description: string; tags?: string[]; body: string }) =>
    requestJson<SkillDetailDTO>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  deleteSkill: (name: string) =>
    requestJson<{ deleted: boolean; name: string }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  listCronJobs: () => requestJson<{ jobs: CronJobDTO[] }>("/api/cron/jobs"),

  createCronJob: (body: {
    name: string;
    scheduleType: "cron" | "interval" | "once";
    scheduleExpr: string;
    prompt: string;
    workspacePath?: string;
    allowSideEffects?: boolean;
    skillName?: string | null;
    contextFromJobId?: string | null;
    enabled?: boolean;
    maxRepeats?: number | null;
  }) =>
    requestJson<CronJobDTO>("/api/cron/jobs", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateCronJob: (id: string, body: Partial<CronJobDTO>) =>
    requestJson<CronJobDTO>(`/api/cron/jobs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteCronJob: (id: string) =>
    requestJson<{ deleted: boolean; id: string }>(`/api/cron/jobs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  runCronJobNow: (id: string) =>
    requestJson<CronRunDTO>(`/api/cron/jobs/${encodeURIComponent(id)}/run`, {
      method: "POST",
    }),

  listCronRuns: (id: string) =>
    requestJson<{ runs: CronRunDTO[] }>(`/api/cron/jobs/${encodeURIComponent(id)}/runs`),

  validateCronPrompt: (body: { prompt: string; strict?: boolean; skillName?: string }) =>
    requestJson<PromptScanResult>("/api/cron/validate-prompt", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getTraceEvents: (turnId: string) =>
    requestJson<{ turnId: string; sessionId: string | null; events: TraceEventDTO[] }>(
      `/api/traces/${encodeURIComponent(turnId)}`,
    ),

  listSessionTraces: (sessionId: string) =>
    requestJson<{ turns: SessionTraceSummaryDTO[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/traces`,
    ),

  listEvalDatasets: () => requestJson<{ datasets: EvalDatasetDTO[] }>("/api/eval/datasets"),

  createEvalRun: (body: {
    datasetName: string;
    enableLlmJudge?: boolean;
    sessionId?: string;
    toolExpectations?: { requiredTools: string[]; forbiddenTools: string[] };
  }) =>
    requestJson<EvalRunDTO>("/api/eval/runs", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listEvalRuns: () => requestJson<{ runs: EvalRunDTO[] }>("/api/eval/runs"),

  getEvalRun: (id: string) =>
    requestJson<EvalRunDTO>(`/api/eval/runs/${encodeURIComponent(id)}`),

  listModelProviders: () => requestJson<ModelsOverviewResponse>("/api/models/providers"),

  createModelProvider: (body: {
    name: string;
    protocol?: ModelProtocol;
    baseUrl: string;
    apiKey?: string;
    enabled?: boolean;
  }) =>
    requestJson<ModelProviderDTO>("/api/models/providers", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateModelProvider: (
    id: string,
    body: {
      name?: string;
      protocol?: ModelProtocol;
      baseUrl?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      enabled?: boolean;
    },
  ) =>
    requestJson<ModelProviderDTO>(`/api/models/providers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteModelProvider: (id: string) =>
    requestJson<{ deleted: boolean; id: string }>(`/api/models/providers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  discoverProviderModels: (id: string) =>
    requestJson<ProviderDiscoverResponse>(`/api/models/providers/${encodeURIComponent(id)}/discover`, {
      method: "POST",
    }),

  createModelProfile: (body: {
    providerId: string;
    name: string;
    modelId: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    enabled?: boolean;
    isDefaultPrimary?: boolean;
    isDefaultAuxiliary?: boolean;
    isDefaultFallback?: boolean;
    isDefaultJudge?: boolean;
  }) =>
    requestJson<ModelProfileDTO>("/api/models/profiles", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateModelProfile: (
    id: string,
    body: {
      name?: string;
      modelId?: string;
      contextWindow?: number;
      maxOutputTokens?: number;
      enabled?: boolean;
      isDefaultPrimary?: boolean;
      isDefaultAuxiliary?: boolean;
      isDefaultFallback?: boolean;
      isDefaultJudge?: boolean;
    },
  ) =>
    requestJson<ModelProfileDTO>(`/api/models/profiles/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteModelProfile: (id: string) =>
    requestJson<{ deleted: boolean; id: string }>(`/api/models/profiles/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  testModelProfile: (id: string) =>
    requestJson<ModelTestResult>(`/api/models/profiles/${encodeURIComponent(id)}/test`, {
      method: "POST",
    }),

  testDraftModel: (body: {
    protocol?: ModelProtocol;
    baseUrl: string;
    apiKey?: string;
    providerId?: string;
    modelId: string;
  }) =>
    requestJson<ModelTestResult>("/api/models/test", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
