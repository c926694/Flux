import { and, asc, desc, eq, gt, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.js";
import { messages, sessions } from "../db/schema.js";
import { ApiError } from "../errors.js";

export const sessionSearchInput = z.object({
  mode: z.enum(["DISCOVERY", "SEARCH-IN-SESSION", "SCROLL", "READ", "BROWSE"]).default("DISCOVERY"),
  query: z.string().trim().min(1).max(300).optional(),
  sessionId: z.string().min(1).max(64).optional(),
  messageId: z.string().min(1).max(64).optional(),
  limit: z.number().int().min(1).max(30).default(10),
}).superRefine((value, ctx) => {
  if (["SEARCH-IN-SESSION", "SCROLL", "READ"].includes(value.mode) && !value.sessionId) {
    ctx.addIssue({ code: "custom", path: ["sessionId"], message: "该查询需要会话 ID" });
  }
  if (["DISCOVERY", "SEARCH-IN-SESSION"].includes(value.mode) && !value.query) {
    ctx.addIssue({ code: "custom", path: ["query"], message: "该查询需要检索词" });
  }
  if (value.mode === "SCROLL" && !value.messageId) {
    ctx.addIssue({ code: "custom", path: ["messageId"], message: "滑动查询需要锚点消息 ID" });
  }
});

const summary = { id: sessions.id, title: sessions.title, lineageRootId: sessions.lineageRootId,
  source: sessions.source, updatedAt: sessions.updatedAt };
const preview = { id: messages.id, sessionId: messages.sessionId, seq: messages.seq, role: messages.role,
  content: sql<string>`substr(${messages.content}, 1, 2000)` };

export async function sessionSearch(db: Database, userId: string, input: z.infer<typeof sessionSearchInput>) {
  const owner = eq(sessions.userId, userId);
  if (input.mode === "BROWSE") {
    const priority = sql<number>`CASE WHEN ${sessions.source} = 'cron' THEN 1 ELSE 0 END`;
    // 每条血缘先选一个会话，再按来源与更新时间排列浏览结果。
    const ordinal = sql`row_number() OVER (PARTITION BY ${sessions.lineageRootId}
      ORDER BY ${priority}, ${sessions.updatedAt} DESC, ${sessions.id} DESC)`.as("ordinal");
    const recent = db.select({ ...summary, priority: priority.as("priority"), ordinal }).from(sessions)
      .where(and(owner, notInArray(sessions.source, ["subagent", "eval"]))).as("recent");
    const { id, title, lineageRootId, source, updatedAt } = recent;
    return { sessions: await db.select({ id, title, lineageRootId, source, updatedAt }).from(recent).where(eq(recent.ordinal, 1))
      .orderBy(asc(recent.priority), desc(updatedAt), desc(id)).limit(input.limit) };
  }
  if (input.mode === "DISCOVERY") {
    const eligible = await db.select(summary).from(sessions).where(and(owner, notInArray(sessions.source, ["subagent", "eval"])));
    if (!eligible.length) return { hits: [] };
    const byId = new Map(eligible.map((session) => [session.id, session]));
    const cron = eligible.filter((session) => session.source === "cron").map((session) => session.id);
    const lineageBySession = JSON.stringify(Object.fromEntries(eligible.map(({ id, lineageRootId }) => [id, lineageRootId])));
    const hits = await lexicalSearch(db, [...byId.keys()], input.query ?? "", input.limit, cron, lineageBySession);
    return { hits: hits.flatMap((hit) => {
      const session = byId.get(hit.sessionId);
      return session ? [{ ...hit, title: session.title, source: session.source, lineageRootId: session.lineageRootId }] : [];
    }) };
  }
  const [session] = await db.select(summary).from(sessions).where(and(owner, eq(sessions.id, input.sessionId ?? "")));
  if (!session) throw new ApiError(404, "NOT_FOUND", "会话不存在");
  if (input.mode === "SEARCH-IN-SESSION") return { hits: await lexicalSearch(db, [session.id], input.query ?? "", input.limit) };
  const scope = eq(messages.sessionId, session.id);
  if (input.mode === "SCROLL") {
    const [anchor] = await db.select(preview).from(messages)
      .where(and(scope, eq(messages.id, input.messageId ?? "")));
    if (!anchor) throw new ApiError(404, "NOT_FOUND", "会话中没有锚点消息");
    const [before, after] = await Promise.all([
      db.select(preview).from(messages).where(and(scope, lt(messages.seq, anchor.seq))).orderBy(desc(messages.seq)).limit(input.limit),
      db.select(preview).from(messages).where(and(scope, gt(messages.seq, anchor.seq))).orderBy(asc(messages.seq)).limit(input.limit),
    ]);
    return { messages: [...before.reverse(), anchor, ...after] };
  }
  const [head, tail] = await Promise.all([
    db.select(preview).from(messages).where(scope).orderBy(asc(messages.seq)).limit(input.limit),
    db.select(preview).from(messages).where(scope).orderBy(desc(messages.seq)).limit(input.limit),
  ]);
  return { session, messages: [...new Map([...head, ...tail].map((item) => [item.id, item])).values()].sort((a, b) => a.seq - b.seq) };
}

// 全文排名优先，其次用三元组覆盖中文片段；短词按字面子串匹配。
function lexicalSearch(db: Database, ids: string[], query: string, limit: number, cron: string[] = [], lineageBySession?: string) {
  const exact = `%${query.replace(/[!%_]/gu, "!$&")}%`;
  const phrase = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  const ftsQuery = query.split(/\s+/u).map(phrase).join(" AND ");
  const rowid = sql`${messages}."rowid"`;
  const fts = sql`${rowid} IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ${ftsQuery})`;
  const searchable = sql`CASE WHEN ${messages.role} = 'tool' THEN substr(${messages.content}, 1, 8192) ELSE ${messages.content} END`;
  const substring = sql`${searchable} LIKE ${exact} ESCAPE '!'`;
  const secondary = Array.from(query).length >= 3
    ? sql`${rowid} IN (SELECT rowid FROM messages_fts_trigram WHERE messages_fts_trigram MATCH ${phrase(query)})`
    : substring;
  const rank = sql<number>`(CASE WHEN ${fts} THEN 2 ELSE 1 END)
    * ${cron.length ? sql`CASE WHEN ${inArray(messages.sessionId, cron)} THEN 0.3 ELSE 1 END` : sql`1`}`;
  const matches = and(inArray(messages.sessionId, ids), or(fts, secondary));
  const fields = { ...preview, content: preview.content.as("content"), score: rank.as("score") };
  if (lineageBySession === undefined) {
    return db.select(fields).from(messages).where(matches).orderBy(desc(rank), desc(messages.createdAt), desc(messages.id)).limit(limit);
  }
  // 会话归属和血缘由前一次查询提供，先选每条血缘的最高分消息，再限制结果数。
  const lineage = sql`(${lineageBySession} ->> ${messages.sessionId})`;
  const ordinal = sql`row_number() OVER (PARTITION BY ${lineage} ORDER BY ${rank} DESC, ${messages.createdAt} DESC, ${messages.id} DESC)`;
  const ranked = db.select({ ...fields, createdAt: messages.createdAt, ordinal: ordinal.as("ordinal") })
    .from(messages).where(matches).as("ranked");
  const { id, sessionId, seq, role, content, score, createdAt } = ranked;
  return db.select({ id, sessionId, seq, role, content, score }).from(ranked).where(eq(ranked.ordinal, 1))
    .orderBy(desc(score), desc(createdAt), desc(id)).limit(limit);
}
