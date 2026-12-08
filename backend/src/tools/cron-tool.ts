import { z } from "zod";
import { cronJobInput, cronJobPatch, type CronScheduler } from "../cron/scheduler.js";
import type { ToolRegistry } from "./registry.js";
import { ApiError } from "../errors.js";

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
    async ({ operation }) => {
      if (("job" in operation && operation.job.mode === "script") ||
          ("patch" in operation && operation.patch.mode === "script")) {
        throw new ApiError(403, "FORBIDDEN", "脚本任务只能从定时任务页面管理");
      }
      switch (operation.action) {
        case "list": return { jobs: await scheduler.list() };
        case "create": return scheduler.add(operation.job);
        case "update": return scheduler.patch(operation.id, operation.patch, true);
        case "pause": return scheduler.patch(operation.id, { enabled: false }, true);
        case "resume": return scheduler.patch(operation.id, { enabled: true }, true);
        case "remove": return scheduler.remove(operation.id, true);
        case "run_now": return scheduler.runNow(operation.id, true);
      }
    });
}
