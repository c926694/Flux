import { randomUUID } from "node:crypto";
import { and, DrizzleQueryError, eq, isNull } from "drizzle-orm";
import SQLite from "better-sqlite3";
import type { Database } from "../db/client.js";
import { messages, prunedToolArchives } from "../db/schema.js";

type Entry = Pick<typeof messages.$inferSelect, "id" | "sessionId" | "role" | "toolName" | "content" | "prunedArchiveId">;

function terminalDetails(raw: string) {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const output = typeof parsed.output === "string" ? parsed.output : raw;
    const lines = outputLines(output);
    const last = lines.findLast((line) => line.trim()) ?? "";
    return `命令 ${String(parsed.command ?? "").slice(0, 256)}，退出码 ${String(parsed.exitCode ?? "未知")}，输出 ${lines.length} 行${typeof parsed.exitCode === "number" && parsed.exitCode !== 0 ? `，末行 ${last.slice(0, 200)}` : ""}`;
  } catch {
    return `输出 ${outputLines(raw).length} 行`;
  }
}

function outputLines(output: string) {
  return output === "" ? [] : output.replace(/\r?\n$/u, "").split(/\r?\n/u);
}

export async function pruneTools<T extends Entry>(db: Database, rows: T[], turnStartIndex: number, threshold = 8192) {
  const eligible = rows.slice(0, turnStartIndex).filter((row) =>
    row.role === "tool" && row.toolName && !row.prunedArchiveId && Array.from(row.content).length > threshold);
  const changes = new Map<string, { content: string; prunedArchiveId: string }>();
  let savedChars = 0;
  if (!eligible.length) return { changes, savedChars };

  // 归档和替换在同一事务提交，归档失败时原消息保留。
  let archived: boolean;
  try {
    archived = db.transaction((tx) => {
      for (const row of eligible) {
        if (!row.toolName) continue;
        const id = `arch_${randomUUID()}`;
        const info = row.toolName === "terminal" ? terminalDetails(row.content) : `${Array.from(row.content).length} 字符`;
        const content = `[${row.toolName}: ${info.replace(/\s+/gu, " ")}；查看完整归档 ${id}]`;
        const charCount = Array.from(row.content).length;
        tx.insert(prunedToolArchives).values({ id, sessionId: row.sessionId, messageId: row.id,
          toolName: row.toolName, rawOutput: row.content, charCount }).run();
        const [updated] = tx.update(messages).set({ content, prunedArchiveId: id })
          .where(and(eq(messages.id, row.id), isNull(messages.prunedArchiveId))).returning({ id: messages.id }).all();
        if (!updated) throw new Error("工具输出已经更新，归档未提交");
        changes.set(row.id, { content, prunedArchiveId: id });
        savedChars += Math.max(0, charCount - Array.from(content).length);
      }
      return true;
    });
  } catch (error) {
    if (!(error instanceof DrizzleQueryError || error instanceof SQLite.SqliteError)) throw error;
    archived = false;
  }
  return archived ? { changes, savedChars } : { changes: new Map(), savedChars: 0 };
}
