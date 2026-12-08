# Flux

Flux 是面向个人使用的全 TypeScript 自主工作台 Agent 平台，采用 Fastify + OpenAI SDK 后端、React + TypeScript + Tailwind CSS 现代极简双主题前端，以及零外部数据库依赖的单文件 SQLite 存储。

## 核心能力

- **单文件 SQLite 轻量存储**：本地默认写入 `./data/flux.db`（WAL 模式），零 PostgreSQL 容器依赖，启动自动迁移全部 12 张逻辑表（零物理外键、零 SQL `JOIN`）。
- **本机目录自由选择与双执行后端**：支持在界面中从用户主目录逐层选择任意本机项目文件夹，支持本机 `LocalEnvironment` 与可选 `DockerEnvironment` 沙箱执行，并提供分级人工审批与会话级完全访问模式。
- **受控多轮主循环与两阶段压缩**：三层冻结 `System Prompt` 保护上游 Prompt Prefix Cache；零模型消耗工具剪枝归档 + 增量结构化摘要检查点压缩。
- **四层记忆与技能体系**：
  - Layer 1 内置精选长期记忆（Unicode 字符配额、注入拦截、容错匹配）
  - Layer 2 SQLite 原生 FTS5 双索引（常规分词 + CJK `trigram` + 短词 `LIKE` 兜底）历史检索
  - Layer 3 384 维语义向量记忆（二进制 BLOB 存储 + 进程内余弦相似度排序 + 围栏注入、流式清洗、脱敏与超时熔断）
  - Layer 4 本地 `SKILL.md` 按需加载技能库
- **对话式定时任务与离线评测**：每个定时任务绑定一条专属对话会话（默认只读安全运行，可按任务单独开启写入与命令权限），到期自动推进一轮对话并支持随时打开继续追聊；配套全链路 Trace 录制与离线不变量 / 压缩保真度评测。

## 快速启动

1. 复制环境变量配置并填入模型密钥：
   ```bash
   cp .env.example .env
   ```
2. 安装并启动后端服务（默认端口 `3010`，首次启动自动创建 `./data/flux.db`）：
   ```bash
   cd backend && npm install && npm run dev
   ```
3. 安装并启动前端控制台（默认端口 `5179`）：
   ```bash
   cd frontend && npm install && npm run dev
   ```

## 文档

- 完整架构与功能设计：[docs/project-plan.md](./docs/project-plan.md)
- 前后端 HTTP 与 SSE 接口规范：[docs/api-spec.md](./docs/api-spec.md)
