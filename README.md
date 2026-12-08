# Flux

Flux 是基于 TypeScript 构建的通用自主工作台 Agent 平台，采用 Fastify + OpenAI SDK 后端、React + TypeScript + Tailwind CSS 前端与 PostgreSQL 16（`pgvector` + `pg_trgm`）统一存储。

## 核心能力

- **受控多轮主循环**：基于官方 `openai` SDK 直接编写的流式 ReAct 引擎，支持 `IterationBudget` 迭代预算与宽限收尾、`AbortSignal` 全链路中断、备用路由与自动会话标题生成。
- **三层冻结提示词与两阶段上下文压缩**：会话级冻结 `System Prompt` 保护 Prompt Prefix Cache；零 LLM 工具输出剪枝（完整原文归档可按需回查）+ 增量结构化摘要检查点压缩。
- **四层记忆与技能体系**：
  - Layer 1 内置精选长期记忆（Unicode 字符配额、注入拦截、容错匹配）
  - Layer 2 PostgreSQL `tsvector` + `pg_trgm` 全文与中文子串会话检索
  - Layer 3 `pgvector` HNSW 语义事实记忆（围栏注入、流式标签清洗、出口密钥脱敏、串行异步队列与超时熔断器）
  - Layer 4 本地 `SKILL.md` 按需加载技能库
- **分级人工审批与双后端执行环境**：只读工具可并发执行，文件修改和受控终端操作走会话审批。本地执行与 Docker 执行均支持目录定位和文件行数统计。
- **定时调度与离线评测**：60 秒 Ticker + PostgreSQL 原子抢占定时任务引擎（支持双级提示词安全扫描），以及全链路 Trace 录制、确定性不变量评测与上下文压缩保真度测试。

## 快速启动

1. 复制环境变量配置并填入模型密钥：
   ```bash
   cp -n .env.example .env
   ```
2. 启动 PostgreSQL 16（含 `pgvector` 与 `pg_trgm`）：
   ```bash
   docker compose -f docker/docker-compose.yml up -d postgres
   ```
3. 安装并启动后端服务（默认端口 `3010`）：
   ```bash
   cd backend && npm install && npm run dev
   ```
4. 安装并启动前端控制台（默认端口 `5179`）：
   ```bash
   cd frontend && npm install && npm run dev
   ```

## 文档

- 完整架构与功能设计：[docs/project-plan.md](./docs/project-plan.md)
- 前后端 HTTP 与 SSE 接口规范：[docs/api-spec.md](./docs/api-spec.md)

## 运行配置

- Docker Compose 的前端端口为 `3020`，后端端口为 `3010`。从仓库根目录执行 `docker compose -f docker/docker-compose.yml up -d --build`，并用 `GET /api/health` 检查数据库连接。
- 会话目录须位于 `WORKSPACE_ACCESS_ROOT` 下。Docker Compose 使用容器内的 `/workspace-data`。使用 Docker 执行环境时，将 `DOCKER_WORKSPACE_HOST_ROOT` 设为对应的宿主机绝对目录，并构建 `docker/sandbox.Dockerfile` 指定的镜像。
- `terminal` 支持 `pwd`、`cd` 和 `count_lines`。定时任务的 `script` 模式接受工作区内的 JSON 操作文件，例如 `{"command":{"action":"count_lines","path":"notes.txt"}}`。Agent 定时任务使用只读工作区与会话工具，cron 表达式按 UTC 计算。
- Docker Compose 将仓库的 `.cache/operator-scripts` 以只读方式挂载到后端。准备镜像时运行 `docker build -f docker/sandbox.Dockerfile -t flux-sandbox:latest docker`。定时任务页面填写该目录中预先放置的 `.sh` 文件名。脚本在无网络、无工作区挂载的 Docker 容器中运行。直接运行后端时，可通过 `CRON_SCRIPT_DIR` 指定工作区范围之外的脚本目录。
- 本地 Embedding 模型首次使用时下载到 `.cache/huggingface`。可以配置兼容 OpenAI 的 Embeddings 服务。网页搜索可使用 `BRAVE_SEARCH_API_KEY`，主模型连接官方 DeepSeek 时也可使用已配置的 DeepSeek 密钥。
- `builtin-invariants` 使用已有会话轨迹。压缩评测和实时 Agent 评测会按选项调用模型。
- 模型裁判可通过 `EVAL_JUDGE_MODEL`、`EVAL_JUDGE_BASE_URL` 和 `EVAL_JUDGE_API_KEY` 独立配置。省略裁判模型时使用辅助模型。
