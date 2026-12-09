-- 冻结的系统提示词。时间字段使用 UTC 毫秒。
CREATE TABLE system_prompts (
    -- 提示词正文的 SHA-256 摘要，也是去重键
    hash text NOT NULL PRIMARY KEY,
    -- 冻结后的完整系统提示词
    prompt text NOT NULL,
    -- 提示词正文的 Unicode 字符数
    char_count integer NOT NULL,
    -- 组装提示词时冻结的两个记忆块
    snapshot_memory text NOT NULL DEFAULT '{"memoryBlock":"","userBlock":""}',
    -- 提示词首次保存时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

-- 对话会话。时间字段使用 UTC 毫秒。
CREATE TABLE sessions (
    -- 会话唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属用户标识
    user_id text NOT NULL,
    -- 血缘根会话标识
    lineage_root_id text NOT NULL,
    -- 父会话标识，新会话为空
    parent_session_id text,
    -- 会话来源
    source text NOT NULL DEFAULT 'web',
    -- 用户填写或辅助模型生成的标题
    title text NOT NULL DEFAULT '',
    -- 会话绑定的工作区绝对路径
    workspace_path text NOT NULL,
    -- 本会话的工具审批模式
    permission_mode text NOT NULL DEFAULT 'normal',
    -- 会话指定的模型配置标识，空值跟随默认主模型
    model_profile_id text,
    -- 冻结系统提示词的摘要
    system_prompt_hash text,
    -- 完整上下文压缩次数
    compression_count integer NOT NULL DEFAULT 0,
    -- 自动压缩恢复时间
    compression_cooldown_until integer,
    -- 累计输入 Token 数
    total_input_tokens integer NOT NULL DEFAULT 0,
    -- 累计输出 Token 数
    total_output_tokens integer NOT NULL DEFAULT 0,
    -- 累计命中缓存的输入 Token 数
    total_cached_tokens integer NOT NULL DEFAULT 0,
    -- 最近一次请求的上下文 Token 数
    estimated_context_tokens integer NOT NULL DEFAULT 0,
    -- 会话创建时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 会话最近活跃时间
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE INDEX sessions_user_updated_idx ON sessions (user_id, updated_at);
CREATE INDEX sessions_lineage_root_idx ON sessions (lineage_root_id);
CREATE INDEX sessions_parent_idx ON sessions (parent_session_id);

-- 会话消息。时间字段使用 UTC 毫秒。
CREATE TABLE messages (
    -- 消息唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属会话标识
    session_id text NOT NULL,
    -- 所属对话轮次标识
    turn_id text NOT NULL,
    -- 消息在会话内的递增序号
    seq integer NOT NULL,
    -- 消息角色
    role text NOT NULL,
    -- 完整消息正文或工具输出剪枝后的摘要
    content text NOT NULL DEFAULT '',
    -- 生成该条结果的工具名称
    tool_name text,
    -- 对应 assistant 消息中的工具调用标识
    tool_call_id text,
    -- 模型发出的工具调用列表
    tool_calls_json text,
    -- 剪枝前工具输出的归档标识
    pruned_archive_id text,
    -- 消息是否归入压缩检查点
    is_compacted integer NOT NULL DEFAULT 0,
    -- 消息是否为压缩检查点
    is_checkpoint integer NOT NULL DEFAULT 0,
    -- 检查点在活动上下文中的插入位置
    checkpoint_after_seq integer,
    -- 消息写入时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE UNIQUE INDEX messages_session_seq_uq ON messages (session_id, seq);
CREATE INDEX messages_turn_idx ON messages (turn_id);

-- 工具输出归档。时间字段使用 UTC 毫秒。
CREATE TABLE pruned_tool_archives (
    -- 工具输出归档唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属会话标识
    session_id text NOT NULL,
    -- 产生该输出的消息标识
    message_id text NOT NULL,
    -- 产生该输出的工具名称
    tool_name text NOT NULL,
    -- 剪枝前的完整工具输出
    raw_output text NOT NULL,
    -- 原始输出的 Unicode 字符数
    char_count integer NOT NULL,
    -- 归档创建时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE INDEX pruned_tool_archives_session_idx ON pruned_tool_archives (session_id);

-- 精选长期记忆。时间字段使用 UTC 毫秒。
CREATE TABLE memory_entries (
    -- 精选记忆条目唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属用户标识
    user_id text NOT NULL,
    -- 项目事实或用户习惯分区
    target text NOT NULL,
    -- 经过提示词安全检查的记忆内容
    content text NOT NULL,
    -- 条目的 Unicode 字符数
    char_length integer NOT NULL,
    -- 提供该事实的会话标识
    source_session_id text,
    -- 条目首次写入时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 条目最近更新时间
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE INDEX memory_entries_user_idx ON memory_entries (user_id);

-- 语义向量记忆。时间字段使用 UTC 毫秒。
CREATE TABLE external_memories (
    -- 语义记忆条目唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属用户标识
    user_id text NOT NULL,
    -- 提取事实的来源会话标识
    session_id text,
    -- 提取并脱敏后的事实文本
    fact_text text NOT NULL,
    -- 事实的 384 维语义向量
    embedding blob NOT NULL CHECK (typeof(embedding) = 'blob' AND length(embedding) = 1536),
    -- 记忆是否有效、被覆盖或已删除
    status text NOT NULL DEFAULT 'active',
    -- 覆盖该事实的新条目标识
    superseded_by_id text,
    -- 事实首次写入时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 事实最近更新时间
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE INDEX external_memories_user_status_idx ON external_memories (user_id, status);

-- 会话待办。时间字段使用 UTC 毫秒。
CREATE TABLE todos (
    -- 待办项唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属会话标识
    session_id text NOT NULL,
    -- 同一会话内稳定的任务键
    item_key text NOT NULL,
    -- 待办事项描述
    content text NOT NULL,
    -- 待办事项当前进度
    status text NOT NULL DEFAULT 'pending',
    -- 待办事项显示顺序
    sort_order integer NOT NULL DEFAULT 0,
    -- 待办事项最近更新时间
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE UNIQUE INDEX todos_session_item_uq ON todos (session_id, item_key);

-- 人工审批记录。时间字段使用 UTC 毫秒。
CREATE TABLE tool_approvals (
    -- 工具审批请求唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属会话标识
    session_id text NOT NULL,
    -- 所属对话轮次标识
    turn_id text NOT NULL,
    -- 等待审批的工具调用标识
    tool_call_id text NOT NULL,
    -- 等待审批的工具名称
    tool_name text NOT NULL,
    -- 本次工具调用的参数
    arguments_json text NOT NULL,
    -- 本次审批的工具风险等级
    risk_level text NOT NULL,
    -- 审批当前状态
    status text NOT NULL DEFAULT 'pending',
    -- 用户审批时填写的说明
    decision_note text,
    -- 发起审批的时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 审批完成或过期的时间
    resolved_at integer
);
CREATE INDEX tool_approvals_session_idx ON tool_approvals (session_id);
CREATE INDEX tool_approvals_turn_idx ON tool_approvals (turn_id);

-- 定时对话任务。时间字段使用 UTC 毫秒。
CREATE TABLE cron_jobs (
    -- 定时任务唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 任务所属用户标识
    user_id text NOT NULL,
    -- 定时任务名称
    name text NOT NULL,
    -- Cron、间隔或单次调度类型
    schedule_type text NOT NULL,
    -- 与调度类型对应的时间表达式
    schedule_expr text NOT NULL,
    -- 任务绑定的专属会话标识
    session_id text NOT NULL,
    -- 任务绑定的工作区绝对路径
    workspace_path text NOT NULL,
    -- 定时运行是否允许工具写入工作区
    allow_side_effects integer NOT NULL DEFAULT 0,
    -- Agent 执行时使用的任务提示词
    prompt text NOT NULL,
    -- 运行时加载正文的技能名称
    skill_name text,
    -- 提供上次运行输出的任务标识
    context_from_job_id text,
    -- 任务是否参与调度
    enabled integer NOT NULL DEFAULT 1,
    -- 允许执行的最大次数，空值表示不限
    max_repeats integer,
    -- 已经触发的执行次数
    run_count integer NOT NULL DEFAULT 0,
    -- 下一次计划执行时间
    next_run_at integer,
    -- 定时任务创建时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 定时任务最近更新时间
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE INDEX cron_jobs_user_idx ON cron_jobs (user_id);
CREATE INDEX cron_jobs_next_run_idx ON cron_jobs (next_run_at);

-- 定时运行记录。时间字段使用 UTC 毫秒。
CREATE TABLE cron_runs (
    -- 定时任务运行记录唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 触发本次运行的任务标识
    job_id text NOT NULL,
    -- 本次运行所用的绑定会话标识
    session_id text,
    -- 本次运行的执行状态
    status text NOT NULL DEFAULT 'running',
    -- 本次运行的输出摘要
    output_summary text,
    -- 运行失败时的错误信息
    error_message text,
    -- 本次运行耗时毫秒数
    duration_ms integer,
    -- 本次运行开始时间
    started_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 本次运行结束时间
    completed_at integer
);
CREATE INDEX cron_runs_job_idx ON cron_runs (job_id);
CREATE INDEX cron_runs_session_idx ON cron_runs (session_id);

-- 对话轨迹事件。时间字段使用 UTC 毫秒。
CREATE TABLE trace_events (
    -- 轨迹事件唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 所属会话标识
    session_id text NOT NULL,
    -- 所属对话轮次标识
    turn_id text NOT NULL,
    -- 同一轮内递增的事件序号
    seq integer NOT NULL,
    -- 轨迹事件类别
    kind text NOT NULL,
    -- 事件的请求、工具或退出证据
    payload_json text NOT NULL,
    -- 事件实际记录时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);
CREATE UNIQUE INDEX trace_events_turn_seq_uq ON trace_events (turn_id, seq);
CREATE INDEX trace_events_session_idx ON trace_events (session_id);

-- 离线评测结果。时间字段使用 UTC 毫秒。
CREATE TABLE eval_runs (
    -- 离线评测批次唯一标识
    id text NOT NULL PRIMARY KEY,
    -- 参与评测的数据集名称
    dataset_name text NOT NULL,
    -- 评测使用的模型及运行配置快照
    config_snapshot_json text NOT NULL,
    -- 逐用例结果与失败依据
    results_json text NOT NULL,
    -- 评测批次聚合指标
    summary_json text NOT NULL,
    -- 批次创建时间
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

-- 全文索引按消息行号维护，工具正文仅索引前 8192 个字符。
CREATE VIRTUAL TABLE messages_fts USING fts5(content, tokenize = 'porter unicode61');
CREATE VIRTUAL TABLE messages_fts_trigram USING fts5(content, tokenize = 'trigram');

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, CASE WHEN new.role = 'tool' THEN substr(new.content, 1, 8192) ELSE new.content END);
    INSERT INTO messages_fts_trigram(rowid, content) VALUES (new.rowid, CASE WHEN new.role = 'tool' THEN substr(new.content, 1, 8192) ELSE new.content END);
END;

-- 模型供应商及其连接配置。
CREATE TABLE model_providers (
    -- 供应商标识
    id text NOT NULL PRIMARY KEY,
    -- 供应商显示名称
    name text NOT NULL,
    -- 请求使用的模型协议
    protocol text NOT NULL DEFAULT 'openai',
    -- 兼容接口的基础地址
    base_url text NOT NULL,
    -- 上游请求使用的密钥
    api_key text NOT NULL DEFAULT '',
    -- 供应商是否启用
    enabled integer NOT NULL DEFAULT 1,
    -- 创建时间，UTC 毫秒
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 更新时间，UTC 毫秒
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

-- 供应商下的模型配置及默认角色。
CREATE TABLE model_profiles (
    -- 模型配置标识
    id text NOT NULL PRIMARY KEY,
    -- 所属供应商标识
    provider_id text NOT NULL,
    -- 模型配置显示名称
    name text NOT NULL,
    -- 上游请求传入的模型标识
    model_id text NOT NULL,
    -- 模型上下文 Token 上限
    context_window integer NOT NULL DEFAULT 131072,
    -- 单次流式生成的输出 Token 上限
    max_output_tokens integer NOT NULL DEFAULT 16384,
    -- 是否为默认主模型
    is_default_primary integer NOT NULL DEFAULT 0,
    -- 是否为默认辅助模型
    is_default_auxiliary integer NOT NULL DEFAULT 0,
    -- 是否为默认备用模型
    is_default_fallback integer NOT NULL DEFAULT 0,
    -- 是否为默认裁判模型
    is_default_judge integer NOT NULL DEFAULT 0,
    -- 模型配置是否启用
    enabled integer NOT NULL DEFAULT 1,
    -- 创建时间，UTC 毫秒
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 更新时间，UTC 毫秒
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX model_profiles_provider_idx ON model_profiles (provider_id);
CREATE UNIQUE INDEX model_profiles_default_primary_uq ON model_profiles (is_default_primary) WHERE is_default_primary = 1;
CREATE UNIQUE INDEX model_profiles_default_auxiliary_uq ON model_profiles (is_default_auxiliary) WHERE is_default_auxiliary = 1;
CREATE UNIQUE INDEX model_profiles_default_fallback_uq ON model_profiles (is_default_fallback) WHERE is_default_fallback = 1;
CREATE UNIQUE INDEX model_profiles_default_judge_uq ON model_profiles (is_default_judge) WHERE is_default_judge = 1;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF content, role ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
    INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, CASE WHEN new.role = 'tool' THEN substr(new.content, 1, 8192) ELSE new.content END);
    DELETE FROM messages_fts_trigram WHERE rowid = old.rowid;
    INSERT INTO messages_fts_trigram(rowid, content) VALUES (new.rowid, CASE WHEN new.role = 'tool' THEN substr(new.content, 1, 8192) ELSE new.content END);
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
    DELETE FROM messages_fts_trigram WHERE rowid = old.rowid;
END;
