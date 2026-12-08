import { z } from "zod";
import { filePath } from "./file-tools.js";

export const terminalInput = z.object({
  command: z.discriminatedUnion("action", [
    z.object({ action: z.literal("pwd") }),
    z.object({ action: z.literal("cd"), path: filePath }),
    z.object({ action: z.literal("count_lines"), path: filePath }),
  ]),
  timeoutMs: z.number().int().min(100).max(30_000).default(10_000),
});
