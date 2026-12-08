# 类 Hermes 全 TypeScript Agent 项目完整架构与功能设计

## 1. 项目定位与形态

本项目参考 `NousResearch/hermes-agent` 的核心运行时与四层记忆思想，采用全 TypeScript（后端 Fastify + OpenAI SDK，前端 React + TypeScript）构建纯 Web 端通用自主工作台 Agent。

- **核心能力定位**：支持在受控工作区中读写代码与执行终端命令、联网信息检索、四层记忆积累与检索、多步流程技能（Skills）沉淀、无人值守定时任务调度，以及全链路 Trace 录制与离线自动化评测。
- **交付与运行形态**：面向个人使用的纯 Web 端前后端分离架构，本地默认使用单文件 SQLite（`./data/flux.db`，WAL 模式）零外部数据库依赖直接启动，同时保留 `DockerEnvironment` 作为可选容器沙箱。前端支持浏览并选择用户本机任意项目目录作为会话工作区。
- **核心设计原则**：
  1. **System Prompt 会话级冻结**：会话启动时按缓存友好顺序组装一次并冻结，中途更新长期记忆不改写当前会话前缀，仅在新建会话或上下文压缩后重建，保护上游 Prompt Prefix Cache 命中率。
  2. **Provider 与 Manager 职责分离**：具体能力本体（`SqliteVectorMemoryProvider`、`LocalEnvironment`、`DockerEnvironment`、各工具实现）只负责业务逻辑；上层管理者（`MemoryManager`、`EnvironmentManager`、`ToolRegistry`）统一承担异步调度、脱敏、熔断、分级审批与资源回收。
  3. **核心运行时零重型编排框架**：直接基于官方 `openai` SDK 编写可控主循环，完全掌控流式聚合、前缀缓存统计、工具剪枝与异常恢复路径。
  4. **数据库访问约束**：全部数据表使用逻辑外键，禁止设置物理外键和连表查询（关联数据通过先查 ID 列表再执行一次批量查询组装）；普通只读查询不包显式事务；持有数据库事务期间禁止执行 LLM 调用或外部网络 IO。

---

## 2. 整体系统架构与交互时序

### 2.1 系统分层架构图

```mermaid
flowchart TD
    subgraph Frontend["前端控制台 (React + TypeScript + Vite)"]
        UI_Chat["对话工作台<br/>流式输出 / 工具审批 / Token 仪表盘 / 压缩时间轴"]
        UI_Mem["记忆与技能中心<br/>Layer 1 事实 / Layer 3 向量审计 / Skills 管理"]
        UI_Cron["定时任务看板<br/>任务编排 / 手动触发 / 运行日志"]
        UI_Eval["评测与轨迹面板<br/>离线回归 / 压缩保真度 / Trace 逐帧回放"]
    end

    subgraph API["Fastify API 与流式接入层"]
        Rest["REST 路由 + Zod 入口校验"]
        SSE["SSE 流式推送 + AbortSignal 透传"]
        ApprovalAPI["人工审批回调接口"]
    end

    subgraph Runtime["Agent Core 运行时"]
        Loop["ConversationLoop<br/>多轮推理 + IterationBudget + 宽限收尾 + 异常恢复"]
        Prompt["SystemPromptBuilder<br/>stable / context / volatile 三层冻结"]
        Comp["ContextCompressor<br/>零 LLM 工具剪枝 + 增量结构化摘要"]
        ToolReg["ToolRegistry<br/>Zod 校验 + 分级审批网关 + 串并发分发"]
        MemMgr["MemoryManager<br/>围栏注入 + 流式清洗 + 出口脱敏 + 异步队列 + 熔断"]
        EnvMgr["EnvironmentManager<br/>按会话懒创建 + 空闲回收 + 孤儿清理"]
    end

    subgraph Providers["底层能力实现 (Providers & Tools)"]
        LLM["ModelClient (OpenAI SDK)<br/>主模型 / 辅助摘要模型 / Embedding 模型 / 备用路由"]
        PgVec["SqliteVectorMemoryProvider<br/>事实抽取 + 冲突更新 + 内存余弦检索"]
        EnvImpl["ExecutionEnvironment<br/>LocalEnvironment / DockerEnvironment"]
        Skills["SkillRegistry<br/>本地 Markdown 技能索引与按需加载"]
        CronSched["CronScheduler<br/>60s Ticker + 绑定会话定时对话 + 注入扫描"]
    end

    subgraph Storage["存储与评测层"]
        PG["SQLite 单文件数据库 (WAL + FTS5)<br/>会话 / 全文索引 / 记忆 / 向量 BLOB / 定时 / 审批 / Trace"]
        EvalEng["Offline Eval Engine<br/>不变量断言 + LLM-as-a-Judge + 压缩基准"]
    end

    Frontend --> API
    API --> Loop
    API --> ApprovalAPI
    ApprovalAPI --> ToolReg
    CronSched --> Loop
    Loop --> Prompt
    Loop --> Comp
    Loop --> ToolReg
    Loop --> MemMgr
    Loop --> LLM
    MemMgr --> PgVec
    ToolReg --> EnvMgr
    ToolReg --> Skills
    EnvMgr --> EnvImpl
    Prompt --> PG
    Comp --> PG
    PgVec --> PG
    CronSched --> PG
    Loop --> PG
    EvalEng --> PG
```

### 2.2 单轮对话完整执行时序图

```mermaid
sequenceDiagram
    participant U as "React 前端"
    participant F as "Fastify SSE 路由"
    participant L as "ConversationLoop"
    participant M as "MemoryManager"
    participant C as "ContextCompressor"
    participant T as "ToolRegistry"
    participant O as "OpenAI SDK"
    participant DB as "PostgreSQL + pgvector"

    U->>F: POST /api/sessions/:id/turns (用户消息)
    F->>L: 启动 Turn (绑定 AbortSignal)
    L->>M: prefetchAll(cleanQuery, sessionId)
    M->>DB: 预热缓存或 pgvector HNSW 检索 (受熔断门控保护)
    M-->>L: 返回 <memory-context> 围栏块 (拼入本轮 User 消息)
    L->>C: 零 LLM 工具剪枝 + 判断是否触发完整压缩
    alt 达到压缩阈值
        C->>O: 辅助模型生成增量结构化摘要 (截断与拒答校验)
        C->>DB: 保存检查点并重建冻结 System Prompt
    end

    loop 常规预算内 (IterationBudget > 0)
        L->>O: 流式请求 (冻结 System Prompt + 历史 + Tools)
        O-->>L: 流式分片
        L->>U: 经 StreamingContextScrubber 清洗后推送 SSE delta
        alt 模型返回 tool_calls
            L->>T: 分发工具调用 (先做 Zod 参数校验)
            alt 命中高危操作且未开启完全访问权限
                T->>DB: 写入 pending 审批单
                T-->>U: SSE 推送 approval_required 卡片
                U->>F: POST /api/approvals/:id (批准或拒绝)
            end
            T->>DB: 记录工具结果与耗时
            T-->>L: 回写 role="tool" 消息
        else 模型返回最终文本
            L->>DB: 保存最终回复与 Trace 事件
            L-->>U: SSE 推送 turn_done 并关闭流
        end
    end

    Note over L,DB: 若非用户中断，后台串行异步执行
    L-->>M: syncAll() + queuePrefetchAll()
    M->>M: 出口密钥脱敏 (含二次擦除)
    M->>O: 辅助模型抽取离散事实 + 生成 Embedding
    M->>DB: 写入 external_memories 并更新冲突旧条目
```

---

## 3. 技术选型与组件清单

### 3.1 后端组件（Node.js 22 LTS + TypeScript 5 ESM）

| 分类 | 组件 | 核心职责 |
| --- | --- | --- |
| Web 框架与日志 | `fastify`、`@fastify/cors`、`pino` | HTTP 路由、SSE 流式推送、`onReady` 启动调度器、`onClose` 排空后台异步记忆队列与回收沙箱、结构化日志按 `sessionId`/`turnId` 关联 |
| 入口校验与类型同源 | `zod`、`fastify-type-provider-zod` | HTTP 入口、工具入参、环境配置、评测用例统一单次入口校验，并自动推导 TypeScript 类型 |
| 模型调用客户端 | `openai` | 直接调用标准 Chat Completions 流式接口、Function Calling 与 Embeddings 接口，兼容 OpenAI、DeepSeek、Qwen、OpenRouter 与本地 Ollama |
| 数据库与 ORM | SQLite（WAL + FTS5）、`drizzle-orm` | 单文件数据库统一承载全部 12 张逻辑表、FTS5 双索引全文检索（常规分词 + CJK `trigram`）、384 维向量 BLOB 存储、定时任务原子抢占与 Trace 存储 |
| 预算与调度解析 | `js-tiktoken`、`cron-parser` | 请求前 Token 预算估算（响应后按模型 `usage` 校准）、Cron 与间隔时间表达式解析及积压快进计算 |
| 执行环境与沙箱 | `node:child_process`、`dockerode` | 实现 `LocalEnvironment` 受限目录子进程与 `DockerEnvironment` 按会话隔离容器 |
| 进程内缓存 | `lru-cache` | 缓存会话级冻结 `System Prompt` 与外部记忆轮后预热结果 |
| 测试与代码检查 | `vitest`、`tsx`、`biome` | 面向真实实现的单元测试、离线回归评测执行与 TypeScript 代码规范检查 |

### 3.2 前端组件（React 19 + TypeScript + Vite）

| 分类 | 组件 | 核心职责 |
| --- | --- | --- |
| 应用构建 | `react`、`vite`、`typescript`、`react-router-dom` | 单页应用路由与模块划分（对话工作台、记忆与技能中心、定时任务看板、评测与轨迹面板） |
| 样式与组件 | `tailwindcss`、`lucide-react` | 响应式布局、高密度数据仪表盘与图标体系 |
| 内容渲染 | `react-markdown`、`remark-gfm`、`shiki`（或 `rehype-highlight`） | Markdown 正文、代码语法高亮、Diff 补丁与结构化检查点渲染 |
| 数据与流式通信 | `@tanstack/react-query` + 原生 `fetch` 流式读取器 | REST 数据缓存与刷新、支持 `POST` 请求体与 `AbortController` 取消的 SSE 事件流消费 |

---

## 4. 数据库逻辑表设计

所有数据表遵循逻辑外键设计，不建物理外键、不使用连表查询（关联查询先查主键 ID 集合再执行一次批量查询）；普通只读列表与详情查询不包显式事务；严禁在数据库事务内调用模型或外部 HTTP 接口。

### 4.1 `system_prompts`（冻结系统提示词去重表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `hash` | `varchar(64)` PK | 冻结提示词正文的 SHA-256 哈希值 |
| `prompt` | `text` | 完整的三层组装系统提示词原文，多会话按哈希复用去重 |
| `char_count` | `integer` | 提示词字符总数 |
| `created_at` | `timestamptz` | 首次写入时间 |

### 4.2 `sessions`（会话主表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 会话唯一标识 |
| `user_id` | `varchar(64)` INDEX | 所属用户逻辑外键 |
| `lineage_root_id` | `varchar(64)` INDEX | 会话血缘根 ID，用于压缩轮转与分支后保持原始诞生时间稳定 |
| `parent_session_id` | `varchar(64)` | 上游父会话逻辑外键（用于分支、压缩轮转或子任务溯源） |
| `source` | `varchar(24)` | 来源标识：`web`、`cron`、`subagent`、`eval`，检索时用于降权或过滤 |
| `title` | `varchar(128)` | 首轮对话后由辅助模型异步生成的简短会话标题 |
| `workspace_path` | `varchar(512)` | 当前会话绑定的受控工作区目录路径 |
| `permission_mode` | `text` | 会话模式：`ask`（询问模式）、`plan`（计划模式）、`normal`（默认正常模式，高风险工具审批）或 `full_access`（完全访问免审批） |
| `system_prompt_hash` | `varchar(64)` | 指向 `system_prompts.hash` 的逻辑外键，标志当前冻结前缀 |
| `compression_count` | `integer` | 累计触发完整上下文压缩的次数 |
| `compression_cooldown_until` | `timestamptz` | 摘要失败后的自动压缩冷却截止时间 |
| `total_input_tokens` | `integer` | 累计输入 Token 总数 |
| `total_output_tokens` | `integer` | 累计输出 Token 总数 |
| `total_cached_tokens` | `integer` | 累计命中上游 Prompt Prefix Cache 的 Token 总数 |
| `created_at` / `updated_at` | `timestamptz` | 创建时间与最近活跃时间 |

### 4.3 `messages`（会话消息与全文检索表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 消息唯一标识 |
| `session_id` | `varchar(64)` INDEX | 所属会话逻辑外键 |
| `turn_id` | `varchar(64)` INDEX | 所属单轮请求逻辑外键 |
| `seq` | `integer` | 会话内严格递增消息序号（联合唯一索引 `(session_id, seq)`） |
| `role` | `varchar(16)` | 角色：`user`、`assistant`、`tool` |
| `content` | `text` | 消息正文（或工具剪枝后的单行摘要桩）；建 `pg_trgm` GIN 索引支持中文与代码子串检索 |
| `search_tsv` | `tsvector` | 英文分词全文检索列（`role='tool'` 仅截取前 8192 字符建索引，防止超大日志膨胀），建 GIN 索引 |
| `tool_name` | `varchar(64)` | `tool` 角色对应的工具名称 |
| `tool_call_id` | `varchar(64)` | 关联 `assistant.tool_calls` 中的调用 ID |
| `tool_calls_json` | `jsonb` | `assistant` 发出的工具调用数组 |
| `pruned_archive_id` | `varchar(64)` | 工具输出剪枝前完整原文在 `pruned_tool_archives` 中的逻辑外键 |
| `is_compacted` | `boolean` | 标记该消息是否已被上下文压缩检查点折叠 |
| `is_checkpoint` | `boolean` | 标记该消息是否为上下文压缩生成的结构化摘要检查点 |
| `created_at` | `timestamptz` | 写入时间 |

### 4.4 `pruned_tool_archives`（工具输出剪枝归档表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 归档唯一标识 |
| `session_id` | `varchar(64)` INDEX | 所属会话逻辑外键 |
| `message_id` | `varchar(64)` | 来源消息逻辑外键 |
| `tool_name` | `varchar(64)` | 工具名称 |
| `raw_output` | `text` | 剪枝前保存的完整工具输出原文，支持按需无损回查 |
| `char_count` | `integer` | 原始字符长度 |
| `created_at` | `timestamptz` | 归档时间 |

### 4.5 `memory_entries`（Layer 1 精选长期记忆表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 条目唯一标识 |
| `user_id` | `varchar(64)` INDEX | 所属用户逻辑外键 |
| `target` | `varchar(16)` | 存储分区：`memory`（项目与环境事实，默认总上限 2200 字符）或 `user`（用户画像与习惯，默认总上限 1375 字符） |
| `content` | `text` | 陈述式事实正文（写入前通过严格提示词注入扫描） |
| `char_length` | `integer` | 按 Unicode 码点（`Array.from(text).length`）计算的字符长度 |
| `source_session_id` | `varchar(64)` | 写入来源会话逻辑外键 |
| `created_at` / `updated_at` | `timestamptz` | 创建与更新时间 |

### 4.6 `external_memories`（Layer 3 `pgvector` 语义记忆表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 语义事实唯一标识 |
| `user_id` | `varchar(64)` INDEX | 所属用户逻辑外键，检索时按用户隔离过滤 |
| `session_id` | `varchar(64)` | 提取来源会话逻辑外键 |
| `fact_text` | `text` | 经辅助模型提炼与出口密钥脱敏后的离散事实文本 |
| `embedding` | `vector(384)` | 事实向量表示，建立 HNSW 索引（余弦距离 `vector_cosine_ops`） |
| `status` | `varchar(16)` | 条目状态：`active`、`superseded`（已被新事实覆盖）、`deleted` |
| `superseded_by_id` | `varchar(64)` | 覆盖该旧事实的新条目逻辑外键，便于审计演进历史 |
| `created_at` / `updated_at` | `timestamptz` | 创建与更新时间 |

### 4.7 `todos`（会话级待办任务表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 待办项唯一标识 |
| `session_id` | `varchar(64)` INDEX | 所属会话逻辑外键 |
| `item_key` | `varchar(64)` | 模型分配的稳定任务键（联合唯一索引 `(session_id, item_key)`，支撑 `merge: true` 增量更新） |
| `content` | `varchar(512)` | 任务描述 |
| `status` | `varchar(24)` | 状态：`pending`、`in_progress`、`completed`、`cancelled` |
| `sort_order` | `integer` | 显示顺序 |
| `updated_at` | `timestamptz` | 最近更新时间 |

### 4.8 `tool_approvals`（分级人工审批记录表）
| 字段名 | 类型 | 业务说明 |
| --- | --- | --- |
| `id` | `varchar(64)` PK | 审批请求唯一标识 |
| `session_id` | `varchar(64)` INDEX | 所属会话逻辑外键 |
| `turn_id` | `varchar(64)` INDEX | 所属单轮请求逻辑外键 |
| `tool_call_id` | `varchar(64)` | 触发审批的工具调用 ID |
| `tool_name` | `varchar(64)` | 工具名称（如 `terminal`、`write_file`、`delete_file`、`cronjob_manage`） |
| `arguments_json` | `jsonb` | 待审批的工具原始参数 |
| `risk_level` | `varchar(16)` | 风险分级：`medium`、`high` |
| `status` | `varchar(16)` | 审批状态：`pending`、`approved`、`rejected`、`expired` |
| `decision_note` | `text` | 用户拒绝或附带的审批说明 |
| `created_at` / `resolved_at` | `timestamptz` | 发起与处理时间 |

### 4.9 `cron_jobs` 与 `cron_runs`（对话式定时任务与执行日志表）
| 表与字段 | 类型 | 业务说明 |
| --- | --- | --- |
| `cron_jobs.id` | `text` PK | 定时任务唯一标识 |
| `cron_jobs.user_id` | `text` INDEX | 所属用户逻辑外键 |
| `cron_jobs.session_id` | `text` | 该定时任务绑定的专属对话会话逻辑外键 |
| `cron_jobs.workspace_path` | `text` | 该定时任务绑定的本地目录路径 |
| `cron_jobs.name` | `text` | 任务名称 |
| `cron_jobs.schedule_type` / `schedule_expr` | `text` | 调度类型（`cron` / `interval` / `once`）与时间表达式 |
| `cron_jobs.prompt` | `text` | 通过双级安全扫描的定时对话提示词 |
| `cron_jobs.allow_side_effects` | `integer` | 无人值守触发时是否允许写入文件与执行命令（默认 `0` 只读安全） |
| `cron_jobs.skill_name` | `text` | 可选技能名称，定时运行时读取该技能的正文 |
| `cron_jobs.context_from_job_id` | `text` | 可选前序定时任务逻辑外键，用于注入上一次关联任务输出 |
| `cron_jobs.enabled` / `max_repeats` / `run_count` | `integer` | 启停标志、重复上限与已执行次数 |
| `cron_jobs.next_run_at` | `text` INDEX | 下次到期 ISO UTC 时间，供调度器单条条件 `UPDATE` 原子抢占 |
| `cron_runs.id` / `job_id` / `session_id` | `text` | 运行记录主键、任务逻辑外键、绑定会话逻辑外键 |
| `cron_runs.status` / `output_summary` / `error_message` / `duration_ms` | `text` / `integer` | 执行状态（`running` / `succeeded` / `failed` / `timed_out`）、输出摘要、错误信息与耗时 |

### 4.10 `trace_events` 与 `eval_runs`（轨迹证据与离线评测表）
| 表与字段 | 类型 | 业务说明 |
| --- | --- | --- |
| `trace_events.id` / `session_id` / `turn_id` | `varchar(64)` | 事件主键、会话与单轮逻辑外键 |
| `trace_events.seq` / `kind` | `integer` / `varchar(32)` | 事件序号与类别：`model_request`、`tool_call`、`tool_result`、`approval`、`memory_prefetch`、`context_pruned`、`context_compressed`、`turn_finished` |
| `trace_events.payload_json` | `jsonb` | 请求前缀指纹、Token/缓存账单、工具入参耗时、压缩前后 Token 数、退出原因 |
| `eval_runs.id` / `dataset_name` / `config_snapshot_json` | `varchar` / `jsonb` | 评测批次主键、数据集名称、本次模型/Prompt/压缩策略快照 |
| `eval_runs.results_json` / `summary_json` / `created_at` | `jsonb` / `timestamptz` | 逐用例检查证据（含失败事件序号）与聚合得分（通过率、工具准确率、平均步数、缓存命中率、压缩问答保真度） |

---

## 5. 后端 7 大核心模块详细功能规格

### 5.1 模块一：Agent Core 与流式主循环（`backend/src/core/`）
- **`ConversationLoop`（`agent-loop.ts`）**：
  - 接收标准化的 `TurnInput`（`sessionId`、`userText`、`maxIterations`、`signal: AbortSignal`），驱动“准备上下文 → 迭代请求模型 → 流式聚合参数 → 工具分发回写 → 最终收尾”的完整 ReAct 主循环。
  - 每次模型请求必须完整保留包含 `tool_calls` 的 `assistant` 消息以及对应 `tool_call_id` 的 `tool` 消息。
- **`IterationBudget`（`iteration-budget.ts`）**：
  - 提供 `consume()`、`refund()`、`used`、`remaining`；API 网络重试不扣减常规步数，常规步数耗尽时启动一次 `_budgetGraceCall`（清空 `tools` 列表，要求模型基于已有观察输出最终结论）。
  - 明确枚举退出原因：`completed`、`budget_exhausted`、`cancelled`、`failed`，完整写入 Trace。
- **`ModelClient`（`model-client.ts`）**：
  - 封装官方 `openai` SDK，支持三套独立配置的模型路由（主推理模型、低成本辅助摘要/事实抽取模型、Embedding 向量模型）以及备用故障转移路由。
  - 实现流式文本分片与 `tool_calls` 增量参数按 `index` 聚合、瞬时限流与 5xx 指数退避重试、上下文超长异常自动回调触发紧急压缩后重试。
  - 首轮正常对话完成后，后台异步调用辅助模型生成 3~7 词的会话标题写入 `sessions.title`。
- **SSE 事件流协议**：
  - 向前端推送标准事件类型：`turn_start`、`memory_recalled`、`context_pruned`、`context_compressed`、`text_delta`、`tool_start`、`approval_required`、`approval_resolved`、`tool_end`、`usage_update`、`turn_done`、`turn_error`。

### 5.2 模块二：上下文工程与两阶段压缩（`backend/src/context/`）
- **三层冻结 `SystemPromptBuilder`（`prompt-builder.ts`）**：
  - 按 `stable`（基础身份、精简回复准则、行动优先、真实产物收口、并行工具调用指引）→ `context`（工作区信息、经超时保护与提示词注入扫描且按头 70% 尾 20% 截断的项目说明文件 `AGENTS.md` / `SOUL.md`）→ `volatile`（Skills 索引、Layer 1 记忆快照、Layer 3 静态指引、会话血缘起始日期行）三层拼装。
  - 计算 SHA-256 指纹写入 `system_prompts` 表并缓存于内存 LRU，仅在新建会话或上下文压缩事件时调用 `invalidateSystemPrompt()` 重建。
- **阶段一：零 LLM 工具输出剪枝（`tool-pruner.ts`）**：
  - 在不触发任何辅助模型调用的前提下，清理历史轮次中体积超过阈值的工具输出（如长终端日志、大文件正文）。
  - 严格通过 `turnStartIndex` 保护当前活跃轮次的全部工具输出；剪枝前先把完整原文写入 `pruned_tool_archives` 表，写入成功后才将消息替换为带归档 ID 的单行摘要桩（`terminal` 桩保留命令、退出码、输出行数及非零退出末行报错）；写盘失败则保留原消息不动。
- **阶段二：增量结构化压缩（`compressor.ts`）**：
  - 结合 `js-tiktoken` 预估与真实响应 `usage.prompt_tokens` 触发压缩（默认窗口 75%）。
  - **三段划分**：保护 Head（开头锚定消息）与按 Token 预算计算的 Tail（窗口 2.5%，受下限 10K / 上限 25K 与触发阈值 50% 约束），切分点通过 `alignCutBoundary()` 向左调整至安全边界，绝不切断成对的 `assistant(tool_calls)` 与 `tool` 消息。
  - **两套分离提示词**：辅助模型摘要提示词要求沿用用户语言、屏蔽所有密钥为 `[REDACTED]`、按固定检查点骨架输出（`Goal`、`Constraints`、`Completed Actions`、`Active State`、`Key Decisions`、`Open Questions`、`Relevant Files`），二次压缩携带旧检查点做增量合并；塞回主对话时用 `SUMMARY_PREFIX` 与 `SUMMARY_END_MARKER` 包裹声明仅供背景参考。
  - **结果验收与降级**：拒收 `finish_reason === "length"` 的截断输出与拒答内容，并设置冷却期。遇到鉴权、配额或连接失败时也进入冷却期。摘要请求超时后，如果配置了备用助手模型，则尝试一次备用请求。可用路由均超时时生成确定性本地摘要，能够减少 Token 才保存。检查点覆盖 `skill_view` 内容时提示重新读取技能。

### 5.3 模块三：四层记忆与技能体系（`backend/src/memory/`）
- **Layer 1 内置精选存储（`memory-store.ts`）**：
  - 维护 `memory`（默认 2200 字符）与 `user`（默认 1375 字符）两个分区，按 Unicode 码点严格计算字符容量（含条目分隔符）。
  - 提供 `memory` 工具批量原子接口 `operations: Array<{ action: "add" | "patch" | "remove", ... }>`：写入前执行严格提示词注入扫描；`patch` / `remove` 支持整条精确匹配、子串匹配、标点空白折叠容错匹配，未命中时返回词重合度最高的 3 条候选；编辑结果写入数据库并通过工具返回值即时通知本轮模型，不改写当前会话冻结的 `System Prompt`。
- **Layer 2 会话原文检索（`tools/session-search-tool.ts`）**：
  - 基于 SQLite FTS5 双虚拟表（常规分词 `messages_fts` 与 CJK 三元组 `messages_fts_trigram`）结合短词 `LIKE` 兜底，支持中英文、代码子串及短词检索（`role='tool'` 截取前 8192 字符建索引）。
  - 支持五种形态：`DISCOVERY`（跨会话搜索，按血缘去重，隐藏 `subagent`/`eval` 来源，对 `cron` 来源降权防召回淹没）、`SEARCH-IN-SESSION`（会话内检索）、`SCROLL`（围绕锚点消息拉取前后窗口）、`READ`（读头尾与单条 2000 字符截断）、`BROWSE`（浏览近期会话）。
- **Layer 3 语义记忆层（`memory-provider.ts`、`memory-manager.ts`、`providers/sqlite-vector-provider.ts`、`scrubber.ts`、`redactor.ts`）**：
  - `MemoryProvider` 精简接口规范 + `SqliteVectorMemoryProvider` 实现（轮后由辅助模型抽取离散事实，生成 384 维向量以二进制 BLOB 写入 `external_memories`，在进程内按用户隔离过滤并计算精确余弦相似度决策新增或标记旧条目 `superseded`）。
  - `MemoryManager` 统一编排：单外部供应商约束、`isTrivialPrompt()` 短路跳过无语义确认词、`<memory-context>` 围栏注入本轮 `user` 消息并按节去重、`StreamingContextScrubber` 状态机拦截跨分片泄露标签、`redactForProvider()` 出口脱敏与学习式二次擦除、按 `sessionId` 串行异步 Promise 队列（中断轮次跳过写入，进程退出最多排空 5 秒）、`StuckCallGate` 超时熔断器（连续 4 次超时熔断，每 60 秒半开探测 1 次，在途并发上限 16）。
- **Layer 4 Skills 技能库（`tools/skill-tool.ts`）**：
  - 扫描本地技能目录中带 YAML 元信息的 `SKILL.md`，在 `System Prompt` 仅注入精简名称与一句话描述，执行时模型通过 `skill_view(name)` 按需加载完整流程，并支持通过 `skill_manage` 沉淀或修补技能文档。

### 5.4 模块四：工具注册表与分级人工审批（`backend/src/tools/`）
- **`ToolRegistry`（`registry.ts`）**：
  - 集中管理全部工具的 OpenAI Function Calling Schema、Zod 参数校验、风险级别标识、串并发执行策略与执行耗时统计。
  - 同一轮模型返回多个互不依赖的只读工具时通过 `Promise.all` 并发执行；涉及写操作或终端命令按序执行并进入审批检查。
- **分级审批网关（`approval-gate.ts`）**：
  - **自动放行（只读类）**：`read_file`、`search_files`、`list_dir`、`todo_list`、`session_search`、`skill_view`、`memory_search`、`web_search`、`web_fetch`。
  - **暂停待审批（副作用类）**：`write_file`、`patch_file`、`delete_file`、`terminal`（受控操作）、`cronjob_manage`（写动作）、`skill_manage`。
  - 当会话 `permission_mode === "normal"` 时，命中副作用工具立即创建 `tool_approvals` 挂起记录，通过 SSE 推送审批卡片并阻塞等待 `Promise` 决议（用户可点击批准、拒绝附理由、或一键切换本会话为 `full_access` 免确认模式）；`ask` 询问模式仅开放只读查询类工具，`plan` 计划模式仅开放只读查询类工具与 `todo_list`；客户端断开或超过审批等待上限自动转为 `expired` 并以结构化拒绝结果回传模型。

### 5.5 模块五：双后端执行环境与容器沙箱（`backend/src/tools/env/`）
- **统一接口 `ExecutionEnvironment`**：定义 `initialize()`、`execute(command, opts)`、`cleanup()`。
- **`LocalEnvironment`（`local.ts`）**：
  - 全部文件工具与命令严格限制在会话绑定的 `workspacePath` 内（先 `realpath` 解析符号链接再校验路径前缀）。
  - 终端支持 `pwd`、`cd` 与文件行数统计。会话在内存中保留 `cwd`；文件统计调用固定程序，超时按进程组终止，每 10 秒回调一次存活心跳。
- **`DockerEnvironment`（`docker.ts`）**：
  - 通过 `dockerode` 按会话懒创建 1 个安全加固容器（`CapDrop: ["ALL"]`、`SecurityOpt: ["no-new-privileges:true"]`、CPU/内存/PID 上限、仅将工作区卷挂载至 `/workspace`）。
  - 容器使用只读工作区挂载与隔离网络，文件行数统计通过容器内固定程序执行。会话关闭或空闲超时后回收容器。
  - 区分“命令非零退出码（正常业务结果）”与“Docker 守护进程断连（`EnvironmentConnectionError`，不缓存坏实例）”。

### 5.6 模块六：对话式定时任务调度与安全防线（`backend/src/cron/`）
- **`CronScheduler`（`scheduler.ts`）**：
  - 在 Fastify `onReady` 启动 60 秒周期 Ticker，`onClose` 停止派发并等待当前短任务退出。
  - 通过单条 SQLite 条件原子更新抢占到期任务并先行推进 `next_run_at`（支持 `cron-parser` 计算下一次触发时间与停机积压快进），保障 At-Most-Once 语义。
  - 每个定时任务绑定一条 `source='cron'` 的专属对话会话（默认继承选定工作区目录），每次触发直接在该绑定会话上追加一轮真实对话，用户点开即可继续追聊；默认只读安全运行，勾选 `allowSideEffects` 后允许在绑定目录内自动写入与执行命令，但始终禁用 `cronjob_manage` 防止自繁殖。
- **单工具压缩与双级提示词安全扫描（`cron-tool.ts`、`prompt-scan.ts`）**：
  - 对模型仅暴露单一动作导向工具 `cronjob_manage(action: "create" | "list" | "pause" | "resume" | "update" | "remove" | "run_now")`，避免多工具挤压每轮 Schema 预算。
  - 用户原始定时提示词走严格扫描（拦截提示词注入、读取 `.env`/私钥、凭据外传 `curl`/`wget` 命令及隐形零宽 Unicode，同时精准放行合法 Emoji ZWJ 序列）；拼装已审核 Skill 正文后走宽松注入指令扫描防止文档示例误杀。

### 5.7 模块七：轨迹证据、离线评测与单元测试（`backend/src/eval/`）
- **`TraceRecorder`（`core/trace-recorder.ts`）**：在主循环各关键节点异步批量写入 `trace_events`，支持导出单轮或整会话 JSONL 供离线重放。
- **离线评测引擎（`runner.ts`、`scorers.ts`）**：
  - **确定性不变量评分（零模型费用）**：对已录制 Trace 断言 `assistant(tool_calls)` 与 `tool` 消息严格配对、必填工具出现、禁用工具零出现、常规请求次数不超预算、宽限收尾时工具已清空、同一稳定区段内 `system_prompt_hash` 字节一致、退出原因与实际交付一致。
  - **LLM-as-a-Judge 语义评分**：按用例可选启用独立裁判模型，记录裁判模型版本与评分提示词，评估回答完整性与事实依据。
- **上下文压缩保真度基准（`compaction-eval.ts`）**：基于长对话样本自动生成事实核查题，对比不同压缩阈值与摘要策略在压缩前后的问答准确率与 Token 压缩比。
- **Vitest 单元测试矩阵（`backend/tests/`）**：直接面向真实实现测试 `IterationBudget` 退款与宽限、`alignCutBoundary` 与压缩拒收截断、`MemoryStore` 容量上限与容错匹配、`StreamingContextScrubber` 跨分片清洗、`redactForProvider` 二次擦除、`StuckCallGate` 熔断半开恢复、`CronPromptScanner` 注入与 Emoji ZWJ 放行。

---

## 6. 前后端接口规范总览

| 分组 | 方法与路径 | 说明 |
| --- | --- | --- |
| 会话与对话 | `POST /api/sessions`、`GET /api/sessions`、`PATCH /api/sessions/:id`、`DELETE /api/sessions/:id` | 创建会话（指定工作区与权限模式）、列表查询、切换 `tiered`/`full_access` 权限模式、删除与回收沙箱 |
| 流式交互 | `POST /api/sessions/:id/turns`（SSE）、`POST /api/sessions/:id/abort` | 发起单轮对话并消费 SSE 事件流；主动触发 `AbortSignal` 中断正在执行的循环 |
| 历史与归档 | `GET /api/sessions/:id/messages`、`GET /api/archives/:archiveId` | 读取会话消息与检查点；按需查看工具剪枝前的完整原始输出 |
| 人工审批 | `GET /api/sessions/:id/approvals`、`POST /api/approvals/:id/resolve` | 查询待处理审批单；提交批准、拒绝或切换会话免确认开关 |
| 记忆管理 | `GET /api/memory/builtin`、`POST /api/memory/builtin/mutate`、`GET /api/memory/external`、`DELETE /api/memory/external/:id` | 查看与编辑 Layer 1 事实条目及字符占比；检索、审计或删除 Layer 3 `pgvector` 语义记忆 |
| 技能与工作区 | `GET /api/skills`、`GET /api/skills/:name`、`GET /api/sessions/:id/files`、`GET /api/sessions/:id/todos` | 浏览技能列表与正文；浏览会话工作区文件树与预览内容；读取当前会话待办清单 |
| 定时任务 | `GET/POST/PATCH/DELETE /api/cron/jobs`、`POST /api/cron/jobs/:id/run`、`GET /api/cron/jobs/:id/runs` | 定时任务全生命周期管理、立即触发与历史运行日志查询 |
| 评测与轨迹 | `GET /api/traces/:turnId`、`POST /api/eval/runs`、`GET /api/eval/runs`、`GET /api/eval/runs/:id` | 获取单轮完整 Trace 事件流；触发离线评测或压缩保真度基准；对比多批次评测报表 |

---

## 7. React + TypeScript 前端控制台功能规格

1. **对话工作台（`ChatWorkspace.tsx`）**
   - 左侧会话列表（展示异步生成标题、来源标签、工作区路径与权限模式切换开关）。
   - 中央流式对话流：支持实时停止按钮、Markdown 与代码高亮、可折叠工具调用卡片（入参、耗时、退出码、剪枝原文一键展开）、内联人工审批卡片（批准 / 拒绝并填理由 / 本会话开启完全访问权限）、上下文剪枝与结构化压缩检查点时间轴卡片。
   - 右侧状态栏：当前会话 Token 预算进度条、Prompt Prefix Cache 命中率实时统计（`cached_tokens / input_tokens`）、会话级 `todo_list` 进度清单、工作区文件浏览器。
2. **记忆与技能中心（`MemoryCenter.tsx`）**
   - Layer 1 分区视图：直观展示 `memory`（`X / 2200` 字符）与 `user`（`X / 1375` 字符）容量进度条，支持手动增删改，并可切换对比“当前会话冻结快照”与“数据库最新条目”的差异。
   - Layer 3 向量记忆视图：支持输入自然语言即时测试 `pgvector` HNSW Top-K 语义召回得分，查看事实状态演进（`active` / `superseded`）与熔断器健康状态。
   - Layer 4 技能视图：浏览、预览与编辑本地 `SKILL.md` 文档。
3. **定时任务看板（`CronManager.tsx`）**
   - 可视化表单创建与编辑 Cron / 固定间隔 / 单次定时任务（显示提示词安全扫描实时校验反馈）。
   - 支持一键暂停、恢复、手动触发，并展开查看每次运行的耗时、关联会话跳转与执行日志。
4. **评测与轨迹面板（`EvalDashboard.tsx`）**
   - 一键运行内置离线评测集或上下文压缩保真度基准测试。
   - 多批次对比表格与趋势图表：展示总通过率、工具选择准确率、平均步数、缓存命中率与 Token 消耗。
   - Trace 逐帧回放器：点击任意失败用例直接定位到具体 `turnId` 与失败事件序号，查看当次请求的完整消息、工具参数与退出原因。

---

## 8. 仓库目录与 Docker 编排规划

- `backend/`（Fastify + TypeScript 后端服务）
  - `src/core/`：`agent-loop.ts`、`iteration-budget.ts`、`model-client.ts`、`trace-recorder.ts`、`title-generator.ts`
  - `src/context/`：`prompt-builder.ts`、`context-files.ts`、`token-budget.ts`、`tool-pruner.ts`、`compressor.ts`
  - `src/memory/`：`memory-store.ts`、`memory-provider.ts`、`memory-manager.ts`、`scrubber.ts`、`redactor.ts`、`stuck-call-gate.ts`、`providers/pgvector-provider.ts`
  - `src/tools/`：`registry.ts`、`approval-gate.ts`、`file-tools.ts`、`terminal-tool.ts`、`todo-tool.ts`、`session-search-tool.ts`、`skill-tool.ts`、`web-tools.ts`、`env/types.ts`、`env/local.ts`、`env/docker.ts`、`env/manager.ts`
  - `src/cron/`：`scheduler.ts`、`prompt-scan.ts`、`cron-tool.ts`
  - `src/eval/`：`runner.ts`、`scorers.ts`、`compaction-eval.ts`、`datasets/`
  - `src/db/`：`client.ts`、`schema.ts`、`migrations/`
  - `src/routes/`：`sessions.ts`、`turns.ts`、`approvals.ts`、`memory.ts`、`skills.ts`、`cron.ts`、`eval.ts`
  - `tests/`：核心模块 Vitest 单元测试
- `frontend/`（React + TypeScript + Vite 前端控制台）
  - `src/pages/`：`ChatWorkspace.tsx`、`MemoryCenter.tsx`、`CronManager.tsx`、`EvalDashboard.tsx`
  - `src/components/`：流式消息、审批弹窗、工具与压缩卡片、Token 仪表盘、Trace 时间轴
  - `src/api/`：类型安全的 REST 与 SSE 流式客户端
- `docker/`
  - `docker-compose.yml`：编排 `backend`（Fastify，挂载本地 SQLite 数据卷、工作区与 Docker Socket 支撑容器沙箱）与 `frontend`（Nginx 托管静态构建产物并反向代理 `/api`）
  - `sandbox.Dockerfile`：面向 `DockerEnvironment` 的轻量非 root 沙箱基础镜像（预装 Node.js、Python、Git、常用命令行工具）
- `docs/`
  - `project-plan.md`：本完整架构与功能设计文档
