import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { evalInput, type EvalRunner } from "../eval/runner.js";
import { sessionParams } from "./sessions.js";
import { withResponseSignal } from "./response-signal.js";

export function registerEvalRoutes(app: FastifyInstance, runner: EvalRunner) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.get("/api/eval/datasets", async () => ({ datasets: await runner.datasets() }));
  routes.get("/api/eval/runs", async () => ({ runs: await runner.list() }));
  routes.get("/api/eval/runs/:id", { schema: { params: sessionParams } }, ({ params }) => runner.read(params.id));
  routes.post("/api/eval/runs", { schema: { body: evalInput } },
    async ({ body }, reply) => {
      const result = await withResponseSignal(reply.raw, (signal) => runner.run(body, signal));
      return reply.code(201).send(result);
    });
}
