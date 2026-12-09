import cors from "@fastify/cors";
import Fastify, { type FastifyBaseLogger, type FastifyError } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { mkdir } from "node:fs/promises";
import pino from "pino";
import { loadConfig, type Config } from "./config.js";
import { SystemPromptBuilder } from "./context/prompt-builder.js";
import { ConversationCompressor } from "./context/compressor.js";
import { ActiveTurns } from "./core/active-turns.js";
import { ConversationLoop, type ContextCompressor, type MemoryManager, type ToolRegistry } from "./core/agent-loop.js";
import { InternalTurns } from "./core/internal-turn.js";
import { ModelClient } from "./core/model-client.js";
import { ModelRegistry } from "./core/model-registry.js";
import { TitleGenerator } from "./core/title-generator.js";
import { CronScheduler } from "./cron/scheduler.js";
import { createDatabase } from "./db/client.js";
import { migrate } from "./db/migrate.js";
import { ApiError } from "./errors.js";
import { EvalRunner } from "./eval/runner.js";
import { SemanticMemoryManager } from "./memory/memory-manager.js";
import { MemoryStore } from "./memory/memory-store.js";
import { SQLiteVectorMemoryProvider } from "./memory/providers/sqlite-vector-provider.js";
import { registerApprovalRoutes } from "./routes/approvals.js";
import { registerCronRoutes } from "./routes/cron.js";
import { registerEvalRoutes } from "./routes/eval.js";
import { registerFilesystemRoutes } from "./routes/filesystem.js";
import { registerMemoryRoutes } from "./routes/memory.js";
import { registerModelRoutes } from "./routes/models.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerSkillRoutes } from "./routes/skills.js";
import { registerTraceRoutes } from "./routes/traces.js";
import { registerTurnRoutes } from "./routes/turns.js";
import { ApprovalGate } from "./tools/approval-gate.js";
import { EnvironmentManager } from "./tools/env/manager.js";
import { createToolRegistry } from "./tools/registry.js";
import { SkillRegistry } from "./tools/skill-tool.js";
import { registerCronTool } from "./tools/cron-tool.js";

type RuntimeExtensions = {
  contextCompressor?: ContextCompressor;
  memoryManager?: MemoryManager;
  toolRegistry?: ToolRegistry;
};

export function createApp(config: Config = loadConfig(), extensions: RuntimeExtensions = {}) {
  const logger: FastifyBaseLogger = pino({ level: process.env.NODE_ENV === "test" ? "silent" : "info" });
  const app = Fastify({ loggerInstance: logger, return503OnClosing: true, forceCloseConnections: "idle", bodyLimit: 4_194_304 });
  const { client, db } = createDatabase(config.SQLITE_DB_PATH);
  const registry = new ModelRegistry(db);
  const model = new ModelClient(registry);
  const prompts = new SystemPromptBuilder(db, config.SKILLS_DIR);
  const titles = new TitleGenerator(db, model);
  const activeTurns = new ActiveTurns();
  const memory = new MemoryStore(db);
  const semantic = new SemanticMemoryManager(new SQLiteVectorMemoryProvider(db, model, config), logger);
  const approvals = new ApprovalGate(db);
  const environments = new EnvironmentManager(config);
  const skills = new SkillRegistry(config.SKILLS_DIR);
  const searchProvider = config.BRAVE_SEARCH_API_KEY
    ? { name: "brave" as const, apiKey: config.BRAVE_SEARCH_API_KEY }
    : new URL(config.LLM_BASE_URL).origin === "https://api.deepseek.com"
      ? { name: "deepseek" as const, apiKey: config.LLM_API_KEY }
      : undefined;
  const toolRegistry = createToolRegistry({ db, memory, semantic, approvals, environments, skills, searchProvider });
  const loop = new ConversationLoop({ db, model, prompts, titles, logger,
    compressionRatio: config.CONTEXT_COMPRESSION_RATIO, contextCompressor: new ConversationCompressor(db, model, prompts),
    memoryManager: semantic, toolRegistry, ...extensions });
  const internal = new InternalTurns(db, prompts, loop, activeTurns, config.DEFAULT_WORKSPACE_PATH, config.DEFAULT_USER_ID);
  const scheduler = new CronScheduler(db, internal, config.DEFAULT_USER_ID, config.DEFAULT_WORKSPACE_PATH, logger, skills,
    (id) => environments.release(id));
  const evaluator = new EvalRunner(db, model, internal, config.DEFAULT_USER_ID);
  registerCronTool(toolRegistry, scheduler);

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(cors, { origin: /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/u,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"] });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({
    error: { code: "NOT_FOUND", message: "接口不存在", details: {} },
  }));
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (error.validation || (error.statusCode && error.statusCode >= 400 && error.statusCode < 500)) {
      return reply.code(error.statusCode ?? 400).send({
        error: { code: "VALIDATION_ERROR", message: error.message, details: error.validation ? { issues: error.validation } : {} },
      });
    }
    request.log.error({ err: error }, "请求处理失败");
    return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "请求处理失败", details: {} } });
  });

  app.addHook("onReady", async () => {
    await mkdir(config.DEFAULT_WORKSPACE_PATH, { recursive: true });
    migrate(client);
    registry.bootstrapFromEnv(config);
    await approvals.recoverPending(config.DEFAULT_USER_ID);
    await environments.cleanupOrphans();
    scheduler.start();
  });
  app.addHook("preClose", async () => { activeTurns.abortAll(); titles.stop(); });
  app.addHook("onClose", async () => {
    try {
      await scheduler.close();
      await Promise.all([semantic.drain(), environments.cleanup()]);
    }
    finally { client.close(); }
  });

  app.get("/api/health", async (request, reply) => {
    const state = {
      executionEnv: config.EXECUTION_ENV,
      memoryCircuitBreaker: semantic.status(),
    };
    try {
      const { profile } = registry.resolvePrimary();
      return { status: "ok", database: "connected", model: profile.modelId, auxModel: model.auxiliaryModel,
        contextWindow: profile.contextWindow, ...state };
    } catch (error) {
      request.log.error({ err: error }, "数据库健康检查失败");
      return reply.code(503).send({ status: "error", database: "disconnected", model: config.LLM_MODEL,
        auxModel: config.AUX_LLM_MODEL ?? config.LLM_MODEL, contextWindow: config.LLM_CONTEXT_WINDOW, ...state });
    }
  });

  registerSessionRoutes(app, { db, config, registry, prompts, activeTurns, releaseEnvironment: (id) => environments.release(id) });
  registerModelRoutes(app, registry, model);
  registerTurnRoutes(app, db, config.DEFAULT_USER_ID, loop, activeTurns);
  registerFilesystemRoutes(app);
  registerTraceRoutes(app, db, config.DEFAULT_USER_ID);
  registerApprovalRoutes(app, db, config.DEFAULT_USER_ID, approvals);
  registerMemoryRoutes(app, { db, userId: config.DEFAULT_USER_ID, prompts, memory, semantic });
  registerSkillRoutes(app, skills);
  registerCronRoutes(app, scheduler);
  registerEvalRoutes(app, evaluator);
  return app;
}
