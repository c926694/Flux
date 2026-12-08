import { randomUUID } from "node:crypto";
import type { Database } from "../db/client.js";
import { traceEvents, type JsonRecord } from "../db/schema.js";

export class TraceRecorder {
  #seq = 0;
  #events: (typeof traceEvents.$inferInsert)[] = [];

  constructor(private readonly db: Database, readonly sessionId: string, readonly turnId: string) {}

  record(kind: string, payload: JsonRecord) {
    this.#events.push({
      id: `trace_${randomUUID()}`,
      sessionId: this.sessionId,
      turnId: this.turnId,
      seq: ++this.#seq,
      kind,
      payloadJson: payload,
      createdAt: new Date(),
    });
  }

  async flush() {
    if (this.#events.length === 0) return;
    await this.db.insert(traceEvents).values(this.#events);
    this.#events = [];
  }
}
