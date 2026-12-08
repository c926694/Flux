import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { assertSafePromptText } from "../context/context-files.js";
import type { Database } from "../db/client.js";
import { memoryEntries, type MemoryTarget } from "../db/schema.js";
import { ApiError } from "../errors.js";

const target = z.enum(["memory", "user"]);
const text = z.string().trim().min(1).max(2200).refine((value) => !value.includes("\0"));
export const memoryOperations = z.array(z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), target, content: text }),
  z.object({ action: z.literal("patch"), target, oldText: text, newText: text }),
  z.object({ action: z.literal("remove"), target, oldText: text }),
])).min(1).max(32);

export const limits = { memory: 2200, user: 1375 };
const separator = "\n§\n";
type Entry = typeof memoryEntries.$inferSelect;
type Operation = z.infer<typeof memoryOperations>[number];

export class MemoryStore {
  constructor(private readonly db: Database) {}

  async list(userId: string) {
    const entries = await this.db.select().from(memoryEntries).where(eq(memoryEntries.userId, userId))
      .orderBy(asc(memoryEntries.createdAt), asc(memoryEntries.id));
    return { limits, usage: measure(entries), entries };
  }

  async mutate(userId: string, sourceSessionId: string | null, operations: Operation[]) {
    return this.db.transaction(async (tx) => {
      const original = await tx.select().from(memoryEntries).where(eq(memoryEntries.userId, userId))
        .orderBy(asc(memoryEntries.createdAt), asc(memoryEntries.id));
      const entries = [...original];
      const results = operations.map((operation) => apply(entries, operation, userId, sourceSessionId));
      const usage = measure(entries);
      for (const partition of ["memory", "user"] as const) {
        if (usage[partition] > limits[partition]) {
          throw new ApiError(409, "CONFLICT", "记忆分区超过字符上限", { target: partition, usage: usage[partition], limit: limits[partition] });
        }
      }
      const before = new Map(original.map((entry) => [entry.id, entry]));
      const after = new Set(entries.map((entry) => entry.id));
      const removed = original.filter((entry) => !after.has(entry.id)).map((entry) => entry.id);
      if (removed.length) await tx.delete(memoryEntries).where(inArray(memoryEntries.id, removed));
      for (const entry of entries) {
        const previous = before.get(entry.id);
        if (!previous) await tx.insert(memoryEntries).values(entry);
        else if (previous !== entry) await tx.update(memoryEntries).set(entry).where(eq(memoryEntries.id, entry.id));
      }
      return { limits, usage, entries, results };
    }, { isolationLevel: "serializable" });
  }
}

function measure(entries: Entry[]) {
  return Object.fromEntries((["memory", "user"] as const).map((partition) => [
    partition, Array.from(entries.filter((entry) => entry.target === partition).map((entry) => entry.content).join(separator)).length,
  ])) as Record<MemoryTarget, number>;
}

function checkContent(content: string) {
  assertSafePromptText(content, "memory");
  if (content.includes(separator) || /[\u200B\u2060\uFEFF]|<\/?memory-context>/iu.test(content)) {
    throw new ApiError(422, "PROMPT_SECURITY_BLOCKED", "记忆条目包含不允许的控制标记");
  }
}

// 在内存中完成整批编辑和容量检查，成功后才写入数据库。
function apply(entries: Entry[], operation: Operation, userId: string, sourceSessionId: string | null) {
  const { target, action } = operation;
  const now = new Date();
  if (action === "add") {
    checkContent(operation.content);
    const existing = entries.find((entry) => entry.target === target && entry.content === operation.content);
    const id = existing?.id ?? `mem_${randomUUID()}`;
    if (!existing) entries.push({ id, target, userId, sourceSessionId, content: operation.content,
      charLength: Array.from(operation.content).length, createdAt: now, updatedAt: now });
    return { action, target, id, changed: !existing };
  }
  const { entry, start, end } = locate(entries.filter((candidate) => candidate.target === target), operation.oldText);
  const index = entries.indexOf(entry);
  if (action === "remove") entries.splice(index, 1);
  else {
    const content = entry.content.slice(0, start) + operation.newText + entry.content.slice(end);
    checkContent(content);
    entries[index] = { ...entry, content, charLength: Array.from(content).length, sourceSessionId, updatedAt: now };
  }
  return { action, target, id: entry.id, changed: true };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
function words(value: string) {
  return new Set([...segmenter.segment(value.normalize("NFKC").toLowerCase())].filter((part) => part.isWordLike).map((part) => part.segment));
}

function folded(value: string) {
  let text = "";
  let offset = 0;
  const spans: { start: number; end: number }[] = [];
  for (const character of value) {
    const piece = character.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
    text += piece;
    for (let i = 0; i < piece.length; i += 1) spans.push({ start: offset, end: offset + character.length });
    offset += character.length;
  }
  return { text, spans };
}

// 依次检查整条、原文片段和折叠后的片段；同一步存在多个命中时要求明确对象。
function locate(entries: Entry[], needle: string) {
  type Match = { entry: Entry; start: number; end: number };
  const exact = entries.filter((entry) => entry.content === needle).map((entry) => ({ entry, start: 0, end: entry.content.length }));
  const literal: Match[] = [];
  const normalized: Match[] = [];
  const key = folded(needle).text;
  for (const entry of entries) {
    for (let index = entry.content.indexOf(needle); index >= 0; index = entry.content.indexOf(needle, index + 1)) {
      literal.push({ entry, start: index, end: index + needle.length });
    }
    if (!key) continue;
    const item = folded(entry.content);
    for (let index = item.text.indexOf(key); index >= 0; index = item.text.indexOf(key, index + 1)) {
      const start = item.spans[index];
      const end = item.spans[index + key.length - 1];
      if (start && end) normalized.push({ entry, start: start.start, end: end.end });
    }
  }
  const matches = exact.length ? exact : literal.length ? literal : normalized;
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length) throw new ApiError(409, "CONFLICT", "匹配到多个记忆片段");
  const terms = words(needle);
  const candidates = entries.map(({ id, content }) => ({
    id, content, overlap: [...words(content)].filter((word) => terms.has(word)).length,
  })).sort((a, b) => b.overlap - a.overlap).slice(0, 3);
  throw new ApiError(404, "NOT_FOUND", "没有匹配的记忆条目", { candidates });
}
