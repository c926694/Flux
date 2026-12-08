import { randomUUID } from "node:crypto";
import type { Database } from "../db/client.js";
import { traceEvents, type JsonRecord } from "../db/schema.js";
import { learnSecrets, redactForProvider } from "../memory/redactor.js";

const sensitiveField = /^(?:api[_-]?key|authorization|token|access[_-]?token|refresh[_-]?token|secret|password|passwd|private[_-]?key)$/iu;

export class TraceRecorder {
  #seq = 0;
  #events: (typeof traceEvents.$inferInsert)[] = [];
  #secrets = new Set<string>();

  constructor(private readonly db: Database, readonly sessionId: string, readonly turnId: string) {}

  record(kind: string, payload: JsonRecord) {
    // 在 JSON 编码前扫描正文，保留换行及结构，也能清除后续事件复述的凭据。
    JSON.stringify(payload, (field, value: unknown) => {
      if (typeof value === "string") {
        for (const secret of learnSecrets(value)) this.#secrets.add(secret);
        if (sensitiveField.test(field) && value.length >= 8) this.#secrets.add(value);
      }
      return value;
    });
    const safePayload: JsonRecord = JSON.parse(JSON.stringify(payload, (field, value: unknown) => {
      if (typeof value !== "string") return value;
      return sensitiveField.test(field) ? "[REDACTED]" : redactForProvider(value, this.#secrets);
    }));
    this.#events.push({
      id: `trace_${randomUUID()}`,
      sessionId: this.sessionId,
      turnId: this.turnId,
      seq: ++this.#seq,
      kind,
      payloadJson: safePayload,
      createdAt: new Date(),
    });
    return this.#seq;
  }

  async flush() {
    if (this.#events.length === 0) return;
    await this.db.insert(traceEvents).values(this.#events);
    this.#events = [];
  }
}
