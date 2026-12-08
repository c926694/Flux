import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { ActiveTurns } from "../core/active-turns.js";
import type { ConversationLoop } from "../core/agent-loop.js";
import type { EmitTurnEvent } from "../core/events.js";
import type { Database } from "../db/client.js";
import { ApiError } from "../errors.js";
import { requireSession, sessionParams } from "./sessions.js";
import { workspaceRoot } from "./workspace.js";

const turnBody = z.object({
  content: z.string().max(1_000_000).refine((text) => text.trim().length > 0 && !text.includes("\0"), "消息必须包含有效正文"),
  maxIterations: z.number().int().min(1).max(128).default(16),
});

export function registerTurnRoutes(app: FastifyInstance, db: Database, userId: string, loop: ConversationLoop, activeTurns: ActiveTurns) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.post("/api/sessions/:id/turns", {
    schema: { params: sessionParams, body: turnBody },
  }, async (request, reply) => {
    const sessionId = request.params.id;
    const { turnId, controller } = activeTurns.start(sessionId);
    const { signal } = controller;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeTurns.release(sessionId);
    };
    const close = () => controller.abort();
    reply.raw.once("close", close);
    try {
      const session = await requireSession(db, sessionId, userId);
      if (await workspaceRoot(session.workspacePath) !== session.workspacePath) {
        throw new ApiError(400, "VALIDATION_ERROR", "工作区路径已经改变");
      }
      if (signal.aborted || reply.raw.destroyed) return reply;
      reply.hijack();
      const response = reply.raw;
      for (const [name, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) response.setHeader(name, value);
      }
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      });
      response.flushHeaders();

      const emit: EmitTurnEvent = (name, payload) => {
        if (name === "turn_done") release();
        if (!response.destroyed && !response.writableEnded) {
          response.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      };
      const heartbeat = setInterval(() => {
        if (!response.destroyed && !response.writableEnded) response.write(": heartbeat\n\n");
      }, 15_000);
      try {
        await loop.run({ sessionId, userText: request.body.content, maxIterations: request.body.maxIterations, signal }, session, turnId, emit);
      } catch (error) {
        request.log.error({ err: error, turnId, sessionId }, "流式对话收尾失败");
        if (!signal.aborted) emit("turn_error", { turnId, code: "INTERNAL_ERROR", message: "流式对话收尾失败" });
      } finally {
        clearInterval(heartbeat);
        if (!response.destroyed && !response.writableEnded) response.end();
      }
      return reply;
    } finally {
      reply.raw.removeListener("close", close);
      release();
    }
  });

  routes.post("/api/sessions/:id/abort", { schema: { params: sessionParams } }, async ({ params }) => {
    await requireSession(db, params.id, userId);
    return activeTurns.abort(params.id);
  });
}
