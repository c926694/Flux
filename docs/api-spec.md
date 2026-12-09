# Flux 前后端 HTTP 与 SSE 接口规范

本文档定义 Flux 后端（Fastify，默认端口 `3010`）与前端（React + Vite）之间的全部接口路径、请求参数、响应数据结构、错误格式以及 SSE 事件格式。

## 1. 通用约定

- 基础前缀：`/api`
- 请求与响应编码：`application/json; charset=utf-8`（SSE 接口响应头为 `text/event-stream; charset=utf-8`）
- 时间格式：ISO 8601 UTC 字符串（例如 `2026-12-08T12:00:00.000Z`）
- 统一错误响应结构：

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "错误详情说明",
    "details": {}
  }
}
```

常用错误码：`VALIDATION_ERROR`（400）、`NOT_FOUND`（404）、`CONFLICT`（409）、`PROMPT_SECURITY_BLOCKED`（422）、`APPROVAL_EXPIRED`（408）、`INTERNAL_ERROR`（500）。

---

## 2. 健康检查与系统状态

### `GET /api/health`
返回服务状态、数据库连接状态、当前主模型配置与执行环境模式。

```json
{
  "status": "ok",
  "database": "connected",
  "model": "deepseek-flash",
  "auxModel": "deepseek-flash",
  "contextWindow": 131072,
  "executionEnv": "local",
  "memoryCircuitBreaker": {
    "state": "closed",
    "consecutiveTimeouts": 0,
    "inFlight": 0
  }
}
```

---

## 3. 会话与消息管理

### `POST /api/sessions`
创建新会话。
- 请求体：
```json
{
  "title": "可选标题",
  "workspacePath": "可选本机任意可读目录路径（支持 ~ 展开），默认使用 DEFAULT_WORKSPACE_PATH",
  "permissionMode": "normal",
  "modelProfileId": "可选模型配置标识，省略或为 null 时跟随当前默认主模型",
  "source": "web"
}
```
- 响应（201）：返回 `SessionDTO`。

### `GET /api/sessions`
列出当前用户的会话（按 `updatedAt` 倒序）。
- Query 参数：`limit`（默认 50）、`source`（可选：`web` | `cron` | `subagent` | `eval`）、`includeCron`（默认 `true`）。
- 响应（200）：`{ "sessions": SessionDTO[] }`

### `GET /api/sessions/:id`
返回单个 `SessionDTO`（含当前冻结的 `systemPromptHash` 与完整 `systemPrompt` 预览及 `snapshotMemory`）。

### `PATCH /api/sessions/:id`
更新会话标题、权限模式或会话绑定的模型配置。
- 请求体：`{ "title"?: string, "permissionMode"?: "ask" | "plan" | "normal" | "full_access", "modelProfileId"?: string | null }`
  - `ask`（询问模式）：仅允许只读与查询工具，不修改文件或执行改动操作。
  - `plan`（计划模式）：允许只读工具与计划待办输出，仅制定方案不修改文件。
  - `normal`（正常模式，默认）：只读工具自动执行，副作用工具挂起审批询问用户。
  - `full_access`（完全访问模式）：工作区内全部工具免审批直接执行。
  - `modelProfileId`：传入已启用模型的 `id` 绑定该模型，传入 `null` 恢复跟随默认主模型；切换模型保持会话冻结的 `systemPromptHash` 不变。
- 响应（200）：返回更新后的 `SessionDTO`。

### `DELETE /api/sessions/:id`
删除会话并清理其关联的沙箱容器或运行环境状态。
- 响应（200）：`{ "deleted": true, "id": "..." }`

### `SessionDTO` 结构
```ts
interface SessionDTO {
  id: string;
  userId: string;
  lineageRootId: string;
  parentSessionId: string | null;
  source: "web" | "cron" | "subagent" | "eval";
  title: string;
  workspacePath: string;
  permissionMode: "ask" | "plan" | "normal" | "full_access";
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
```

### `GET /api/sessions/:id/messages`
获取会话全部消息与剪枝/检查点信息。
- Query 参数：`includeCompacted`（默认 `true`）
- 响应（200）：`{ "messages": MessageDTO[] }`

```ts
interface MessageDTO {
  id: string;
  sessionId: string;
  turnId: string;
  seq: number;
  role: "user" | "assistant" | "tool";
  content: string;
  toolName: string | null;
  toolCallId: string | null;
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: string;
  }> | null;
  prunedArchiveId: string | null;
  isCompacted: boolean;
  isCheckpoint: boolean;
  createdAt: string;
}
```

### `GET /api/archives/:archiveId`
按需查看剪枝前的完整工具输出原文。
- 响应（200）：
```json
{
  "id": "arch_...",
  "sessionId": "sess_...",
  "messageId": "msg_...",
  "toolName": "terminal",
  "rawOutput": "...",
  "charCount": 18240,
  "createdAt": "2026-12-08T12:00:00.000Z"
}
```

---

## 4. 流式对话执行（SSE）与中断

### `POST /api/sessions/:id/turns`
发起单轮对话，响应以 `text/event-stream` 推送事件帧。
- 请求体：
```json
{
  "content": "用户输入正文",
  "maxIterations": 16
}
```
- SSE 帧格式：每条事件由 `event: <type>\ndata: <json>\n\n` 组成。
- 标准事件集合：
  1. `turn_start`：`{ "turnId": string, "sessionId": string, "userMessageId": string, "systemPromptHash": string }`
  2. `memory_recalled`：`{ "turnId": string, "count": number, "items": Array<{ "id": string, "factText": string, "score": number }> }`
  3. `context_pruned`：`{ "turnId": string, "prunedCount": number, "savedChars": number, "archiveIds": string[] }`
  4. `context_compressed`：`{ "turnId": string, "checkpointMessageId": string, "beforeTokens": number, "afterTokens": number, "compactedMessageCount": number, "compressionCount": number, "summaryPreview": string }`
  5. `text_delta`：`{ "turnId": string, "iteration": number, "delta": string }`
  6. `tool_start`：`{ "turnId": string, "iteration": number, "toolCallId": string, "toolName": string, "arguments": Record<string, unknown>, "riskLevel": "safe" | "medium" | "high" }`
  7. `approval_required`：`{ "turnId": string, "approval": ToolApprovalDTO }`
  8. `approval_resolved`：`{ "turnId": string, "approval": ToolApprovalDTO }`
  9. `tool_end`：`{ "turnId": string, "iteration": number, "toolCallId": string, "toolName": string, "status": "succeeded" | "failed" | "rejected", "outputPreview": string, "durationMs": number }`
  10. `usage_update`：`{ "turnId": string, "iteration": number, "inputTokens": number, "outputTokens": number, "cachedTokens": number, "totalInputTokens": number, "totalOutputTokens": number, "totalCachedTokens": number, "estimatedContextTokens": number, "contextWindow": number }`
  11. `title_updated`：`{ "sessionId": string, "title": string }`
  12. `turn_done`：`{ "turnId": string, "assistantMessageId": string | null, "exitReason": "completed" | "budget_exhausted" | "cancelled" | "failed", "iterationsUsed": number, "graceCallUsed": boolean }`
  13. `turn_error`：`{ "turnId": string, "code": string, "message": string }`

模型拒绝过长的请求时，服务尝试紧急压缩。压缩后的请求 Token 估算值减少时重试一次，重试沿用原迭代编号。无法缩短请求或重试后仍然超限时，`turn_error.code` 为 `CONTEXT_LIMIT_EXCEEDED`。

`turn_done` 发出后即可发起下一轮。生成会话标题时，同一 SSE 连接可在 `turn_done` 之后收到 `title_updated`。若客户端已离开，生成的标题仍可通过会话接口读取。

### `POST /api/sessions/:id/abort`
立即触发当前活跃 Turn 的 `AbortController.abort()` 中断模型流式输出与在途工具执行。
- 响应（200）：`{ "aborted": boolean, "turnId": string | null }`

---

## 5. 分级人工审批

### `GET /api/sessions/:id/approvals`
获取会话审批列表（默认按创建时间倒序）。
- Query 参数：`status`（可选：`pending` | `approved` | `rejected` | `expired`）
- 响应（200）：`{ "approvals": ToolApprovalDTO[] }`

### `POST /api/approvals/:id/resolve`
决议挂起的工具审批单。
- 请求体：
```json
{
  "decision": "approved",
  "note": "可选审批说明",
  "enableFullAccess": false
}
```
当 `enableFullAccess: true` 且 `decision === "approved"` 时，同时把对应会话更新为 `permissionMode: "full_access"`。
- 响应（200）：`{ "approval": ToolApprovalDTO, "permissionMode": "ask" | "plan" | "normal" | "full_access" }`
- 审批等待超时或所属对话连接断开后，决议接口返回 HTTP 408 和 `APPROVAL_EXPIRED`。已决议的审批返回 HTTP 409 和 `CONFLICT`。

```ts
interface ToolApprovalDTO {
  id: string;
  sessionId: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  riskLevel: "medium" | "high";
  status: "pending" | "approved" | "rejected" | "expired";
  decisionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}
```

---

## 6. 本地目录选择、工作区文件与会话待办

### `GET /api/filesystem/dirs`
供前端新建会话与定时任务时逐层浏览本机文件夹。
- Query 参数：
  - `path`：可选目录路径（支持 `~` 开头，留空时默认用户主目录 `os.homedir()`）
  - `showHidden`：`true` | `false`（默认 `false`，过滤点开头的隐藏目录）
- 响应（200）：
```json
{
  "homePath": "/Users/chenpeng",
  "currentPath": "/Users/chenpeng/Projects",
  "parentPath": "/Users/chenpeng",
  "entries": [
    { "name": "agent", "path": "/Users/chenpeng/Projects/agent" }
  ]
}
```

### `GET /api/sessions/:id/files`
浏览会话工作区文件目录或读取指定文件内容。
- Query 参数：
  - `path`：可选相对路径（默认 `.`）
  - `mode`：`tree`（默认，返回目录条目）或 `content`（返回文件文本预览，限制最大 200KB）
- 响应（`mode=tree`）：
```json
{
  "workspacePath": "/path/to/workspace",
  "currentPath": ".",
  "entries": [
    { "name": "src", "path": "src", "type": "directory", "size": 0, "updatedAt": "..." },
    { "name": "README.md", "path": "README.md", "type": "file", "size": 1024, "updatedAt": "..." }
  ]
}
```
- 响应（`mode=content`）：
```json
{
  "path": "README.md",
  "content": "...",
  "size": 1024,
  "truncated": false
}
```

### `GET /api/sessions/:id/todos`
获取会话级 `todo_list` 任务列表。
- 响应（200）：
```json
{
  "todos": [
    {
      "id": "todo_...",
      "sessionId": "sess_...",
      "itemKey": "step-1",
      "content": "读取配置文件",
      "status": "completed",
      "sortOrder": 0,
      "updatedAt": "..."
    }
  ]
}
```

---

## 7. 四层记忆与技能管理

### `GET /api/memory/builtin`
查询 Layer 1 内置精选长期记忆（`memory` 与 `user` 分区），可选传入 `sessionId` 同时返回该会话冻结 `System Prompt` 中的记忆快照用于对比。
- Query 参数：`sessionId`（可选）
- 响应（200）：
```json
{
  "limits": { "memory": 2200, "user": 1375 },
  "usage": { "memory": 420, "user": 180 },
  "entries": [
    {
      "id": "mem_...",
      "target": "memory",
      "content": "项目默认后端端口为 3010",
      "charLength": 14,
      "sourceSessionId": "sess_...",
      "createdAt": "...",
      "updatedAt": "..."
    }
  ],
  "frozenSnapshot": {
    "sessionId": "sess_...",
    "systemPromptHash": "...",
    "memoryBlock": "...",
    "userBlock": "..."
  }
}
```

### `POST /api/memory/builtin/mutate`
批量新增、修补或删除 Layer 1 长期记忆（执行与 `memory` 工具一致的注入扫描与 Unicode 字符容量校验）。
- 请求体：
```json
{
  "operations": [
    { "action": "add", "target": "memory", "content": "..." },
    { "action": "patch", "target": "memory", "oldText": "...", "newText": "..." },
    { "action": "remove", "target": "user", "oldText": "..." }
  ]
}
```
- 响应（200）：返回更新后的 `GET /api/memory/builtin` 结构与操作结果明细 `results`。

### `GET /api/memory/external`
查询或即时语义检索 Layer 3 语义记忆（SQLite 存 384 维二进制向量，进程内计算余弦相似度排序）。
- Query 参数：
  - `q`：可选自然语言检索词（存在时执行余弦相似度 Top-K 检索并返回 `score`）
  - `status`：可选（`active` | `superseded` | `deleted` | `all`，默认 `all`）
  - `limit`：默认 30
- 响应（200）：
```json
{
  "circuitBreaker": {
    "state": "closed",
    "consecutiveTimeouts": 0,
    "inFlight": 0,
    "lastOpenedAt": null
  },
  "items": [
    {
      "id": "ext_...",
      "userId": "default-user",
      "sessionId": "sess_...",
      "factText": "...",
      "status": "active",
      "supersededById": null,
      "score": 0.87,
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

### `POST /api/memory/external`
手动新增一条 Layer 3 语义事实并立即生成向量写入 `external_memories`。
- 请求体：`{ "factText": string, "sessionId"?: string }`
- 响应（201）：返回创建的条目。

### `DELETE /api/memory/external/:id`
软删除指定 Layer 3 语义记忆条目（置为 `deleted`）。
- 响应（200）：`{ "deleted": true, "id": "..." }`

### `GET /api/skills`
列出本地技能目录中的全部技能索引。
- 响应（200）：`{ "skills": Array<{ "name": string, "description": string, "tags": string[], "filePath": string, "updatedAt": string }> }`

### `GET /api/skills/:name`
读取指定技能的完整 `SKILL.md` 正文与元信息。

### `PUT /api/skills/:name`
创建或更新指定技能文件。
- 请求体：`{ "description": string, "tags"?: string[], "body": string }`
- 响应（200）：返回更新后的技能详情。

### `DELETE /api/skills/:name`
删除指定技能目录。
- 响应（200）：`{ "deleted": true, "name": "..." }`

---

## 8. 定时任务调度（绑定专属对话会话）

### `GET /api/cron/jobs`
列出全部定时任务（含绑定会话 ID、工作区目录、权限标志及最近一次运行摘要）。
- 响应（200）：`{ "jobs": CronJobDTO[] }`

### `POST /api/cron/jobs`
创建对话式定时任务，并自动创建并绑定一条 `source: "cron"` 的专属对话会话（继承所选本地目录）。入口执行双级提示词安全扫描与时间表达式校验，cron 表达式按 UTC 计算。
- 请求体：
```json
{
  "name": "每日代码检查",
  "scheduleType": "cron",
  "scheduleExpr": "0 9 * * *",
  "prompt": "检查当前项目并汇报未完成待办",
  "workspacePath": "/Users/chenpeng/Projects/demo",
  "allowSideEffects": false,
  "skillName": null,
  "contextFromJobId": null,
  "enabled": true,
  "maxRepeats": null
}
```
- 响应（201）：返回 `CronJobDTO`（含 `sessionId`、`workspacePath`、`allowSideEffects`）。

定时任务到期触发时直接向其绑定的 `sessionId` 推进一轮真实对话；用户可在左侧栏点击该定时会话继续追聊。`allowSideEffects` 默认 `false`（无人值守时仅放行只读、记忆、历史与联网查询类工具）；设为 `true` 时允许在绑定目录内执行写入与终端工具，但始终禁用 `cronjob_manage`。`skillName` 为可选技能名称，原始提示词走严格扫描，拼装技能与前序任务输出后再扫描指令覆盖与凭据披露。

### `PATCH /api/cron/jobs/:id`
修改任务配置或切换 `enabled` 启停状态。

### `DELETE /api/cron/jobs/:id`
删除定时任务。

### `POST /api/cron/jobs/:id/run`
立即异步触发一次定时任务执行并返回本次 `CronRunDTO`。

### `GET /api/cron/jobs/:id/runs`
查询指定任务的历史运行记录。
- 响应（200）：`{ "runs": CronRunDTO[] }`

### `POST /api/cron/validate-prompt`
供前端表单实时预览提示词双级安全扫描结果。
- 请求体：`{ "prompt": string, "strict"?: boolean, "skillName"?: string }`
- 响应（200）：`{ "safe": boolean, "findings": Array<{ "rule": string, "message": string, "snippet": string }> }`

---

## 9. 轨迹证据与离线评测

### `GET /api/traces/:turnId`
获取单轮对话完整 Trace 事件流（按 `seq` 升序）。
- 可选 `format=jsonl`，以 `application/x-ndjson` 导出事件，每行一条。
- 响应（200）：`{ "turnId": string, "sessionId": string | null, "events": TraceEventDTO[] }`

新录制的 `model_request` 事件使用 `payload.messages` 保存脱敏后的请求消息。重试与备用模型沿用同一请求时，`payload.requestSeq` 指向本轮首个保存该消息快照的事件。

### `GET /api/sessions/:id/traces`
按轮次列出某会话下全部 Trace 摘要，方便评测与调试页面直接跳转。
- 可选 `format=jsonl`，导出该会话的完整 Trace 事件。
- 响应（200）：`{ "turns": Array<{ "turnId": string, "eventCount": number, "exitReason": string | null, "inputTokens": number, "outputTokens": number, "cachedTokens": number, "createdAt": string }> }`

### `GET /api/eval/datasets`
返回系统内置的可运行离线评测数据集清单（含名称、说明、用例数、类型 `trace_invariants` / `compaction_fidelity` / `live_agent`）。

### `POST /api/eval/runs`
触发一次离线评测或上下文压缩保真度基准测试。
- 请求体：
```json
{
  "datasetName": "builtin-invariants",
  "enableLlmJudge": false,
  "sessionId": "可选：对指定真实会话的 Trace 跑不变量检查",
  "toolExpectations": {
    "requiredTools": ["read_file"],
    "forbiddenTools": ["write_file"]
  }
}
```
- 响应（201）：返回完整 `EvalRunDTO`。

`toolExpectations` 为可选字段，仅用于 `builtin-invariants`。要求应用于本批次的每个轮次，按模型发出的工具调用评分。缺少必用工具时定位到轮次结束事件，出现禁用工具时定位到对应工具事件。批次保存所用的工具要求。

### `GET /api/eval/runs`
列出历史评测批次（按 `createdAt` 倒序）。
- 响应（200）：`{ "runs": EvalRunDTO[] }`

### `GET /api/eval/runs/:id`
读取单个评测批次的详细逐用例结果与统计指标。

压缩保真度用例的 `metrics.triggered` 表示达到触发线，`metrics.applied` 表示实际采用检查点。Token 统计包含头尾保留消息和带边界标记的检查点。`metrics.tokenReductionRatio` 为 `(beforeTokens - afterTokens) / beforeTokens`，保留原文时为 `0`。采用检查点时，`headMessages`、`tailMessages` 与 `compactedMessages` 分别记录头部、尾部及摘要覆盖的消息数。

启用模型裁判时，`configSnapshot` 保存请求的 `judgeModel` 与 `judgePrompt`，逐用例的 `metrics.judgeModel` 保存裁判服务响应中的模型版本。

---

## 10. 多模型供应商与模型配置管理

### `ModelProviderDTO` 与 `ModelProfileDTO`
```ts
type ModelProtocol = "openai";

interface ModelProfileDTO {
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

interface ModelProviderDTO {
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
```

### `GET /api/models/providers`
列出所有已配置的模型供应商及其下属模型（密钥仅返回脱敏掩码 `apiKeyMasked` 与 `hasApiKey`），以及各默认角色当前绑定的配置标识。
- 响应（200）：
```json
{
  "providers": [],
  "defaults": {
    "primaryProfileId": "mdl_primary",
    "auxiliaryProfileId": "mdl_primary",
    "fallbackProfileId": null,
    "judgeProfileId": "mdl_primary"
  }
}
```

### `POST /api/models/providers`
新建模型供应商。
- 请求体：`{ "name": string, "protocol"?: "openai", "baseUrl": string, "apiKey"?: string, "enabled"?: boolean }`
- 响应（201）：返回 `ModelProviderDTO`。

### `PATCH /api/models/providers/:id`
更新供应商信息。省略 `apiKey` 或传入空字符串时保留原密钥；传入 `clearApiKey: true` 可显式清空密钥。停用当前唯一默认主模型所属供应商返回 `409 CONFLICT`。
- 请求体：`{ "name"?: string, "protocol"?: "openai", "baseUrl"?: string, "apiKey"?: string, "clearApiKey"?: boolean, "enabled"?: boolean }`
- 响应（200）：返回更新后的 `ModelProviderDTO`。

### `DELETE /api/models/providers/:id`
删除供应商及其下属模型（若包含当前唯一默认主模型返回 `409 CONFLICT`；删除后引用其下属模型的历史会话 `modelProfileId` 自动置为 `null`）。
- 响应（200）：`{ "deleted": true, "id": string }`

### `POST /api/models/providers/:id/discover`
调用上游 OpenAI 兼容 `GET {baseUrl}/models` 接口拉取可用模型列表。
- 响应（200）：`{ "providerId": string, "models": Array<{ "id": string, "ownedBy"?: string }> }`

### `POST /api/models/profiles`
在指定供应商下新增模型配置。
- 请求体：`{ "providerId": string, "name": string, "modelId": string, "contextWindow"?: number, "maxOutputTokens"?: number, "enabled"?: boolean, "isDefaultPrimary"?: boolean, "isDefaultAuxiliary"?: boolean, "isDefaultFallback"?: boolean, "isDefaultJudge"?: boolean }`
- 响应（201）：返回 `ModelProfileDTO`。

### `PATCH /api/models/profiles/:id`
修改模型参数、启停状态或默认角色（设为默认角色时原子取消其他模型的同角色标记；禁止停用当前唯一默认主模型）。
- 请求体：`{ "name"?: string, "modelId"?: string, "contextWindow"?: number, "maxOutputTokens"?: number, "enabled"?: boolean, "isDefaultPrimary"?: boolean, "isDefaultAuxiliary"?: boolean, "isDefaultFallback"?: boolean, "isDefaultJudge"?: boolean }`
- 响应（200）：返回更新后的 `ModelProfileDTO`。

### `DELETE /api/models/profiles/:id`
删除模型配置（若为当前唯一默认主模型返回 `409 CONFLICT`；删除后引用该模型的历史会话 `modelProfileId` 置为 `null`）。
- 响应（200）：`{ "deleted": true, "id": string }`

### `POST /api/models/profiles/:id/test`
向已保存模型发起最小化连通性校验请求。
- 响应（200）：`{ "ok": boolean, "latencyMs": number, "resolvedModel": string | null, "error": string | null }`

### `POST /api/models/test`
在保存前测试草稿连接参数（若提供 `providerId` 且未填 `apiKey`，自动复用该供应商已保存密钥）。
- 请求体：`{ "protocol"?: "openai", "baseUrl": string, "apiKey"?: string, "providerId"?: string, "modelId": string }`
- 响应（200）：`{ "ok": boolean, "latencyMs": number, "resolvedModel": string | null, "error": string | null }`
