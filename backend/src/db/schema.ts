import { sql } from "drizzle-orm";
import { blob, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export type SessionSource = "web" | "cron" | "subagent" | "eval";
export type PermissionMode = "ask" | "plan" | "normal" | "full_access";
export type MessageRole = "user" | "assistant" | "tool";
export type MemoryTarget = "memory" | "user";
export type ExternalMemoryStatus = "active" | "superseded" | "deleted";
export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type ApprovalRisk = "medium" | "high";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";
export type ScheduleType = "cron" | "interval" | "once";
export type CronRunStatus = "running" | "succeeded" | "failed" | "timed_out";
export type JsonRecord = Record<string, unknown>;
export type SnapshotMemory = { memoryBlock: string; userBlock: string };
export type ToolCall = { id: string; name: string; arguments: string };

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });
const now = sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`;

export const modelProviders = sqliteTable("model_providers", {
  // 标识
  id: text("id").primaryKey(),
  // 显示名称
  name: text("name").notNull(),
  // 请求使用的协议
  protocol: text("protocol").$type<"openai">().notNull().default("openai"),
  // 上游接口基础地址
  baseUrl: text("base_url").notNull(),
  // 上游请求密钥
  apiKey: text("api_key").notNull().default(""),
  // 是否启用
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // 创建时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 更新时间
  updatedAt: timestamp("updated_at").notNull().default(now),
});

export const modelProfiles = sqliteTable("model_profiles", {
  // 标识
  id: text("id").primaryKey(),
  // 显示名称
  name: text("name").notNull(),
  // 所属供应商标识
  providerId: text("provider_id").notNull(),
  // 上游模型标识
  modelId: text("model_id").notNull(),
  // 上下文 Token 上限
  contextWindow: integer("context_window").notNull().default(131072),
  // 单次输出 Token 上限
  maxOutputTokens: integer("max_output_tokens").notNull().default(16384),
  // 是否为默认主模型
  isDefaultPrimary: integer("is_default_primary", { mode: "boolean" }).notNull().default(false),
  // 是否为默认辅助模型
  isDefaultAuxiliary: integer("is_default_auxiliary", { mode: "boolean" }).notNull().default(false),
  // 是否为默认备用模型
  isDefaultFallback: integer("is_default_fallback", { mode: "boolean" }).notNull().default(false),
  // 是否为默认裁判模型
  isDefaultJudge: integer("is_default_judge", { mode: "boolean" }).notNull().default(false),
  // 是否启用
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // 创建时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 更新时间
  updatedAt: timestamp("updated_at").notNull().default(now),
}, (table) => [
  index("model_profiles_provider_idx").on(table.providerId),
  uniqueIndex("model_profiles_default_primary_uq").on(table.isDefaultPrimary).where(sql`${table.isDefaultPrimary} = 1`),
  uniqueIndex("model_profiles_default_auxiliary_uq").on(table.isDefaultAuxiliary).where(sql`${table.isDefaultAuxiliary} = 1`),
  uniqueIndex("model_profiles_default_fallback_uq").on(table.isDefaultFallback).where(sql`${table.isDefaultFallback} = 1`),
  uniqueIndex("model_profiles_default_judge_uq").on(table.isDefaultJudge).where(sql`${table.isDefaultJudge} = 1`),
]);

export const systemPrompts = sqliteTable("system_prompts", {
  // 提示词正文的 SHA-256 摘要，也是去重键
  hash: text("hash").primaryKey(),
  // 冻结后的完整系统提示词
  prompt: text("prompt").notNull(),
  // 提示词正文的 Unicode 字符数
  charCount: integer("char_count").notNull(),
  // 组装提示词时冻结的两个记忆块
  snapshotMemory: text("snapshot_memory", { mode: "json" }).$type<SnapshotMemory>().notNull().default({ memoryBlock: "", userBlock: "" }),
  // 提示词首次保存时间
  createdAt: timestamp("created_at").notNull().default(now),
});

export const sessions = sqliteTable("sessions", {
  // 会话唯一标识
  id: text("id").primaryKey(),
  // 所属用户标识
  userId: text("user_id").notNull(),
  // 血缘根会话标识
  lineageRootId: text("lineage_root_id").notNull(),
  // 父会话标识，新会话为空
  parentSessionId: text("parent_session_id"),
  // 会话来源
  source: text("source").$type<SessionSource>().notNull().default("web"),
  // 用户填写或辅助模型生成的标题
  title: text("title").notNull().default(""),
  // 会话绑定的工作区绝对路径
  workspacePath: text("workspace_path").notNull(),
  // 本会话的工具审批模式
  permissionMode: text("permission_mode").$type<PermissionMode>().notNull().default("normal"),
  // 会话指定的模型配置标识，空值跟随默认主模型
  modelProfileId: text("model_profile_id"),
  // 冻结系统提示词的摘要
  systemPromptHash: text("system_prompt_hash"),
  // 完整上下文压缩次数
  compressionCount: integer("compression_count").notNull().default(0),
  // 自动压缩恢复时间
  compressionCooldownUntil: timestamp("compression_cooldown_until"),
  // 累计输入 Token 数
  totalInputTokens: integer("total_input_tokens").notNull().default(0),
  // 累计输出 Token 数
  totalOutputTokens: integer("total_output_tokens").notNull().default(0),
  // 累计命中缓存的输入 Token 数
  totalCachedTokens: integer("total_cached_tokens").notNull().default(0),
  // 最近一次请求的上下文 Token 数
  estimatedContextTokens: integer("estimated_context_tokens").notNull().default(0),
  // 会话创建时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 会话最近活跃时间
  updatedAt: timestamp("updated_at").notNull().default(now),
}, (table) => [
  index("sessions_user_updated_idx").on(table.userId, table.updatedAt),
  index("sessions_lineage_root_idx").on(table.lineageRootId),
  index("sessions_parent_idx").on(table.parentSessionId),
]);

export const messages = sqliteTable("messages", {
  // 消息唯一标识
  id: text("id").primaryKey(),
  // 所属会话标识
  sessionId: text("session_id").notNull(),
  // 所属对话轮次标识
  turnId: text("turn_id").notNull(),
  // 消息在会话内的递增序号
  seq: integer("seq").notNull(),
  // 消息角色
  role: text("role").$type<MessageRole>().notNull(),
  // 完整消息正文或工具输出剪枝后的摘要
  content: text("content").notNull().default(""),
  // 生成该条结果的工具名称
  toolName: text("tool_name"),
  // 对应 assistant 消息中的工具调用标识
  toolCallId: text("tool_call_id"),
  // 模型发出的工具调用列表
  toolCallsJson: text("tool_calls_json", { mode: "json" }).$type<ToolCall[]>(),
  // 剪枝前工具输出的归档标识
  prunedArchiveId: text("pruned_archive_id"),
  // 消息是否归入压缩检查点
  isCompacted: integer("is_compacted", { mode: "boolean" }).notNull().default(false),
  // 消息是否为压缩检查点
  isCheckpoint: integer("is_checkpoint", { mode: "boolean" }).notNull().default(false),
  // 检查点在活动上下文中的插入位置。
  checkpointAfterSeq: integer("checkpoint_after_seq"),
  // 消息写入时间
  createdAt: timestamp("created_at").notNull().default(now),
}, (table) => [
  uniqueIndex("messages_session_seq_uq").on(table.sessionId, table.seq),
  index("messages_turn_idx").on(table.turnId),
]);

export const prunedToolArchives = sqliteTable("pruned_tool_archives", {
  // 工具输出归档唯一标识
  id: text("id").primaryKey(),
  // 所属会话标识
  sessionId: text("session_id").notNull(),
  // 产生该输出的消息标识
  messageId: text("message_id").notNull(),
  // 产生该输出的工具名称
  toolName: text("tool_name").notNull(),
  // 剪枝前的完整工具输出
  rawOutput: text("raw_output").notNull(),
  // 原始输出的 Unicode 字符数
  charCount: integer("char_count").notNull(),
  // 归档创建时间
  createdAt: timestamp("created_at").notNull().default(now),
}, (table) => [
  index("pruned_tool_archives_session_idx").on(table.sessionId),
]);

export const memoryEntries = sqliteTable("memory_entries", {
  // 精选记忆条目唯一标识
  id: text("id").primaryKey(),
  // 所属用户标识
  userId: text("user_id").notNull(),
  // 项目事实或用户习惯分区
  target: text("target").$type<MemoryTarget>().notNull(),
  // 经过提示词安全检查的记忆内容
  content: text("content").notNull(),
  // 条目的 Unicode 字符数
  charLength: integer("char_length").notNull(),
  // 提供该事实的会话标识
  sourceSessionId: text("source_session_id"),
  // 条目首次写入时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 条目最近更新时间
  updatedAt: timestamp("updated_at").notNull().default(now),
}, (table) => [
  index("memory_entries_user_idx").on(table.userId),
]);

export const externalMemories = sqliteTable("external_memories", {
  // 语义记忆条目唯一标识
  id: text("id").primaryKey(),
  // 所属用户标识
  userId: text("user_id").notNull(),
  // 提取事实的来源会话标识
  sessionId: text("session_id"),
  // 提取并脱敏后的事实文本
  factText: text("fact_text").notNull(),
  // 事实的 384 维语义向量
  embedding: blob("embedding", { mode: "buffer" }).notNull(),
  // 记忆是否有效、被覆盖或已删除
  status: text("status").$type<ExternalMemoryStatus>().notNull().default("active"),
  // 覆盖该事实的新条目标识
  supersededById: text("superseded_by_id"),
  // 事实首次写入时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 事实最近更新时间
  updatedAt: timestamp("updated_at").notNull().default(now),
}, (table) => [
  index("external_memories_user_status_idx").on(table.userId, table.status),
]);

export const todos = sqliteTable("todos", {
  // 待办项唯一标识
  id: text("id").primaryKey(),
  // 所属会话标识
  sessionId: text("session_id").notNull(),
  // 同一会话内稳定的任务键
  itemKey: text("item_key").notNull(),
  // 待办事项描述
  content: text("content").notNull(),
  // 待办事项当前进度
  status: text("status").$type<TodoStatus>().notNull().default("pending"),
  // 待办事项显示顺序
  sortOrder: integer("sort_order").notNull().default(0),
  // 待办事项最近更新时间
  updatedAt: timestamp("updated_at").notNull().default(now),
}, (table) => [
  uniqueIndex("todos_session_item_uq").on(table.sessionId, table.itemKey),
]);

export const toolApprovals = sqliteTable("tool_approvals", {
  // 工具审批请求唯一标识
  id: text("id").primaryKey(),
  // 所属会话标识
  sessionId: text("session_id").notNull(),
  // 所属对话轮次标识
  turnId: text("turn_id").notNull(),
  // 等待审批的工具调用标识
  toolCallId: text("tool_call_id").notNull(),
  // 等待审批的工具名称
  toolName: text("tool_name").notNull(),
  // 本次工具调用的参数
  argumentsJson: text("arguments_json", { mode: "json" }).$type<JsonRecord>().notNull(),
  // 本次审批的工具风险等级
  riskLevel: text("risk_level").$type<ApprovalRisk>().notNull(),
  // 审批当前状态
  status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
  // 用户审批时填写的说明
  decisionNote: text("decision_note"),
  // 发起审批的时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 审批完成或过期的时间
  resolvedAt: timestamp("resolved_at"),
}, (table) => [
  index("tool_approvals_session_idx").on(table.sessionId),
  index("tool_approvals_turn_idx").on(table.turnId),
]);

export const cronJobs = sqliteTable("cron_jobs", {
  // 定时任务唯一标识
  id: text("id").primaryKey(),
  // 任务所属用户标识
  userId: text("user_id").notNull(),
  // 定时任务名称
  name: text("name").notNull(),
  // Cron、间隔或单次调度类型
  scheduleType: text("schedule_type").$type<ScheduleType>().notNull(),
  // 与调度类型对应的时间表达式
  scheduleExpr: text("schedule_expr").notNull(),
  // 任务绑定的专属会话标识
  sessionId: text("session_id").notNull(),
  // 任务绑定的工作区绝对路径
  workspacePath: text("workspace_path").notNull(),
  // 定时运行是否允许工具写入工作区
  allowSideEffects: integer("allow_side_effects", { mode: "boolean" }).notNull().default(false),
  // 每次定时运行使用的提示词
  prompt: text("prompt").notNull(),
  // 运行时加载正文的技能名称
  skillName: text("skill_name"),
  // 提供上次运行输出的任务标识
  contextFromJobId: text("context_from_job_id"),
  // 任务是否参与调度
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // 允许执行的最大次数，空值表示不限
  maxRepeats: integer("max_repeats"),
  // 已经触发的执行次数
  runCount: integer("run_count").notNull().default(0),
  // 下一次计划执行时间
  nextRunAt: timestamp("next_run_at"),
  // 定时任务创建时间
  createdAt: timestamp("created_at").notNull().default(now),
  // 定时任务最近更新时间
  updatedAt: timestamp("updated_at").notNull().default(now),
}, (table) => [
  index("cron_jobs_user_idx").on(table.userId),
  index("cron_jobs_next_run_idx").on(table.nextRunAt),
]);

export const cronRuns = sqliteTable("cron_runs", {
  // 定时任务运行记录唯一标识
  id: text("id").primaryKey(),
  // 触发本次运行的任务标识
  jobId: text("job_id").notNull(),
  // 本次运行所用的绑定会话标识
  sessionId: text("session_id"),
  // 本次运行的执行状态
  status: text("status").$type<CronRunStatus>().notNull().default("running"),
  // 本次运行的输出摘要
  outputSummary: text("output_summary"),
  // 运行失败时的错误信息
  errorMessage: text("error_message"),
  // 本次运行耗时毫秒数
  durationMs: integer("duration_ms"),
  // 本次运行开始时间
  startedAt: timestamp("started_at").notNull().default(now),
  // 本次运行结束时间
  completedAt: timestamp("completed_at"),
}, (table) => [
  index("cron_runs_job_idx").on(table.jobId),
  index("cron_runs_session_idx").on(table.sessionId),
]);

export const traceEvents = sqliteTable("trace_events", {
  // 轨迹事件唯一标识
  id: text("id").primaryKey(),
  // 所属会话标识
  sessionId: text("session_id").notNull(),
  // 所属对话轮次标识
  turnId: text("turn_id").notNull(),
  // 同一轮内递增的事件序号
  seq: integer("seq").notNull(),
  // 轨迹事件类别
  kind: text("kind").notNull(),
  // 事件的请求、工具或退出证据
  payloadJson: text("payload_json", { mode: "json" }).$type<JsonRecord>().notNull(),
  // 事件实际记录时间
  createdAt: timestamp("created_at").notNull().default(now),
}, (table) => [
  uniqueIndex("trace_events_turn_seq_uq").on(table.turnId, table.seq),
  index("trace_events_session_idx").on(table.sessionId),
]);

export const evalRuns = sqliteTable("eval_runs", {
  // 离线评测批次唯一标识
  id: text("id").primaryKey(),
  // 参与评测的数据集名称
  datasetName: text("dataset_name").notNull(),
  // 评测使用的模型及运行配置快照
  configSnapshotJson: text("config_snapshot_json", { mode: "json" }).$type<JsonRecord>().notNull(),
  // 逐用例结果与失败依据
  resultsJson: text("results_json", { mode: "json" }).$type<unknown[]>().notNull(),
  // 评测批次聚合指标
  summaryJson: text("summary_json", { mode: "json" }).$type<JsonRecord>().notNull(),
  // 批次创建时间
  createdAt: timestamp("created_at").notNull().default(now),
});
