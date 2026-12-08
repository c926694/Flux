import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Database } from "../db/client.js";
import type { ApprovalGate } from "../tools/approval-gate.js";
import { requireSession, sessionParams } from "./sessions.js";

export function registerApprovalRoutes(app: FastifyInstance, db: Database, userId: string, gate: ApprovalGate) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.get("/api/sessions/:id/approvals", { schema: { params: sessionParams, querystring: z.object({
    status: z.enum(["pending", "approved", "rejected", "expired"]).optional(),
  }) } }, async ({ params, query }) => {
    await requireSession(db, params.id, userId);
    return { approvals: await gate.list(params.id, query.status) };
  });
  routes.post("/api/approvals/:id/resolve", { schema: { params: sessionParams, body: z.object({
    decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(2000).optional(), enableFullAccess: z.boolean().default(false),
  }) } }, ({ params, body }) => gate.resolve(params.id, userId, body));
}
