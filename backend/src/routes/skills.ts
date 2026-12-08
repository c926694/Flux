import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { skillBody, skillName, type SkillRegistry } from "../tools/skill-tool.js";

export function registerSkillRoutes(app: FastifyInstance, skills: SkillRegistry) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  const params = z.object({ name: skillName });
  routes.get("/api/skills", async () => ({ skills: await skills.list() }));
  routes.get("/api/skills/:name", { schema: { params } }, ({ params }) => skills.get(params.name));
  routes.put("/api/skills/:name", { schema: { params, body: skillBody } }, ({ params, body }) => skills.put(params.name, body));
  routes.delete("/api/skills/:name", { schema: { params } }, ({ params }) => skills.remove(params.name));
}
