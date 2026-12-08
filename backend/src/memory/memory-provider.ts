import type { ExternalMemoryStatus } from "../db/schema.js";

export type MemoryStatus = ExternalMemoryStatus | "all";
export type MemoryItem = {
  id: string; userId: string; sessionId: string | null; factText: string; status: ExternalMemoryStatus;
  supersededById: string | null; score: number | null; createdAt: Date; updatedAt: Date;
};

export interface MemoryProvider {
  list(userId: string, status: MemoryStatus, limit: number): Promise<MemoryItem[]>;
  search(userId: string, query: string, status: MemoryStatus, limit: number, signal: AbortSignal): Promise<MemoryItem[]>;
  add(userId: string, sessionId: string | null, factText: string, signal: AbortSignal): Promise<MemoryItem>;
  remove(userId: string, id: string): Promise<boolean>;
  sync(userId: string, sessionId: string, userText: string, answer: string, signal: AbortSignal): Promise<void>;
}
