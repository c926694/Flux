import { sql } from "drizzle-orm";
import { boolean, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, varchar, vector } from "drizzle-orm/pg-core";

export type SessionSource = "web" | "cron" | "subagent" | "eval";
export type PermissionMode = "tiered" | "full_access";
export type MessageRole = "user" | "assistant" | "tool";
export type MemoryTarget = "memory" | "user";
export type ExternalMemoryStatus = "active" | "superseded" | "deleted";
export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type ApprovalRisk = "medium" | "high";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";
export type ScheduleType = "cron" | "interval" | "once";
export type CronMode = "agent" | "script";
export type CronRunStatus = "running" | "succeeded" | "failed" | "timed_out";
export type JsonRecord = Record<string, unknown>;
export type SnapshotMemory = { memoryBlock: string; userBlock: string };
export type ToolCall = { id: string; name: string; arguments: string };

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

export const systemPrompts = pgTable("system_prompts", {
  // 提示词正文的 SHA-256 摘要，也是去重键
  hash: varchar("hash", { length: 64 }).primaryKey(),
  // 冻结后的完整系统提示词
  prompt: text("prompt").notNull(),
  // 提示词正文的 Unicode 字符数
  charCount: integer("char_count").notNull(),
  // 组装提示词时冻结的两个记忆块
  snapshotMemory: jsonb("snapshot_memory").$type<SnapshotMemory>().notNull().default({ memoryBlock: "", userBlock: "" }),
  // 提示词首次保存时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  // 会话唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属用户标识
  userId: varchar("user_id", { length: 64 }).notNull(),
  // 血缘根会话标识
  lineageRootId: varchar("lineage_root_id", { length: 64 }).notNull(),
  // 父会话标识，新会话为空
  parentSessionId: varchar("parent_session_id", { length: 64 }),
  // 会话来源
  source: varchar("source", { length: 24 }).$type<SessionSource>().notNull().default("web"),
  // 用户填写或辅助模型生成的标题
  title: varchar("title", { length: 128 }).notNull().default(""),
  // 会话绑定的工作区绝对路径
  workspacePath: varchar("workspace_path", { length: 512 }).notNull(),
  // 本会话的工具审批模式
  permissionMode: varchar("permission_mode", { length: 24 }).$type<PermissionMode>().notNull().default("tiered"),
  // 冻结系统提示词的摘要
  systemPromptHash: varchar("system_prompt_hash", { length: 64 }),
  // 完整上下文压缩次数
  compressionCount: integer("compression_count").notNull().default(0),
  // 自动压缩恢复时间
  compressionCooldownUntil: timestamp("compression_cooldown_until", { withTimezone: true }),
  // 累计输入 Token 数
  totalInputTokens: integer("total_input_tokens").notNull().default(0),
  // 累计输出 Token 数
  totalOutputTokens: integer("total_output_tokens").notNull().default(0),
  // 累计命中缓存的输入 Token 数
  totalCachedTokens: integer("total_cached_tokens").notNull().default(0),
  // 最近一次请求的上下文 Token 数
  estimatedContextTokens: integer("estimated_context_tokens").notNull().default(0),
  // 会话创建时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 会话最近活跃时间
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("sessions_user_updated_idx").on(table.userId, table.updatedAt),
  index("sessions_lineage_root_idx").on(table.lineageRootId),
  index("sessions_parent_idx").on(table.parentSessionId),
]);

export const messages = pgTable("messages", {
  // 消息唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属会话标识
  sessionId: varchar("session_id", { length: 64 }).notNull(),
  // 所属对话轮次标识
  turnId: varchar("turn_id", { length: 64 }).notNull(),
  // 消息在会话内的递增序号
  seq: integer("seq").notNull(),
  // 消息角色
  role: varchar("role", { length: 16 }).$type<MessageRole>().notNull(),
  // 完整消息正文或工具输出剪枝后的摘要
  content: text("content").notNull().default(""),
  // 英文全文索引词元，工具正文只取前 8192 字符
  searchTsv: tsvector("search_tsv").generatedAlwaysAs(sql`to_tsvector('english'::regconfig, CASE WHEN role = 'tool' THEN left(content, 8192) ELSE content END)`).notNull(),
  // 生成该条结果的工具名称
  toolName: varchar("tool_name", { length: 64 }),
  // 对应 assistant 消息中的工具调用标识
  toolCallId: varchar("tool_call_id", { length: 64 }),
  // 模型发出的工具调用列表
  toolCallsJson: jsonb("tool_calls_json").$type<ToolCall[]>(),
  // 剪枝前工具输出的归档标识
  prunedArchiveId: varchar("pruned_archive_id", { length: 64 }),
  // 消息是否归入压缩检查点
  isCompacted: boolean("is_compacted").notNull().default(false),
  // 消息是否为压缩检查点
  isCheckpoint: boolean("is_checkpoint").notNull().default(false),
  // 检查点在活动上下文中的插入位置。
  checkpointAfterSeq: integer("checkpoint_after_seq"),
  // 消息写入时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("messages_session_seq_uq").on(table.sessionId, table.seq),
  index("messages_turn_idx").on(table.turnId),
  index("messages_content_trgm_idx").using("gin", table.content.op("gin_trgm_ops")),
  index("messages_search_tsv_idx").using("gin", table.searchTsv),
]);

export const prunedToolArchives = pgTable("pruned_tool_archives", {
  // 工具输出归档唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属会话标识
  sessionId: varchar("session_id", { length: 64 }).notNull(),
  // 产生该输出的消息标识
  messageId: varchar("message_id", { length: 64 }).notNull(),
  // 产生该输出的工具名称
  toolName: varchar("tool_name", { length: 64 }).notNull(),
  // 剪枝前的完整工具输出
  rawOutput: text("raw_output").notNull(),
  // 原始输出的 Unicode 字符数
  charCount: integer("char_count").notNull(),
  // 归档创建时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("pruned_tool_archives_session_idx").on(table.sessionId),
]);

export const memoryEntries = pgTable("memory_entries", {
  // 精选记忆条目唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属用户标识
  userId: varchar("user_id", { length: 64 }).notNull(),
  // 项目事实或用户习惯分区
  target: varchar("target", { length: 16 }).$type<MemoryTarget>().notNull(),
  // 经过提示词安全检查的记忆内容
  content: text("content").notNull(),
  // 条目的 Unicode 字符数
  charLength: integer("char_length").notNull(),
  // 提供该事实的会话标识
  sourceSessionId: varchar("source_session_id", { length: 64 }),
  // 条目首次写入时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 条目最近更新时间
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("memory_entries_user_idx").on(table.userId),
]);

export const externalMemories = pgTable("external_memories", {
  // 语义记忆条目唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属用户标识
  userId: varchar("user_id", { length: 64 }).notNull(),
  // 提取事实的来源会话标识
  sessionId: varchar("session_id", { length: 64 }),
  // 提取并脱敏后的事实文本
  factText: text("fact_text").notNull(),
  // 事实的 384 维语义向量
  embedding: vector("embedding", { dimensions: 384 }).notNull(),
  // 记忆是否有效、被覆盖或已删除
  status: varchar("status", { length: 16 }).$type<ExternalMemoryStatus>().notNull().default("active"),
  // 覆盖该事实的新条目标识
  supersededById: varchar("superseded_by_id", { length: 64 }),
  // 事实首次写入时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 事实最近更新时间
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("external_memories_user_idx").on(table.userId),
  index("external_memories_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
]);

export const todos = pgTable("todos", {
  // 待办项唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属会话标识
  sessionId: varchar("session_id", { length: 64 }).notNull(),
  // 同一会话内稳定的任务键
  itemKey: varchar("item_key", { length: 64 }).notNull(),
  // 待办事项描述
  content: varchar("content", { length: 512 }).notNull(),
  // 待办事项当前进度
  status: varchar("status", { length: 24 }).$type<TodoStatus>().notNull().default("pending"),
  // 待办事项显示顺序
  sortOrder: integer("sort_order").notNull().default(0),
  // 待办事项最近更新时间
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("todos_session_item_uq").on(table.sessionId, table.itemKey),
]);

export const toolApprovals = pgTable("tool_approvals", {
  // 工具审批请求唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属会话标识
  sessionId: varchar("session_id", { length: 64 }).notNull(),
  // 所属对话轮次标识
  turnId: varchar("turn_id", { length: 64 }).notNull(),
  // 等待审批的工具调用标识
  toolCallId: varchar("tool_call_id", { length: 64 }).notNull(),
  // 等待审批的工具名称
  toolName: varchar("tool_name", { length: 64 }).notNull(),
  // 本次工具调用的参数
  argumentsJson: jsonb("arguments_json").$type<JsonRecord>().notNull(),
  // 本次审批的工具风险等级
  riskLevel: varchar("risk_level", { length: 16 }).$type<ApprovalRisk>().notNull(),
  // 审批当前状态
  status: varchar("status", { length: 16 }).$type<ApprovalStatus>().notNull().default("pending"),
  // 用户审批时填写的说明
  decisionNote: text("decision_note"),
  // 发起审批的时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 审批完成或过期的时间
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (table) => [
  index("tool_approvals_session_idx").on(table.sessionId),
  index("tool_approvals_turn_idx").on(table.turnId),
]);

export const cronJobs = pgTable("cron_jobs", {
  // 定时任务唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 任务所属用户标识
  userId: varchar("user_id", { length: 64 }).notNull(),
  // 定时任务名称
  name: varchar("name", { length: 128 }).notNull(),
  // Cron、间隔或单次调度类型
  scheduleType: varchar("schedule_type", { length: 16 }).$type<ScheduleType>().notNull(),
  // 与调度类型对应的时间表达式
  scheduleExpr: varchar("schedule_expr", { length: 256 }).notNull(),
  // 运行 Agent 或本地脚本
  mode: varchar("mode", { length: 16 }).$type<CronMode>().notNull(),
  // Agent 执行时使用的任务提示词
  prompt: text("prompt"),
  // 运行时加载正文的技能名称
  skillName: varchar("skill_name", { length: 64 }),
  // 脚本模式使用的文件路径
  scriptPath: text("script_path"),
  // 提供上次运行输出的任务标识
  contextFromJobId: varchar("context_from_job_id", { length: 64 }),
  // 任务是否参与调度
  enabled: boolean("enabled").notNull().default(true),
  // 允许执行的最大次数，空值表示不限
  maxRepeats: integer("max_repeats"),
  // 已经触发的执行次数
  runCount: integer("run_count").notNull().default(0),
  // 下一次计划执行时间
  nextRunAt: timestamp("next_run_at", { withTimezone: true }),
  // 定时任务创建时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 定时任务最近更新时间
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("cron_jobs_user_idx").on(table.userId),
  index("cron_jobs_next_run_idx").on(table.nextRunAt),
]);

export const cronRuns = pgTable("cron_runs", {
  // 定时任务运行记录唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 触发本次运行的任务标识
  jobId: varchar("job_id", { length: 64 }).notNull(),
  // Agent 模式下使用的独立会话标识
  sessionId: varchar("session_id", { length: 64 }),
  // 本次运行的执行状态
  status: varchar("status", { length: 16 }).$type<CronRunStatus>().notNull().default("running"),
  // 本次运行的输出摘要
  outputSummary: text("output_summary"),
  // 运行失败时的错误信息
  errorMessage: text("error_message"),
  // 本次运行耗时毫秒数
  durationMs: integer("duration_ms"),
  // 本次运行开始时间
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  // 本次运行结束时间
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  index("cron_runs_job_idx").on(table.jobId),
  index("cron_runs_session_idx").on(table.sessionId),
]);

export const traceEvents = pgTable("trace_events", {
  // 轨迹事件唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 所属会话标识
  sessionId: varchar("session_id", { length: 64 }).notNull(),
  // 所属对话轮次标识
  turnId: varchar("turn_id", { length: 64 }).notNull(),
  // 同一轮内递增的事件序号
  seq: integer("seq").notNull(),
  // 轨迹事件类别
  kind: varchar("kind", { length: 32 }).notNull(),
  // 事件的请求、工具或退出证据
  payloadJson: jsonb("payload_json").$type<JsonRecord>().notNull(),
  // 事件实际记录时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("trace_events_turn_seq_uq").on(table.turnId, table.seq),
  index("trace_events_session_idx").on(table.sessionId),
]);

export const evalRuns = pgTable("eval_runs", {
  // 离线评测批次唯一标识
  id: varchar("id", { length: 64 }).primaryKey(),
  // 参与评测的数据集名称
  datasetName: varchar("dataset_name", { length: 128 }).notNull(),
  // 评测使用的模型及运行配置快照
  configSnapshotJson: jsonb("config_snapshot_json").$type<JsonRecord>().notNull(),
  // 逐用例结果与失败依据
  resultsJson: jsonb("results_json").$type<unknown[]>().notNull(),
  // 评测批次聚合指标
  summaryJson: jsonb("summary_json").$type<JsonRecord>().notNull(),
  // 批次创建时间
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
