CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE system_prompts (
    hash varchar(64) PRIMARY KEY,
    prompt text NOT NULL,
    char_count integer NOT NULL,
    snapshot_memory jsonb NOT NULL DEFAULT '{"memoryBlock":"","userBlock":""}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN system_prompts.hash IS '提示词正文的 SHA-256 摘要，也是去重键';
COMMENT ON COLUMN system_prompts.prompt IS '冻结后的完整系统提示词';
COMMENT ON COLUMN system_prompts.char_count IS '提示词正文的 Unicode 字符数';
COMMENT ON COLUMN system_prompts.snapshot_memory IS '组装提示词时冻结的两个记忆块';
COMMENT ON COLUMN system_prompts.created_at IS '提示词首次保存时间';

CREATE TABLE sessions (
    id varchar(64) PRIMARY KEY,
    user_id varchar(64) NOT NULL,
    lineage_root_id varchar(64) NOT NULL,
    parent_session_id varchar(64),
    source varchar(24) NOT NULL DEFAULT 'web',
    title varchar(128) NOT NULL DEFAULT '',
    workspace_path varchar(512) NOT NULL,
    permission_mode varchar(24) NOT NULL DEFAULT 'tiered',
    system_prompt_hash varchar(64),
    compression_count integer NOT NULL DEFAULT 0,
    compression_cooldown_until timestamptz,
    total_input_tokens integer NOT NULL DEFAULT 0,
    total_output_tokens integer NOT NULL DEFAULT 0,
    total_cached_tokens integer NOT NULL DEFAULT 0,
    estimated_context_tokens integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN sessions.id IS '会话唯一标识';
COMMENT ON COLUMN sessions.user_id IS '所属用户标识';
COMMENT ON COLUMN sessions.lineage_root_id IS '血缘根会话标识';
COMMENT ON COLUMN sessions.parent_session_id IS '父会话标识，新会话为空';
COMMENT ON COLUMN sessions.source IS '会话来源';
COMMENT ON COLUMN sessions.title IS '用户填写或辅助模型生成的标题';
COMMENT ON COLUMN sessions.workspace_path IS '会话绑定的工作区绝对路径';
COMMENT ON COLUMN sessions.permission_mode IS '本会话的工具审批模式';
COMMENT ON COLUMN sessions.system_prompt_hash IS '冻结系统提示词的摘要';
COMMENT ON COLUMN sessions.compression_count IS '完整上下文压缩次数';
COMMENT ON COLUMN sessions.compression_cooldown_until IS '自动压缩恢复时间';
COMMENT ON COLUMN sessions.total_input_tokens IS '累计输入 Token 数';
COMMENT ON COLUMN sessions.total_output_tokens IS '累计输出 Token 数';
COMMENT ON COLUMN sessions.total_cached_tokens IS '累计命中缓存的输入 Token 数';
COMMENT ON COLUMN sessions.estimated_context_tokens IS '最近一次请求的上下文 Token 数';
COMMENT ON COLUMN sessions.created_at IS '会话创建时间';
COMMENT ON COLUMN sessions.updated_at IS '会话最近活跃时间';
CREATE INDEX sessions_user_updated_idx ON sessions (user_id, updated_at);
CREATE INDEX sessions_lineage_root_idx ON sessions (lineage_root_id);
CREATE INDEX sessions_parent_idx ON sessions (parent_session_id);

CREATE TABLE messages (
    id varchar(64) PRIMARY KEY,
    session_id varchar(64) NOT NULL,
    turn_id varchar(64) NOT NULL,
    seq integer NOT NULL,
    role varchar(16) NOT NULL,
    content text NOT NULL DEFAULT '',
    search_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, CASE WHEN role = 'tool' THEN left(content, 8192) ELSE content END)) STORED NOT NULL,
    tool_name varchar(64),
    tool_call_id varchar(64),
    tool_calls_json jsonb,
    pruned_archive_id varchar(64),
    is_compacted boolean NOT NULL DEFAULT false,
    is_checkpoint boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN messages.id IS '消息唯一标识';
COMMENT ON COLUMN messages.session_id IS '所属会话标识';
COMMENT ON COLUMN messages.turn_id IS '所属对话轮次标识';
COMMENT ON COLUMN messages.seq IS '消息在会话内的递增序号';
COMMENT ON COLUMN messages.role IS '消息角色';
COMMENT ON COLUMN messages.content IS '完整消息正文或工具输出剪枝后的摘要';
COMMENT ON COLUMN messages.search_tsv IS '英文全文索引词元，工具正文只取前 8192 字符';
COMMENT ON COLUMN messages.tool_name IS '生成该条结果的工具名称';
COMMENT ON COLUMN messages.tool_call_id IS '对应 assistant 消息中的工具调用标识';
COMMENT ON COLUMN messages.tool_calls_json IS '模型发出的工具调用列表';
COMMENT ON COLUMN messages.pruned_archive_id IS '剪枝前工具输出的归档标识';
COMMENT ON COLUMN messages.is_compacted IS '消息是否归入压缩检查点';
COMMENT ON COLUMN messages.is_checkpoint IS '消息是否为压缩检查点';
COMMENT ON COLUMN messages.created_at IS '消息写入时间';
CREATE UNIQUE INDEX messages_session_seq_uq ON messages (session_id, seq);
CREATE INDEX messages_turn_idx ON messages (turn_id);
CREATE INDEX messages_content_trgm_idx ON messages USING gin (content gin_trgm_ops);
CREATE INDEX messages_search_tsv_idx ON messages USING gin (search_tsv);

CREATE TABLE pruned_tool_archives (
    id varchar(64) PRIMARY KEY,
    session_id varchar(64) NOT NULL,
    message_id varchar(64) NOT NULL,
    tool_name varchar(64) NOT NULL,
    raw_output text NOT NULL,
    char_count integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN pruned_tool_archives.id IS '工具输出归档唯一标识';
COMMENT ON COLUMN pruned_tool_archives.session_id IS '所属会话标识';
COMMENT ON COLUMN pruned_tool_archives.message_id IS '产生该输出的消息标识';
COMMENT ON COLUMN pruned_tool_archives.tool_name IS '产生该输出的工具名称';
COMMENT ON COLUMN pruned_tool_archives.raw_output IS '剪枝前的完整工具输出';
COMMENT ON COLUMN pruned_tool_archives.char_count IS '原始输出的 Unicode 字符数';
COMMENT ON COLUMN pruned_tool_archives.created_at IS '归档创建时间';
CREATE INDEX pruned_tool_archives_session_idx ON pruned_tool_archives (session_id);

CREATE TABLE memory_entries (
    id varchar(64) PRIMARY KEY,
    user_id varchar(64) NOT NULL,
    target varchar(16) NOT NULL,
    content text NOT NULL,
    char_length integer NOT NULL,
    source_session_id varchar(64),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN memory_entries.id IS '精选记忆条目唯一标识';
COMMENT ON COLUMN memory_entries.user_id IS '所属用户标识';
COMMENT ON COLUMN memory_entries.target IS '项目事实或用户习惯分区';
COMMENT ON COLUMN memory_entries.content IS '经过提示词安全检查的记忆内容';
COMMENT ON COLUMN memory_entries.char_length IS '条目的 Unicode 字符数';
COMMENT ON COLUMN memory_entries.source_session_id IS '提供该事实的会话标识';
COMMENT ON COLUMN memory_entries.created_at IS '条目首次写入时间';
COMMENT ON COLUMN memory_entries.updated_at IS '条目最近更新时间';
CREATE INDEX memory_entries_user_idx ON memory_entries (user_id);

CREATE TABLE external_memories (
    id varchar(64) PRIMARY KEY,
    user_id varchar(64) NOT NULL,
    session_id varchar(64),
    fact_text text NOT NULL,
    embedding vector(384) NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'active',
    superseded_by_id varchar(64),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN external_memories.id IS '语义记忆条目唯一标识';
COMMENT ON COLUMN external_memories.user_id IS '所属用户标识';
COMMENT ON COLUMN external_memories.session_id IS '提取事实的来源会话标识';
COMMENT ON COLUMN external_memories.fact_text IS '提取并脱敏后的事实文本';
COMMENT ON COLUMN external_memories.embedding IS '事实的 384 维语义向量';
COMMENT ON COLUMN external_memories.status IS '记忆是否有效、被覆盖或已删除';
COMMENT ON COLUMN external_memories.superseded_by_id IS '覆盖该事实的新条目标识';
COMMENT ON COLUMN external_memories.created_at IS '事实首次写入时间';
COMMENT ON COLUMN external_memories.updated_at IS '事实最近更新时间';
CREATE INDEX external_memories_user_idx ON external_memories (user_id);
CREATE INDEX external_memories_embedding_idx ON external_memories USING hnsw (embedding vector_cosine_ops);

CREATE TABLE todos (
    id varchar(64) PRIMARY KEY,
    session_id varchar(64) NOT NULL,
    item_key varchar(64) NOT NULL,
    content varchar(512) NOT NULL,
    status varchar(24) NOT NULL DEFAULT 'pending',
    sort_order integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN todos.id IS '待办项唯一标识';
COMMENT ON COLUMN todos.session_id IS '所属会话标识';
COMMENT ON COLUMN todos.item_key IS '同一会话内稳定的任务键';
COMMENT ON COLUMN todos.content IS '待办事项描述';
COMMENT ON COLUMN todos.status IS '待办事项当前进度';
COMMENT ON COLUMN todos.sort_order IS '待办事项显示顺序';
COMMENT ON COLUMN todos.updated_at IS '待办事项最近更新时间';
CREATE UNIQUE INDEX todos_session_item_uq ON todos (session_id, item_key);

CREATE TABLE tool_approvals (
    id varchar(64) PRIMARY KEY,
    session_id varchar(64) NOT NULL,
    turn_id varchar(64) NOT NULL,
    tool_call_id varchar(64) NOT NULL,
    tool_name varchar(64) NOT NULL,
    arguments_json jsonb NOT NULL,
    risk_level varchar(16) NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'pending',
    decision_note text,
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz
);
COMMENT ON COLUMN tool_approvals.id IS '工具审批请求唯一标识';
COMMENT ON COLUMN tool_approvals.session_id IS '所属会话标识';
COMMENT ON COLUMN tool_approvals.turn_id IS '所属对话轮次标识';
COMMENT ON COLUMN tool_approvals.tool_call_id IS '等待审批的工具调用标识';
COMMENT ON COLUMN tool_approvals.tool_name IS '等待审批的工具名称';
COMMENT ON COLUMN tool_approvals.arguments_json IS '本次工具调用的参数';
COMMENT ON COLUMN tool_approvals.risk_level IS '本次审批的工具风险等级';
COMMENT ON COLUMN tool_approvals.status IS '审批当前状态';
COMMENT ON COLUMN tool_approvals.decision_note IS '用户审批时填写的说明';
COMMENT ON COLUMN tool_approvals.created_at IS '发起审批的时间';
COMMENT ON COLUMN tool_approvals.resolved_at IS '审批完成或过期的时间';
CREATE INDEX tool_approvals_session_idx ON tool_approvals (session_id);
CREATE INDEX tool_approvals_turn_idx ON tool_approvals (turn_id);

CREATE TABLE cron_jobs (
    id varchar(64) PRIMARY KEY,
    user_id varchar(64) NOT NULL,
    name varchar(128) NOT NULL,
    schedule_type varchar(16) NOT NULL,
    schedule_expr varchar(256) NOT NULL,
    mode varchar(16) NOT NULL,
    prompt text,
    script_path text,
    context_from_job_id varchar(64),
    enabled boolean NOT NULL DEFAULT true,
    max_repeats integer,
    run_count integer NOT NULL DEFAULT 0,
    next_run_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN cron_jobs.id IS '定时任务唯一标识';
COMMENT ON COLUMN cron_jobs.user_id IS '任务所属用户标识';
COMMENT ON COLUMN cron_jobs.name IS '定时任务名称';
COMMENT ON COLUMN cron_jobs.schedule_type IS 'Cron、间隔或单次调度类型';
COMMENT ON COLUMN cron_jobs.schedule_expr IS '与调度类型对应的时间表达式';
COMMENT ON COLUMN cron_jobs.mode IS '运行 Agent 或本地脚本';
COMMENT ON COLUMN cron_jobs.prompt IS 'Agent 执行时使用的任务提示词';
COMMENT ON COLUMN cron_jobs.script_path IS '脚本模式使用的文件路径';
COMMENT ON COLUMN cron_jobs.context_from_job_id IS '提供上次运行输出的任务标识';
COMMENT ON COLUMN cron_jobs.enabled IS '任务是否参与调度';
COMMENT ON COLUMN cron_jobs.max_repeats IS '允许执行的最大次数，空值表示不限';
COMMENT ON COLUMN cron_jobs.run_count IS '已经触发的执行次数';
COMMENT ON COLUMN cron_jobs.next_run_at IS '下一次计划执行时间';
COMMENT ON COLUMN cron_jobs.created_at IS '定时任务创建时间';
COMMENT ON COLUMN cron_jobs.updated_at IS '定时任务最近更新时间';
CREATE INDEX cron_jobs_user_idx ON cron_jobs (user_id);
CREATE INDEX cron_jobs_next_run_idx ON cron_jobs (next_run_at);

CREATE TABLE cron_runs (
    id varchar(64) PRIMARY KEY,
    job_id varchar(64) NOT NULL,
    session_id varchar(64),
    status varchar(16) NOT NULL DEFAULT 'running',
    output_summary text,
    error_message text,
    duration_ms integer,
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);
COMMENT ON COLUMN cron_runs.id IS '定时任务运行记录唯一标识';
COMMENT ON COLUMN cron_runs.job_id IS '触发本次运行的任务标识';
COMMENT ON COLUMN cron_runs.session_id IS 'Agent 模式下使用的独立会话标识';
COMMENT ON COLUMN cron_runs.status IS '本次运行的执行状态';
COMMENT ON COLUMN cron_runs.output_summary IS '本次运行的输出摘要';
COMMENT ON COLUMN cron_runs.error_message IS '运行失败时的错误信息';
COMMENT ON COLUMN cron_runs.duration_ms IS '本次运行耗时毫秒数';
COMMENT ON COLUMN cron_runs.started_at IS '本次运行开始时间';
COMMENT ON COLUMN cron_runs.completed_at IS '本次运行结束时间';
CREATE INDEX cron_runs_job_idx ON cron_runs (job_id);
CREATE INDEX cron_runs_session_idx ON cron_runs (session_id);

CREATE TABLE trace_events (
    id varchar(64) PRIMARY KEY,
    session_id varchar(64) NOT NULL,
    turn_id varchar(64) NOT NULL,
    seq integer NOT NULL,
    kind varchar(32) NOT NULL,
    payload_json jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN trace_events.id IS '轨迹事件唯一标识';
COMMENT ON COLUMN trace_events.session_id IS '所属会话标识';
COMMENT ON COLUMN trace_events.turn_id IS '所属对话轮次标识';
COMMENT ON COLUMN trace_events.seq IS '同一轮内递增的事件序号';
COMMENT ON COLUMN trace_events.kind IS '轨迹事件类别';
COMMENT ON COLUMN trace_events.payload_json IS '事件的请求、工具或退出证据';
COMMENT ON COLUMN trace_events.created_at IS '事件实际记录时间';
CREATE UNIQUE INDEX trace_events_turn_seq_uq ON trace_events (turn_id, seq);
CREATE INDEX trace_events_session_idx ON trace_events (session_id);

CREATE TABLE eval_runs (
    id varchar(64) PRIMARY KEY,
    dataset_name varchar(128) NOT NULL,
    config_snapshot_json jsonb NOT NULL,
    results_json jsonb NOT NULL,
    summary_json jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN eval_runs.id IS '离线评测批次唯一标识';
COMMENT ON COLUMN eval_runs.dataset_name IS '参与评测的数据集名称';
COMMENT ON COLUMN eval_runs.config_snapshot_json IS '评测使用的模型及运行配置快照';
COMMENT ON COLUMN eval_runs.results_json IS '逐用例结果与失败依据';
COMMENT ON COLUMN eval_runs.summary_json IS '评测批次聚合指标';
COMMENT ON COLUMN eval_runs.created_at IS '批次创建时间';
