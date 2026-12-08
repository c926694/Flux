import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.js";
import { todos } from "../db/schema.js";
import { ApiError } from "../errors.js";

export const todoInput = z.object({
  todos: z.array(z.object({
    itemKey: z.string().trim().min(1).max(64),
    content: z.string().trim().min(1).max(512).optional(),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]).optional(),
  })).max(128).optional(),
  merge: z.boolean().default(false),
});

export async function updateTodos(db: Database, sessionId: string, input: z.infer<typeof todoInput>) {
  const current = !input.todos || input.merge
    ? await db.select().from(todos).where(eq(todos.sessionId, sessionId)).orderBy(asc(todos.sortOrder))
    : [];
  if (!input.todos) return { todos: current };
  const next = new Map(current.map((item) => [item.itemKey, item]));
  const changed = new Map<string, typeof todos.$inferSelect>();
  for (const item of input.todos) {
    const prior = next.get(item.itemKey);
    const content = item.content ?? prior?.content;
    if (!content) throw new ApiError(400, "VALIDATION_ERROR", "新增待办需要提供内容");
    const row = { sessionId, id: prior?.id ?? `todo_${randomUUID()}`, itemKey: item.itemKey, content,
      status: item.status ?? prior?.status ?? "pending", sortOrder: prior?.sortOrder ?? next.size, updatedAt: new Date() };
    next.set(item.itemKey, row);
    changed.set(item.itemKey, row);
  }
  const rows = [...changed.values()];
  if (input.merge) {
    if (rows.length) await db.insert(todos).values(rows).onConflictDoUpdate({
      target: [todos.sessionId, todos.itemKey],
      set: { content: sql`excluded.content`, status: sql`excluded.status`, updatedAt: sql`excluded.updated_at` },
    });
  } else {
    await db.transaction(async (tx) => {
      await tx.delete(todos).where(eq(todos.sessionId, sessionId));
      if (rows.length) await tx.insert(todos).values(rows);
    });
  }
  return { todos: [...next.values()] };
}
