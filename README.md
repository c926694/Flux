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
- **分级人工审批与双后端执行环境**：只读工具自动并发执行，写文件与终端命令支持会话级分级审批或切换完全访问模式；支持本地工作区与 Docker 容器沙箱隔离执行。
- **定时调度与离线评测**：60 秒 Ticker + PostgreSQL 原子抢占定时任务引擎（支持双级提示词安全扫描），以及全链路 Trace 录制、确定性不变量评测与上下文压缩保真度测试。

## 快速启动

1. 复制环境变量配置并填入模型密钥：
   ```bash
   cp .env.example .env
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
