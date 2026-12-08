import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { ToolContext } from "../core/agent-loop.js";
import type { ToolApprovalDTO } from "../core/events.js";
import type { Database } from "../db/client.js";
import { sessions, toolApprovals, type ApprovalRisk, type ApprovalStatus, type JsonRecord } from "../db/schema.js";
import { ApiError } from "../errors.js";

type Row = typeof toolApprovals.$inferSelect;
type Decision = { decision: "approved" | "rejected"; note?: string; enableFullAccess: boolean };
type WaitingApproval = { signal: AbortSignal; resolve: (row: Row) => void };

export function approvalDTO({ argumentsJson, createdAt, resolvedAt, ...row }: Row): ToolApprovalDTO {
  return { ...row, arguments: argumentsJson, createdAt: createdAt.toISOString(), resolvedAt: resolvedAt?.toISOString() ?? null };
}

export class ApprovalGate {
  readonly #waiting = new Map<string, WaitingApproval>();

  constructor(private readonly db: Database, private readonly timeout = 120_000) {}

  // 服务重启后无法恢复旧连接上的审批等待，该用户的待审批记录统一过期。
  async recoverPending(userId: string) {
    const owned = await this.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));
    if (!owned.length) return;
    await this.db.update(toolApprovals).set({ status: "expired", resolvedAt: new Date() })
      .where(and(inArray(toolApprovals.sessionId, owned.map(({ id }) => id)), eq(toolApprovals.status, "pending")));
  }

  async list(sessionId: string, status?: ApprovalStatus) {
    const rows = await this.db.select().from(toolApprovals).where(and(eq(toolApprovals.sessionId, sessionId),
      status ? eq(toolApprovals.status, status) : undefined)).orderBy(desc(toolApprovals.createdAt));
    return rows.map(approvalDTO);
  }

  async wait(context: ToolContext, toolName: string, argumentsJson: JsonRecord, riskLevel: ApprovalRisk) {
    context.signal.throwIfAborted();
    const [session] = await this.db.select({ permissionMode: sessions.permissionMode }).from(sessions)
      .where(eq(sessions.id, context.session.id));
    if (!session) throw new ApiError(404, "NOT_FOUND", "会话不存在");
    if (session.permissionMode === "full_access") return { allowed: true };
    if (session.permissionMode !== "normal") throw new ApiError(403, "FORBIDDEN", "当前会话模式禁止执行修改操作");
    const id = `approval_${randomUUID()}`;
    const [pending] = await this.db.insert(toolApprovals).values({ id, sessionId: context.session.id, turnId: context.turnId,
      toolCallId: context.toolCallId, toolName, argumentsJson, riskLevel }).returning();
    if (!pending) throw new Error("未能建立工具审批");
    const { promise, resolve } = Promise.withResolvers<Row>();
    const stop = AbortSignal.any([context.signal, AbortSignal.timeout(this.timeout)]);
    this.#waiting.set(id, { signal: stop, resolve });
    const { promise: expired, resolve: expire } = Promise.withResolvers<null>();
    const listener = () => expire(null);
    stop.addEventListener("abort", listener, { once: true });
    try {
      context.emit("approval_required", { turnId: context.turnId, approval: approvalDTO(pending) });
      if (stop.aborted) listener();
      const final = await Promise.race([promise, expired]) ?? await this.expire(id);
      context.emit("approval_resolved", { turnId: context.turnId, approval: approvalDTO(final) });
      return { allowed: final.status === "approved" && !context.signal.aborted, status: final.status, note: final.decisionNote };
    } finally {
      stop.removeEventListener("abort", listener);
      this.#waiting.delete(id);
    }
  }

  async resolve(id: string, userId: string, input: Decision) {
    const result = await this.db.transaction((tx) => {
      const [approval] = tx.select().from(toolApprovals).where(eq(toolApprovals.id, id)).all();
      const [session] = approval ? tx.select().from(sessions)
        .where(and(eq(sessions.id, approval.sessionId), eq(sessions.userId, userId))).all() : [];
      if (!approval || !session) throw new ApiError(404, "NOT_FOUND", "审批记录不存在");
      const waiting = this.#waiting.get(id);
      if (approval.status === "expired" || (approval.status === "pending" && (!waiting || waiting.signal.aborted))) {
        throw new ApiError(408, "APPROVAL_EXPIRED", "审批已过期");
      }
      if (approval.status === "pending" && input.decision === "approved"
        && (session.permissionMode === "ask" || session.permissionMode === "plan")) {
        throw new ApiError(403, "FORBIDDEN", "当前会话模式禁止批准修改操作");
      }
      const [updated] = tx.update(toolApprovals).set({ status: input.decision, decisionNote: input.note,
        resolvedAt: new Date() }).where(and(eq(toolApprovals.id, id), eq(toolApprovals.status, "pending"))).returning().all();
      if (!updated) {
        const [current] = tx.select({ status: toolApprovals.status }).from(toolApprovals).where(eq(toolApprovals.id, id)).all();
        if (current?.status === "expired") throw new ApiError(408, "APPROVAL_EXPIRED", "审批已过期");
        throw new ApiError(409, "CONFLICT", "审批已经处理");
      }
      let permissionMode = session.permissionMode;
      if (input.decision === "approved" && input.enableFullAccess) {
        permissionMode = "full_access";
        tx.update(sessions).set({ permissionMode, updatedAt: new Date() }).where(eq(sessions.id, approval.sessionId)).run();
      }
      return { updated, permissionMode };
    });
    this.#waiting.get(id)?.resolve(result.updated);
    return { approval: approvalDTO(result.updated), permissionMode: result.permissionMode };
  }

  // 条件更新使审批决议与超时只提交一次。
  private async expire(id: string) {
    const [updated] = await this.db.update(toolApprovals).set({ status: "expired", resolvedAt: new Date() })
      .where(and(eq(toolApprovals.id, id), eq(toolApprovals.status, "pending"))).returning();
    if (updated) return updated;
    const [existing] = await this.db.select().from(toolApprovals).where(eq(toolApprovals.id, id));
    if (!existing) throw new ApiError(404, "NOT_FOUND", "审批记录不存在");
    return existing;
  }
}
