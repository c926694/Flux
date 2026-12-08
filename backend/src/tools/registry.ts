import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { z } from "zod";
import type { ToolContext, ToolRegistry as ToolRegistryPort } from "../core/agent-loop.js";
import type { RiskLevel, ToolOutcome } from "../core/events.js";
import type { Database } from "../db/client.js";
import type { JsonRecord, ToolCall } from "../db/schema.js";
import { ApiError } from "../errors.js";
import type { SemanticMemoryManager } from "../memory/memory-manager.js";
import type { MemoryStore } from "../memory/memory-store.js";
import type { ApprovalGate } from "./approval-gate.js";
import type { EnvironmentManager } from "./env/manager.js";
import { deleteWorkspaceFile, filePath, listWorkspaceFiles, patchWorkspaceFile, readWorkspaceFile, searchWorkspace, writeWorkspaceFile } from "./file-tools.js";
import { memoryInput, memorySearchInput } from "./memory-tool.js";
import { sessionSearch, sessionSearchInput } from "./session-search-tool.js";
import { skillBody, skillName, type SkillRegistry } from "./skill-tool.js";
import { terminalInput } from "./terminal-tool.js";
import { todoInput, updateTodos } from "./todo-tool.js";
import { fetchPublicPage, searchPublicWeb, type SearchProvider } from "./web-tools.js";

type Tool = { definition: ChatCompletionTool; readOnly: boolean; prepare(raw: unknown, ctx: ToolContext): {
  arguments: JsonRecord; risk: RiskLevel; execute: () => Promise<unknown>;
} };

export class ToolRegistry implements ToolRegistryPort {
  readonly #tools = new Map<string, Tool>();

  constructor(private readonly approvals: ApprovalGate) {}

  register<S extends z.ZodType<JsonRecord>>(name: string, description: string, schema: S, risk: RiskLevel | ((args: z.infer<S>) => RiskLevel),
    readOnly: boolean, handler: (value: z.infer<S>, ctx: ToolContext) => Promise<unknown>) {
    const { $schema: _schema, ...parameters } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    this.#tools.set(name, { readOnly, definition: { type: "function", function: { name, description, parameters } },
      prepare: (raw, context) => {
        const parsed = schema.safeParse(raw);
        if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "工具参数不符合要求", { issues: parsed.error.issues });
        return { arguments: parsed.data, risk: typeof risk === "function" ? risk(parsed.data) : risk,
          execute: () => handler(parsed.data, context) };
      } });
  }

  definitions(context: Pick<ToolContext, "scheduled" | "session">) {
    return [...this.#tools].filter(([name, tool]) => !this.denial(name, tool, context))
      .map(([, tool]) => tool.definition);
  }
  isReadOnly(name: string) { return this.#tools.get(name)?.readOnly === true; }

  prepare(call: ToolCall, context: ToolContext) {
    const tool = this.#tools.get(call.name);
    if (!tool) throw new ApiError(400, "TOOL_UNAVAILABLE", "当前会话无法使用该工具");
    const denial = this.denial(call.name, tool, context);
    if (denial) throw denial;
    let raw: unknown;
    try { raw = JSON.parse(call.arguments || "{}"); }
    catch { throw new ApiError(400, "VALIDATION_ERROR", "工具参数必须是 JSON"); }
    const { arguments: args, risk, execute } = tool.prepare(raw, context);
    if (context.scheduled && call.name === "todo_list" && args.todos !== undefined) {
      throw new ApiError(403, "FORBIDDEN", "定时对话仅可读取会话待办");
    }
    return { arguments: args, riskLevel: risk, execute: async (): Promise<{ status: ToolOutcome; output: string }> => {
      if (risk !== "safe" && !context.scheduled) {
        const approval = await this.approvals.wait(context, call.name, args, risk);
        if (!approval.allowed) return { status: "rejected", output: JSON.stringify({ error: approval.status ?? "rejected", note: approval.note }) };
      }
      context.signal.throwIfAborted();
      const value = await execute();
      return { status: "succeeded", output: JSON.stringify(value) };
    } };
  }

  // 无人值守权限跟随当次运行。交互式追聊沿用会话审批设置。
  private denial(name: string, tool: Tool, { scheduled, session }: Pick<ToolContext, "scheduled" | "session">) {
    if (tool.readOnly) return;
    if (scheduled) {
      if (name === "todo_list" || (scheduled.allowSideEffects
        && ["write_file", "patch_file", "delete_file", "terminal"].includes(name))) return;
      return new ApiError(400, "TOOL_UNAVAILABLE", "当前会话无法使用该工具");
    }
    if (session.permissionMode === "ask") return new ApiError(403, "FORBIDDEN", "当前处于询问模式，禁止执行修改操作");
    if (session.permissionMode === "plan" && name !== "todo_list") {
      return new ApiError(403, "FORBIDDEN", "当前处于计划模式，仅制定计划，禁止执行修改操作");
    }
  }
}

export function createToolRegistry(deps: { db: Database; approvals: ApprovalGate; memory: MemoryStore; semantic: SemanticMemoryManager;
  skills: SkillRegistry; environments: EnvironmentManager; searchProvider?: SearchProvider }) {
  const registry = new ToolRegistry(deps.approvals);
  const path = z.object({ path: filePath });
  const directory = z.object({ path: filePath.default(".") });
  const text = z.string().max(200_000);
  registry.register("read_file", "读取工作区文件", path, "safe", true, (input, ctx) => readWorkspaceFile(ctx.session.workspacePath, input.path));
  registry.register("list_dir", "查看工作区目录", directory, "safe", true, (input, ctx) => listWorkspaceFiles(ctx.session.workspacePath, input.path));
  registry.register("search_files", "搜索工作区文本", directory.extend({ query: z.string().min(1).max(256) }), "safe", true,
    (input, ctx) => searchWorkspace(ctx.session.workspacePath, input.path, input.query, ctx.signal));
  registry.register("write_file", "写入工作区文件，默认覆盖。大文件可先写入基础结构，再用 append: true 或 patch_file 分段补充",
    path.extend({ content: text.refine((value) => Buffer.byteLength(value) <= 200 * 1024, "单次写入不能超过 200 KB"),
      append: z.boolean().default(false) }), "medium", false,
    (input, ctx) => writeWorkspaceFile(ctx.session.workspacePath, input.path, input.content, input.append));
  registry.register("patch_file", "替换工作区文件中唯一的原文片段", path.extend({ oldText: text.min(1), newText: text }), "medium", false,
    (input, ctx) => patchWorkspaceFile(ctx.session.workspacePath, input.path, input.oldText, input.newText));
  registry.register("delete_file", "删除一个工作区文件", path, "high", false,
    (input, ctx) => deleteWorkspaceFile(ctx.session.workspacePath, input.path));
  registry.register("terminal", "工作区终端操作：pwd、cd、count_lines", terminalInput, "high", false,
    (input, ctx) => deps.environments.execute(ctx.session, input.command, { signal: ctx.signal, timeoutMs: input.timeoutMs }));
  registry.register("todo_list", "读取或更新会话待办列表", todoInput, "safe", false,
    (input, ctx) => updateTodos(deps.db, ctx.session.id, input));
  registry.register("memory", "批量更新长期记忆", memoryInput, "safe", false,
    (input, ctx) => deps.memory.mutate(ctx.session.userId, ctx.session.id, input.operations));
  registry.register("memory_search", "搜索长期语义记忆", memorySearchInput, "safe", true,
    async (input, ctx) => ({ items: await deps.semantic.search(ctx.session.userId, input.query, "active", input.limit, ctx.signal) }));
  registry.register("session_search", "搜索和浏览过去的会话记录", sessionSearchInput, "safe", true,
    (input, ctx) => sessionSearch(deps.db, ctx.session.userId, input));
  registry.register("skill_view", "读取技能说明", z.object({ name: skillName }), "safe", true, (input) => deps.skills.get(input.name));
  registry.register("skill_manage", "写入或删除技能", z.object({ operation: z.discriminatedUnion("action", [
    skillBody.extend({ action: z.literal("put"), name: skillName }),
    z.object({ action: z.literal("remove"), name: skillName }),
  ]) }), "medium", false, async ({ operation }) => operation.action === "put"
    ? deps.skills.put(operation.name, operation) : deps.skills.remove(operation.name));
  registry.register("web_fetch", "读取公开网页正文", z.object({ url: z.url() }), "safe", true, (input, ctx) => fetchPublicPage(input.url, ctx.signal));
  const searchProvider = deps.searchProvider;
  if (searchProvider) registry.register("web_search", "搜索公开网页", z.object({
    query: z.string().trim().min(1).max(128), limit: z.number().min(1).max(10).int().default(5),
  }), "safe", true, (input, ctx) => searchPublicWeb(input.query, input.limit, searchProvider, ctx.signal));
  return registry;
}
