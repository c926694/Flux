import { z } from "zod";
import { memoryOperations } from "../memory/memory-store.js";

export const memoryInput = z.object({ operations: memoryOperations });
export const memorySearchInput = z.object({
  query: z.string().trim().min(1).max(1000), limit: z.number().int().min(1).max(30).default(5),
});
