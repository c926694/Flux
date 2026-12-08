import { randomUUID } from "node:crypto";
import { CronExpressionParser } from "cron-parser";
import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { z } from "zod";
import { resolveProjectPath } from "../config.js";
import type { InternalTurns } from "../core/internal-turn.js";
import type { Database } from "../db/client.js";
import { cronJobs, cronRuns, sessions, type ScheduleType } from "../db/schema.js";
import { ApiError } from "../errors.js";
import { filePath } from "../tools/file-tools.js";
import { workspaceRoot } from "../routes/workspace.js";
import { skillName, type SkillRegistry } from "../tools/skill-tool.js";
import { requireSafeCronPrompt, scanCronPrompt } from "./prompt-scan.js";

export const cronJobInput = z.object({
  name: z.string().trim().min(1).max(128),
  scheduleType: z.enum(["cron", "interval", "once"]),
  scheduleExpr: z.string().trim().min(1).max(256),
  prompt: z.string().trim().min(1).max(15000),
  workspacePath: filePath.optional(),
  allowSideEffects: z.boolean().default(false),
  skillName: skillName.nullable().default(null),
  contextFromJobId: z.string().min(1).max(64).nullable().default(null),
  enabled: z.boolean().default(true),
  maxRepeats: z.number().int().min(1).max(1_000_000).nullable().default(null),
});
const cronJobPatch = z.object({
  ...cronJobInput.shape,
  allowSideEffects: cronJobInput.shape.allowSideEffects.removeDefault(),
  skillName: cronJobInput.shape.skillName.removeDefault(),
  contextFromJobId: cronJobInput.shape.contextFromJobId.removeDefault(), enabled: cronJobInput.shape.enabled.removeDefault(),
  maxRepeats: cronJobInput.shape.maxRepeats.removeDefault(),
}).partial();
export { cronJobPatch };
type Job = typeof cronJobs.$inferSelect;
type Run = typeof cronRuns.$inferSelect;
type JobInput = z.infer<typeof cronJobInput>;
type JobPatch = z.infer<typeof cronJobPatch>;

export function nextScheduled(type: ScheduleType, expression: string, now: Date, anchor = now) {
  if (type === "once") {
    const due = new Date(expression);
    if (!/^\d{4}-\d{2}-\d{2}T/u.test(expression) || !Number.isFinite(due.valueOf())) throw badSchedule();
    return due;
  }
  if (type === "interval") {
    const match = /^(\d{1,7})\s*([smhd])$/iu.exec(expression);
    if (!match?.[1] || !match[2] || Number(match[1]) === 0) throw badSchedule();
    const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2].toLowerCase() as "s" | "m" | "h" | "d"];
    const interval = Number(match[1]) * unit;
    if (interval < 1000 || interval > 365 * 86_400_000) throw badSchedule();
    return new Date(anchor.getTime() + Math.max(1, Math.floor((now.getTime() - anchor.getTime()) / interval) + 1) * interval);
  }
  try { return CronExpressionParser.parse(expression, { currentDate: now, tz: "UTC" }).next().toDate(); }
  catch { throw badSchedule(); }
}

export function cronRunDTO({ startedAt, ...run }: Run) { return { ...run, createdAt: startedAt }; }
function badSchedule() { return new ApiError(400, "VALIDATION_ERROR", "时间表达式无效"); }

export class CronScheduler {
  #timer?: NodeJS.Timeout;
  readonly #shutdown = new AbortController();
  readonly #running = new Set<Promise<void>>();
  #tick?: Promise<void>;

  constructor(private readonly db: Database, private readonly turns: InternalTurns,
    private readonly userId: string, private readonly workspace: string, private readonly logger: FastifyBaseLogger,
    private readonly skills: SkillRegistry, private readonly releaseEnvironment: (id: string) => Promise<void>) {}

  async validatePrompt(prompt: string, strict: boolean, selectedSkill?: string) {
    const result = scanCronPrompt(prompt, strict);
    if (!selectedSkill || !result.safe) return result;
    return scanCronPrompt(await this.withSkill(prompt, selectedSkill), false);
  }

  start() {
    this.#timer = setInterval(() => {
      if (this.#tick) return;
      this.#tick = this.tick().catch((error: unknown) => this.logger.error({ err: error }, "定时任务扫描失败"))
        .finally(() => { this.#tick = undefined; });
    }, 60_000).unref();
  }

  async close() {
    clearInterval(this.#timer);
    this.#shutdown.abort();
    await this.#tick;
    await Promise.allSettled(this.#running);
  }

  async list() {
    const jobs = await this.db.select().from(cronJobs).where(eq(cronJobs.userId, this.userId)).orderBy(desc(cronJobs.updatedAt));
    if (!jobs.length) return [];
    const ranked = this.db.select({ jobId: cronRuns.jobId, status: cronRuns.status, startedAt: cronRuns.startedAt,
      ordinal: sql`row_number() OVER (PARTITION BY ${cronRuns.jobId} ORDER BY ${cronRuns.startedAt} DESC, ${cronRuns.id} DESC)`.as("ordinal"),
    }).from(cronRuns).where(inArray(cronRuns.jobId, jobs.map((job) => job.id))).as("ranked");
    const { jobId, status, startedAt } = ranked;
    const recent = this.db.select({ jobId, status, startedAt }).from(ranked).where(eq(ranked.ordinal, 1)).all();
    const byId = new Map(recent.map((run) => [run.jobId, run]));
    return jobs.map((job) => ({ ...job, lastRunAt: byId.get(job.id)?.startedAt ?? null, lastRunStatus: byId.get(job.id)?.status ?? null }));
  }

  async add(input: JobInput, defaultWorkspace = this.workspace) {
    const nextRunAt = await this.prepare(input);
    const workspacePath = await workspaceRoot(input.workspacePath ? resolveProjectPath(input.workspacePath) : defaultWorkspace);
    const session = await this.turns.prepareSession("cron", input.name, workspacePath);
    return this.db.transaction((tx) => {
      tx.insert(sessions).values(session).run();
      const row = tx.insert(cronJobs).values({ ...input, id: `cron_${randomUUID()}`, userId: this.userId,
        sessionId: session.id, workspacePath, nextRunAt }).returning().get();
      if (!row) throw new Error("任务写入未返回记录");
      return row;
    });
  }

  async patch(id: string, patch: JobPatch) {
    const existing = await this.get(id);
    const input = { ...existing, ...patch };
    if (input.contextFromJobId === id) throw new ApiError(400, "VALIDATION_ERROR", "任务不能引用自身");
    const candidate = await this.prepare(input);
    const workspacePath = patch.workspacePath ? await workspaceRoot(resolveProjectPath(patch.workspacePath)) : existing.workspacePath;
    const recompute = input.scheduleType !== existing.scheduleType || input.scheduleExpr !== existing.scheduleExpr || input.enabled !== existing.enabled;
    const nextRunAt = input.maxRepeats !== null && existing.runCount >= input.maxRepeats
      ? null : recompute ? candidate : existing.nextRunAt;
    const save = () => this.db.transaction((tx) => {
      const row = tx.update(cronJobs).set({ ...patch, workspacePath, nextRunAt, updatedAt: new Date() })
        .where(and(eq(cronJobs.id, id), eq(cronJobs.userId, this.userId), eq(cronJobs.runCount, existing.runCount),
          eq(cronJobs.updatedAt, existing.updatedAt))).returning().get();
      if (!row) throw new ApiError(409, "CONFLICT", "任务状态已经变化");
      if (workspacePath !== existing.workspacePath) {
        tx.update(sessions).set({ workspacePath, systemPromptHash: null, updatedAt: new Date() })
          .where(and(eq(sessions.id, row.sessionId), eq(sessions.userId, this.userId))).run();
      }
      return row;
    });
    return workspacePath === existing.workspacePath ? save()
      : this.turns.duringWorkspaceChange(existing.sessionId, async () => {
        await this.releaseEnvironment(existing.sessionId);
        return save();
      });
  }

  async remove(id: string) {
    this.db.transaction((tx) => {
      const row = tx.delete(cronJobs).where(and(eq(cronJobs.id, id), eq(cronJobs.userId, this.userId))).returning().get();
      if (!row) throw new ApiError(404, "NOT_FOUND", "定时任务不存在");
      const active = tx.select({ id: cronRuns.id }).from(cronRuns)
        .where(and(eq(cronRuns.jobId, id), eq(cronRuns.status, "running"))).get();
      if (active) throw new ApiError(409, "CONFLICT", "任务正在运行");
      tx.delete(cronRuns).where(eq(cronRuns.jobId, id)).run();
      tx.update(cronJobs).set({ contextFromJobId: null, updatedAt: new Date() })
        .where(and(eq(cronJobs.userId, this.userId), eq(cronJobs.contextFromJobId, id))).run();
    });
    return { deleted: true, id };
  }

  async runs(id: string) {
    await this.get(id);
    const rows = await this.db.select().from(cronRuns).where(eq(cronRuns.jobId, id)).orderBy(desc(cronRuns.startedAt)).limit(100);
    return rows.map(cronRunDTO);
  }

  async runNow(id: string) {
    const job = await this.get(id);
    const run = await this.claim(job, false, new Date());
    if (!run) throw new ApiError(409, "CONFLICT", "任务已达运行上限或状态已经变化");
    this.dispatch(job, run);
    return cronRunDTO(run);
  }

  async tick(now = new Date()) {
    if (this.#shutdown.signal.aborted) return;
    const owned = await this.db.select({ id: cronJobs.id }).from(cronJobs).where(eq(cronJobs.userId, this.userId));
    if (owned.length) {
      const deadline = new Date(now.getTime() - 180_000);
      await this.db.update(cronRuns).set({ status: "timed_out", errorMessage: "上次运行已超过时限",
        completedAt: now, durationMs: sql`min(2147483647, ${now.getTime()} - ${cronRuns.startedAt})` })
        .where(and(inArray(cronRuns.jobId, owned.map(({ id }) => id)), eq(cronRuns.status, "running"), lte(cronRuns.startedAt, deadline)));
    }
    const jobs = await this.db.select().from(cronJobs).where(and(eq(cronJobs.userId, this.userId),
      eq(cronJobs.enabled, true), lte(cronJobs.nextRunAt, now))).orderBy(cronJobs.nextRunAt).limit(20);
    for (const job of jobs) {
      if (this.#shutdown.signal.aborted) return;
      const run = await this.claim(job, true, now);
      if (run) this.dispatch(job, run);
    }
  }

  private async get(id: string) {
    const [row] = await this.db.select().from(cronJobs).where(and(eq(cronJobs.id, id), eq(cronJobs.userId, this.userId)));
    if (!row) throw new ApiError(404, "NOT_FOUND", "定时任务不存在");
    return row;
  }

  private async prepare(input: JobInput) {
    await this.agentPrompt(input.prompt, input.skillName);
    if (input.contextFromJobId) await this.get(input.contextFromJobId);
    const next = nextScheduled(input.scheduleType, input.scheduleExpr, new Date());
    return input.enabled ? next : null;
  }

  // 条件更新领取一次运行，并在同一事务写入运行记录。
  private async claim(job: Job, scheduled: boolean, now: Date) {
    if ((job.scheduleType === "once" && job.runCount > 0) || (job.maxRepeats !== null && job.runCount >= job.maxRepeats)) return null;
    const count = job.runCount + 1;
    const finished = job.scheduleType === "once" || (job.maxRepeats !== null && count >= job.maxRepeats);
    const nextRunAt = finished ? null : scheduled
      ? nextScheduled(job.scheduleType, job.scheduleExpr, now, job.nextRunAt ?? now) : job.nextRunAt;
    const ownership = and(eq(sessions.id, job.sessionId), eq(sessions.userId, this.userId));
    const existing = this.db.select({ id: sessions.id }).from(sessions).where(ownership).get();
    // 工作区读取在事务外完成，重建的会话与运行记录一起提交。
    const replacement = existing ? undefined
      : await this.turns.prepareSession("cron", job.name, await workspaceRoot(job.workspacePath));
    return this.db.transaction((tx) => {
      const claimed = tx.update(cronJobs).set({ runCount: count, nextRunAt,
        sessionId: replacement?.id ?? job.sessionId, enabled: finished ? false : job.enabled, updatedAt: now })
        .where(and(eq(cronJobs.id, job.id), eq(cronJobs.runCount, job.runCount), eq(cronJobs.updatedAt, job.updatedAt),
          scheduled ? and(eq(cronJobs.enabled, true), lte(cronJobs.nextRunAt, now)) : undefined,
          sql`NOT EXISTS (SELECT 1 FROM cron_runs WHERE job_id = ${job.id} AND status = 'running')`)).returning().get();
      if (!claimed) return null;
      if (replacement) tx.insert(sessions).values(replacement).run();
      else if (!tx.select({ id: sessions.id }).from(sessions).where(ownership).get()) {
        throw new ApiError(409, "CONFLICT", "绑定会话已删除，请重新触发任务");
      }
      const run = tx.insert(cronRuns).values({
        id: `run_${randomUUID()}`, jobId: job.id, sessionId: claimed.sessionId, startedAt: now,
      }).returning().get();
      if (!run) throw new Error("任务运行记录未返回");
      return run;
    });
  }

  private dispatch(job: Job, run: Run) {
    const pending = this.execute(job, run).catch((error: unknown) => {
      this.logger.error({ err: error, runId: run.id }, "无法保存任务运行结果");
    }).finally(() => { this.#running.delete(pending); });
    this.#running.add(pending);
  }

  // 运行时操作在事务外执行，终止后单独写入结果。
  private async execute(job: Job, run: Run) {
    const timeout = AbortSignal.timeout(75_000);
    const signal = AbortSignal.any([timeout, this.#shutdown.signal]);
    try {
      const previous = job.contextFromJobId ? this.db.select().from(cronRuns)
        .where(and(eq(cronRuns.jobId, job.contextFromJobId), eq(cronRuns.status, "succeeded")))
        .orderBy(desc(cronRuns.startedAt)).get() : undefined;
      const context = await this.agentPrompt(job.prompt, job.skillName, previous?.outputSummary);
      const session = this.db.select().from(sessions)
        .where(and(eq(sessions.id, run.sessionId!), eq(sessions.userId, this.userId))).get();
      if (!session) throw new ApiError(404, "NOT_FOUND", "定时任务的绑定会话不存在");
      const result = await this.turns.advance(session, context, signal, { allowSideEffects: job.allowSideEffects });
      await this.finish(run, "succeeded", result.answer.slice(0, 10_000), null);
    } catch (error) {
      this.logger.warn({ err: error, runId: run.id }, "任务运行失败");
      await this.finish(run, timeout.aborted ? "timed_out" : "failed", null,
        error instanceof ApiError ? error.message : timeout.aborted ? "任务运行超时" : "任务未能完成");
    }
  }

  // 原始提示词走严格扫描。技能和前序输出作为资料拼入后，再扫描指令覆盖与凭据披露。
  private async agentPrompt(prompt: string, selectedSkill: string | null, previous?: string | null) {
    requireSafeCronPrompt(prompt);
    const context = previous ? `前序任务历史资料：\n${previous}\n\n当前任务：\n${prompt}` : prompt;
    const assembled = selectedSkill ? await this.withSkill(context, selectedSkill) : context;
    if (previous || selectedSkill) requireSafeCronPrompt(assembled, false);
    return assembled;
  }

  private async withSkill(prompt: string, name: string) {
    const skill = await this.skills.get(name);
    return `技能 ${name}：\n${skill.body}\n\n${prompt}`;
  }

  private async finish(run: Run, status: Run["status"], outputSummary: string | null, errorMessage: string | null) {
    const completedAt = new Date();
    await this.db.update(cronRuns).set({ status, outputSummary, errorMessage, completedAt,
      durationMs: completedAt.getTime() - run.startedAt.getTime() })
      .where(and(eq(cronRuns.id, run.id), eq(cronRuns.status, "running")));
  }
}
