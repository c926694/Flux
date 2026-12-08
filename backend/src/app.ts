import cors from "@fastify/cors";
import Fastify, { type FastifyBaseLogger, type FastifyError } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { mkdir } from "node:fs/promises";
import pino from "pino";
import { loadConfig, type Config } from "./config.js";
import { SystemPromptBuilder } from "./context/prompt-builder.js";
import { ActiveTurns } from "./core/active-turns.js";
import { ConversationLoop, type ContextCompressor, type MemoryManager, type ToolRegistry } from "./core/agent-loop.js";
import { ModelClient } from "./core/model-client.js";
import { TitleGenerator } from "./core/title-generator.js";
import { createDatabase } from "./db/client.js";
import { migrate } from "./db/migrate.js";
import { ApiError } from "./errors.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerTraceRoutes } from "./routes/traces.js";
import { registerTurnRoutes } from "./routes/turns.js";

type RuntimeExtensions = {
  contextCompressor?: ContextCompressor;
  memoryManager?: MemoryManager;
  toolRegistry?: ToolRegistry;
};

export function createApp(config: Config = loadConfig(), extensions: RuntimeExtensions = {}) {
  const logger: FastifyBaseLogger = pino({ level: process.env.NODE_ENV === "test" ? "silent" : "info" });
  const app = Fastify({ loggerInstance: logger, return503OnClosing: true, forceCloseConnections: "idle", bodyLimit: 4_194_304 });
  const { client, db } = createDatabase(config.DATABASE_URL);
  const model = new ModelClient(config);
  const prompts = new SystemPromptBuilder(db, config.SKILLS_DIR);
  const titles = new TitleGenerator(db, model);
  const activeTurns = new ActiveTurns();
  const loop = new ConversationLoop({ db, model, prompts, titles, logger, contextWindow: config.LLM_CONTEXT_WINDOW, ...extensions });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(cors, { origin: /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/u,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"] });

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
    await migrate(client);
  });
  app.addHook("preClose", async () => { activeTurns.abortAll(); });
  app.addHook("onClose", async () => { await client.end({ timeout: 5 }); });

  app.get("/api/health", async (request, reply) => {
    const state = {
      model: config.LLM_MODEL,
      auxModel: config.AUX_LLM_MODEL ?? config.LLM_MODEL,
      contextWindow: config.LLM_CONTEXT_WINDOW,
      executionEnv: config.EXECUTION_ENV,
      memoryCircuitBreaker: { state: "closed", consecutiveTimeouts: 0, inFlight: 0 },
    };
    try {
      await client`SELECT 1`;
      return { status: "ok", database: "connected", ...state };
    } catch (error) {
      request.log.error({ err: error }, "数据库健康检查失败");
      return reply.code(503).send({ status: "error", database: "disconnected", ...state });
    }
  });

  registerSessionRoutes(app, { db, config, prompts, activeTurns });
  registerTurnRoutes(app, db, config.DEFAULT_USER_ID, loop, activeTurns);
  registerTraceRoutes(app, db, config.DEFAULT_USER_ID);
  return app;
}
