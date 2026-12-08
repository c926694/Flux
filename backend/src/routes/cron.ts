import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { cronJobInput, cronJobPatch, type CronScheduler } from "../cron/scheduler.js";
import { sessionParams } from "./sessions.js";
import { skillName } from "../tools/skill-tool.js";

export function registerCronRoutes(app: FastifyInstance, scheduler: CronScheduler) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.get("/api/cron/jobs", async () => ({ jobs: await scheduler.list() }));
  routes.post("/api/cron/jobs", { schema: { body: cronJobInput } },
    async ({ body }, reply) => reply.code(201).send(await scheduler.add(body)));
  routes.patch("/api/cron/jobs/:id", { schema: { params: sessionParams, body: cronJobPatch } },
    ({ params, body }) => scheduler.patch(params.id, body));
  routes.delete("/api/cron/jobs/:id", { schema: { params: sessionParams } }, ({ params }) => scheduler.remove(params.id));
  routes.post("/api/cron/jobs/:id/run", { schema: { params: sessionParams } }, ({ params }) => scheduler.runNow(params.id));
  routes.get("/api/cron/jobs/:id/runs", { schema: { params: sessionParams } }, async ({ params }) => ({ runs: await scheduler.runs(params.id) }));
  routes.post("/api/cron/validate-prompt", { schema: { body: z.object({
    prompt: z.string().max(15000), strict: z.boolean().default(true), skillName: skillName.optional(),
  }) } }, ({ body }) => scheduler.validatePrompt(body.prompt, body.strict, body.skillName));
}
