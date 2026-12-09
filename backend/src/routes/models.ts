import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { ModelClient } from "../core/model-client.js";
import type { ModelRegistry } from "../core/model-registry.js";
import { ApiError } from "../errors.js";
import { sessionParams } from "./sessions.js";
import { withResponseSignal } from "./response-signal.js";

const label = z.string().trim().min(1).max(128);
const protocol = z.literal("openai");
const baseUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
}, "基础地址不能包含用户名、密码或片段");
const apiKey = z.string().trim().max(4096);
const modelId = z.string().trim().min(1).max(256);
const id = z.string().min(1).max(64);
const providerInput = z.object({ name: label, protocol, baseUrl, apiKey, enabled: z.boolean() });
const profileInput = z.object({
  name: label, modelId, contextWindow: z.number().int().positive(), maxOutputTokens: z.number().int().min(256).max(131072),
  enabled: z.boolean(), isDefaultPrimary: z.boolean(), isDefaultAuxiliary: z.boolean(), isDefaultFallback: z.boolean(),
  isDefaultJudge: z.boolean(),
});

export function registerModelRoutes(app: FastifyInstance, registry: ModelRegistry, model: ModelClient) {
  const routes = app.withTypeProvider<ZodTypeProvider>();
  routes.get("/api/models/providers", () => registry.listOverview());
  routes.post("/api/models/providers", { schema: { body: providerInput.partial().required({ name: true, baseUrl: true }) } },
    ({ body }, reply) => reply.code(201).send(registry.addProvider(body)));
  routes.patch("/api/models/providers/:id", { schema: { params: sessionParams,
    body: providerInput.partial().extend({ clearApiKey: z.boolean().optional() }) } },
  ({ params, body }) => registry.updateProvider(params.id, body));
  routes.delete("/api/models/providers/:id", { schema: { params: sessionParams } }, ({ params }) => registry.deleteProvider(params.id));
  routes.post("/api/models/providers/:id/discover", { schema: { params: sessionParams } }, async ({ params }, reply) => {
    const provider = registry.getProvider(params.id);
    const models = await withResponseSignal(reply.raw, (signal) => model.discoverModels(provider, signal));
    return { providerId: provider.id, models };
  });

  routes.post("/api/models/profiles", { schema: { body: profileInput.partial().required({ name: true, modelId: true })
    .extend({ providerId: id }) } }, ({ body }, reply) => reply.code(201).send(registry.addProfile(body)));
  routes.patch("/api/models/profiles/:id", { schema: { params: sessionParams, body: profileInput.partial() } },
    ({ params, body }) => registry.updateProfile(params.id, body));
  routes.delete("/api/models/profiles/:id", { schema: { params: sessionParams } }, ({ params }) => registry.deleteProfile(params.id));
  routes.post("/api/models/profiles/:id/test", { schema: { params: sessionParams } }, async ({ params }, reply) => {
    const { provider, profile } = registry.getProfileRoute(params.id);
    return withResponseSignal(reply.raw, (signal) => model.testModel({ ...provider, modelId: profile.modelId }, signal));
  });
  routes.post("/api/models/test", { schema: { body: z.object({
    protocol: protocol.default("openai"), baseUrl, apiKey: apiKey.optional(), modelId, providerId: id.optional(),
  }) } }, async ({ body }, reply) => {
    const provider = body.providerId ? registry.getProvider(body.providerId) : undefined;
    if (!body.apiKey && provider?.apiKey && new URL(body.baseUrl).origin !== new URL(provider.baseUrl).origin) {
      throw new ApiError(400, "VALIDATION_ERROR", "更改供应商地址的来源后，请填写新的 API Key");
    }
    return withResponseSignal(reply.raw, (signal) =>
      model.testModel({ ...body, apiKey: body.apiKey || provider?.apiKey || "" }, signal));
  });
}
