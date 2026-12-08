import { config as loadEnv } from "dotenv";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
loadEnv({ path: resolve(projectRoot, ".env"), quiet: true });

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => value === "" ? undefined : value, schema.optional());
const httpUrl = z.url({ protocol: /^https?$/ });
const projectPath = z.string().trim().min(1).transform(resolveProjectPath);
const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3010),
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  DEFAULT_USER_ID: z.string().trim().min(1).max(64).default("default-user"),
  DEFAULT_WORKSPACE_PATH: z.preprocess((value) => value ?? "./workspace-data/default", projectPath),
  SKILLS_DIR: z.preprocess((value) => value ?? "./skills", projectPath),
  EXECUTION_ENV: z.enum(["local", "docker"]).default("local"),
  DOCKER_SANDBOX_IMAGE: z.string().trim().min(1).default("flux-sandbox:latest"),
  FLUX_CACHE_DIR: z.preprocess((value) => value ?? "./.cache", projectPath),
  SQLITE_DB_PATH: z.preprocess((value) => value ?? "./data/flux.db", projectPath),
  LLM_API_KEY: z.string().trim().min(1),
  LLM_BASE_URL: httpUrl,
  LLM_MODEL: z.string().trim().min(1),
  LLM_CONTEXT_WINDOW: z.coerce.number().int().positive().default(131072),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(131072).default(16384),
  CONTEXT_COMPRESSION_RATIO: z.coerce.number().gt(0).lt(1).default(0.75),
  BRAVE_SEARCH_API_KEY: optional(z.string().trim().min(1)),
  AUX_LLM_API_KEY: optional(z.string().trim().min(1)),
  AUX_LLM_BASE_URL: optional(httpUrl),
  AUX_LLM_MODEL: optional(z.string().trim().min(1)),
  EVAL_JUDGE_API_KEY: optional(z.string().trim().min(1)),
  EVAL_JUDGE_BASE_URL: optional(httpUrl),
  EVAL_JUDGE_MODEL: optional(z.string().trim().min(1)),
  FALLBACK_LLM_API_KEY: optional(z.string().trim().min(1)),
  FALLBACK_LLM_BASE_URL: optional(httpUrl),
  FALLBACK_LLM_MODEL: optional(z.string().trim().min(1)),
  EMBEDDING_BASE_URL: optional(httpUrl),
  EMBEDDING_API_KEY: optional(z.string().trim().min(1)),
  EMBEDDING_MODEL: z.string().trim().min(1).default("Xenova/multilingual-e5-small"),
  EMBEDDING_DIMENSIONS: z.coerce.number().pipe(z.literal(384)).default(384),
  VITE_API_PROXY_TARGET: optional(httpUrl),
}).superRefine((value, ctx) => {
  if ((value.FALLBACK_LLM_API_KEY || value.FALLBACK_LLM_BASE_URL) && !value.FALLBACK_LLM_MODEL) {
    ctx.addIssue({ code: "custom", path: ["FALLBACK_LLM_MODEL"], message: "配置备用服务时必须指定备用模型" });
  }
  if ((value.EVAL_JUDGE_API_KEY || value.EVAL_JUDGE_BASE_URL) && !value.EVAL_JUDGE_MODEL) {
    ctx.addIssue({ code: "custom", path: ["EVAL_JUDGE_MODEL"], message: "配置裁判服务时必须指定裁判模型" });
  }
  for (const [url, key] of [["AUX_LLM_BASE_URL", "AUX_LLM_API_KEY"], ["FALLBACK_LLM_BASE_URL", "FALLBACK_LLM_API_KEY"],
    ["EVAL_JUDGE_BASE_URL", "EVAL_JUDGE_API_KEY"]] as const) {
    if (value[url] && URL.parse(value[url])?.origin !== URL.parse(value.LLM_BASE_URL)?.origin && !value[key]) {
      ctx.addIssue({ code: "custom", path: [key], message: "不同的模型服务需要单独配置 API Key" });
    }
  }
});

export type Config = z.infer<typeof envSchema>;
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return envSchema.parse(env);
}

export function resolveProjectPath(path: string) {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), "." + path.slice(1));
  return resolve(projectRoot, path);
}
