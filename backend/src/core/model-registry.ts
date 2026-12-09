import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import { modelProfiles, modelProviders, sessions } from "../db/schema.js";
import { ApiError } from "../errors.js";

export type ModelProvider = typeof modelProviders.$inferSelect;
export type ModelProfile = typeof modelProfiles.$inferSelect;
export type ResolvedModel = { provider: ModelProvider; profile: ModelProfile };
const roles = {
  primary: "isDefaultPrimary", auxiliary: "isDefaultAuxiliary", fallback: "isDefaultFallback", judge: "isDefaultJudge",
} as const;
type Role = keyof typeof roles;
type RoleFlag = (typeof roles)[Role];
type ProviderInput = Pick<typeof modelProviders.$inferInsert, "name" | "protocol" | "baseUrl" | "apiKey" | "enabled">;
type ProfileInput = Omit<typeof modelProfiles.$inferInsert, "id" | "createdAt" | "updatedAt">;
type Writer = Pick<Database, "update" | "delete">;

function providerDTO({ apiKey, ...provider }: ModelProvider, models: ModelProfile[]) {
  return { ...provider, hasApiKey: Boolean(apiKey), apiKeyMasked: apiKey.length > 12
    ? apiKey.slice(0, 7) + "..." + apiKey.slice(-4) : apiKey ? "••••" : "", models };
}

function primaryConflict() { return new ApiError(409, "CONFLICT", "请先将其他已启用模型设为默认主模型"); }

export class ModelRegistry {
  constructor(private readonly db: Database) {}

  bootstrapFromEnv(config: Config) {
    this.db.transaction((tx) => {
      if (tx.select({ id: modelProviders.id }).from(modelProviders).get()) return;
      const main = { modelId: config.LLM_MODEL, baseUrl: config.LLM_BASE_URL, apiKey: config.LLM_API_KEY };
      const assigned: [Role, typeof main][] = [["primary", main]];
      if (config.AUX_LLM_MODEL || config.AUX_LLM_BASE_URL || config.AUX_LLM_API_KEY) {
        assigned.push(["auxiliary", { modelId: config.AUX_LLM_MODEL ?? main.modelId,
          baseUrl: config.AUX_LLM_BASE_URL ?? main.baseUrl, apiKey: config.AUX_LLM_API_KEY ?? main.apiKey }]);
      }
      if (config.FALLBACK_LLM_MODEL) assigned.push(["fallback", { modelId: config.FALLBACK_LLM_MODEL,
        baseUrl: config.FALLBACK_LLM_BASE_URL ?? main.baseUrl, apiKey: config.FALLBACK_LLM_API_KEY ?? main.apiKey }]);
      if (config.EVAL_JUDGE_MODEL) assigned.push(["judge", { modelId: config.EVAL_JUDGE_MODEL,
        baseUrl: config.EVAL_JUDGE_BASE_URL ?? main.baseUrl, apiKey: config.EVAL_JUDGE_API_KEY ?? main.apiKey }]);

      const providers = new Map<string, string>();
      const profiles = new Map<string, ProfileInput & { id: string }>();
      for (const [role, { baseUrl, apiKey, modelId }] of assigned) {
        const route = JSON.stringify([baseUrl.replace(/\/+$/u, ""), apiKey]);
        let providerId = providers.get(route);
        if (!providerId) {
          providerId = randomUUID();
          tx.insert(modelProviders).values({ id: providerId, name: new URL(baseUrl).host, baseUrl, apiKey }).run();
          providers.set(route, providerId);
        }
        const key = JSON.stringify([providerId, modelId]);
        const profile = profiles.get(key) ?? { id: randomUUID(), providerId, modelId, name: modelId,
          contextWindow: config.LLM_CONTEXT_WINDOW, maxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS };
        profile[roles[role]] = true;
        profiles.set(key, profile);
      }
      tx.insert(modelProfiles).values([...profiles.values()]).run();
    }, { behavior: "immediate" });
  }

  listOverview() {
    const providers = this.db.select().from(modelProviders).orderBy(asc(modelProviders.name), asc(modelProviders.id)).all();
    const profiles = this.db.select().from(modelProfiles).orderBy(asc(modelProfiles.name), asc(modelProfiles.id)).all();
    const activeProviders = new Set(providers.filter(({ enabled }) => enabled).map(({ id }) => id));
    const enabled = profiles.filter((profile) => profile.enabled && activeProviders.has(profile.providerId));
    const primary = enabled.find((profile) => profile.isDefaultPrimary);
    const models = Map.groupBy(profiles, (profile) => profile.providerId);
    return { providers: providers.map((provider) => providerDTO(provider, models.get(provider.id) ?? [])), defaults: {
      primaryProfileId: primary?.id ?? null,
      auxiliaryProfileId: enabled.find((profile) => profile.isDefaultAuxiliary)?.id ?? primary?.id ?? null,
      fallbackProfileId: enabled.find((profile) => profile.isDefaultFallback)?.id ?? null,
      judgeProfileId: enabled.find((profile) => profile.isDefaultJudge)?.id ?? primary?.id ?? null,
    } };
  }

  // 一次批量读取显式绑定和默认配置，再读取涉及的供应商。
  resolvePrimaries(profileIds: readonly (string | null)[]) {
    const ids = [...new Set(profileIds.flatMap((id) => id === null ? [] : [id]))];
    const profiles = this.db.select().from(modelProfiles).where(and(eq(modelProfiles.enabled, true),
      or(eq(modelProfiles.isDefaultPrimary, true), ids.length ? inArray(modelProfiles.id, ids) : undefined))).all();
    const active = this.enabledRoutes(profiles);
    const primary = this.requirePrimary(active.find(({ profile }) => profile.isDefaultPrimary));
    const byId = new Map(active.map((route) => [route.profile.id, route]));
    return profileIds.map((id) => id === null ? primary : byId.get(id) ?? primary);
  }

  resolvePrimary(profileId?: string | null): ResolvedModel {
    return this.resolvePrimaries([profileId ?? null])[0]!;
  }

  resolveRole(role: "auxiliary" | "judge"): ResolvedModel;
  resolveRole(role: "fallback"): ResolvedModel | null;
  resolveRole(role: Exclude<Role, "primary">) {
    const profiles = this.db.select().from(modelProfiles).where(and(eq(modelProfiles.enabled, true),
      eq(modelProfiles[roles[role]], true))).all();
    return this.enabledRoutes(profiles)[0] ?? (role === "fallback" ? null : this.resolvePrimary());
  }

  validateSelection(id: string | null | undefined) {
    if (!id) return;
    const profile = this.db.select().from(modelProfiles).where(eq(modelProfiles.id, id)).all();
    if (!this.enabledRoutes(profile).length) throw new ApiError(400, "VALIDATION_ERROR", "请选择已启用的模型和供应商");
  }

  getProvider(id: string) {
    const row = this.db.select().from(modelProviders).where(eq(modelProviders.id, id)).get();
    if (!row) throw new ApiError(404, "NOT_FOUND", "模型供应商不存在");
    return row;
  }

  getProfileRoute(id: string): ResolvedModel {
    const profile = this.profile(id);
    return { profile, provider: this.getProvider(profile.providerId) };
  }

  addProvider(input: ProviderInput) {
    const row = this.db.insert(modelProviders).values({ ...input, id: randomUUID() }).returning().get()!;
    return providerDTO(row, []);
  }

  updateProvider(id: string, input: Partial<ProviderInput> & { clearApiKey?: boolean }) {
    return this.db.transaction(() => {
      const provider = this.getProvider(id);
      const profiles = this.providerProfiles(id);
      const { clearApiKey, apiKey, ...patch } = input;
      if (patch.enabled === false && profiles.some((profile) => profile.isDefaultPrimary)) throw primaryConflict();
      if (patch.enabled === false) {
        const bound = profiles.filter((profile) => profile.isDefaultAuxiliary || profile.isDefaultFallback || profile.isDefaultJudge);
        if (bound.length) this.db.update(modelProfiles).set({ isDefaultAuxiliary: false, isDefaultFallback: false, isDefaultJudge: false,
          updatedAt: new Date() }).where(inArray(modelProfiles.id, bound.map((profile) => profile.id))).run();
      }
      const row = this.db.update(modelProviders).set({ ...patch, apiKey: clearApiKey ? "" : apiKey || provider.apiKey,
        updatedAt: new Date() }).where(eq(modelProviders.id, id)).returning().get()!;
      return providerDTO(row, this.providerProfiles(id));
    }, { behavior: "immediate" });
  }

  deleteProvider(id: string) {
    return this.db.transaction((tx) => {
      this.getProvider(id);
      this.deleteProfiles(tx, this.providerProfiles(id));
      tx.delete(modelProviders).where(eq(modelProviders.id, id)).run();
      return { deleted: true, id };
    }, { behavior: "immediate" });
  }

  addProfile(input: ProfileInput) {
    return this.db.transaction((tx) => {
      const provider = this.getProvider(input.providerId);
      this.assignDefaults(tx, input, (input.enabled ?? true) && provider.enabled);
      return tx.insert(modelProfiles).values({ ...input, id: randomUUID() }).returning().get()!;
    }, { behavior: "immediate" });
  }

  updateProfile(id: string, patch: Partial<Omit<ProfileInput, "providerId">>) {
    return this.db.transaction((tx) => {
      const { profile, provider } = this.getProfileRoute(id);
      if (profile.isDefaultPrimary && (patch.enabled === false || patch.isDefaultPrimary === false)) throw primaryConflict();
      this.assignDefaults(tx, patch, (patch.enabled ?? profile.enabled) && provider.enabled);
      const disabledFlags = patch.enabled === false
        ? { isDefaultAuxiliary: false, isDefaultFallback: false, isDefaultJudge: false } : {};
      return tx.update(modelProfiles).set({ ...patch, ...disabledFlags, updatedAt: new Date() })
        .where(eq(modelProfiles.id, id)).returning().get()!;
    }, { behavior: "immediate" });
  }

  deleteProfile(id: string) {
    return this.db.transaction((tx) => {
      this.deleteProfiles(tx, [this.profile(id)]);
      return { deleted: true, id };
    }, { behavior: "immediate" });
  }

  private profile(id: string) {
    const row = this.db.select().from(modelProfiles).where(eq(modelProfiles.id, id)).get();
    if (!row) throw new ApiError(404, "NOT_FOUND", "模型配置不存在");
    return row;
  }

  private providerProfiles(id: string) {
    return this.db.select().from(modelProfiles).where(eq(modelProfiles.providerId, id))
      .orderBy(asc(modelProfiles.name), asc(modelProfiles.id)).all();
  }

  private enabledRoutes(profiles: ModelProfile[]) {
    const ids = [...new Set(profiles.map((profile) => profile.providerId))];
    if (!ids.length) return [];
    const providers = this.db.select().from(modelProviders)
      .where(and(eq(modelProviders.enabled, true), inArray(modelProviders.id, ids))).all();
    const byId = new Map(providers.map((provider) => [provider.id, provider]));
    return profiles.flatMap((profile) => {
      const provider = byId.get(profile.providerId);
      return provider && profile.enabled ? [{ profile, provider }] : [];
    });
  }

  private requirePrimary(route: ResolvedModel | undefined) {
    if (!route) throw new ApiError(503, "MODEL_UNAVAILABLE", "未设置可用的默认主模型");
    return route;
  }

  // 清除同角色旧标记与写入新标记由同一事务提交。
  private assignDefaults(tx: Writer, patch: Partial<Record<RoleFlag, boolean>>, enabled: boolean) {
    for (const flag of Object.values(roles)) {
      if (!patch[flag]) continue;
      if (!enabled) throw new ApiError(400, "VALIDATION_ERROR", "默认模型及其供应商必须启用");
      tx.update(modelProfiles).set({ [flag]: false, updatedAt: new Date() }).where(eq(modelProfiles[flag], true)).run();
    }
  }

  // 会话保留历史消息，删除模型后立即恢复跟随默认主模型。
  private deleteProfiles(tx: Writer, profiles: ModelProfile[]) {
    if (profiles.some((profile) => profile.isDefaultPrimary)) throw primaryConflict();
    if (!profiles.length) return;
    const ids = profiles.map((profile) => profile.id);
    tx.update(sessions).set({ modelProfileId: null }).where(inArray(sessions.modelProfileId, ids)).run();
    tx.delete(modelProfiles).where(inArray(modelProfiles.id, ids)).run();
  }
}
