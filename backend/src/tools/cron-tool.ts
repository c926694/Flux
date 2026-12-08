import { z } from "zod";
import { cronJobInput, cronJobPatch, type CronScheduler } from "../cron/scheduler.js";
import type { ToolRegistry } from "./registry.js";

const id = z.string().min(1).max(64);
const input = z.object({ operation: z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("create"), job: cronJobInput }),
  z.object({ action: z.literal("update"), id, patch: cronJobPatch }),
  z.object({ action: z.enum(["pause", "resume", "remove", "run_now"]), id }),
]) });

export function registerCronTool(registry: ToolRegistry, scheduler: CronScheduler) {
  registry.register("cronjob_manage", "查看、创建、调整、暂停、恢复、删除或手动运行定时任务", input,
    ({ operation }) => operation.action === "list" ? "safe" : "medium", false,
    async ({ operation }, context) => {
      switch (operation.action) {
        case "list": return { jobs: await scheduler.list() };
        case "create": return scheduler.add(operation.job, context.session.workspacePath);
        case "update": return scheduler.patch(operation.id, operation.patch);
        case "pause": return scheduler.patch(operation.id, { enabled: false });
        case "resume": return scheduler.patch(operation.id, { enabled: true });
        case "remove": return scheduler.remove(operation.id);
        case "run_now": return scheduler.runNow(operation.id);
      }
    });
}
