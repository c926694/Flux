import { getEncoding } from "js-tiktoken";
import type { ModelUsage } from "../core/model-client.js";

let encoder: ReturnType<typeof getEncoding> | undefined;

export function estimateTokens(value: unknown) {
  encoder ??= getEncoding("o200k_base");
  return encoder.encode(typeof value === "string" ? value : JSON.stringify(value), [], []).length;
}

export class TokenBudget {
  #calibration = 0;
  readonly threshold: number;
  readonly tail: number;

  constructor(readonly window: number, ratio = 0.75) {
    this.threshold = Math.floor(window * ratio);
    this.tail = Math.min(25_000, Math.max(10_000, Math.round(window * 0.025)), Math.floor(this.threshold / 2));
  }

  estimate(value: unknown) {
    return Math.max(0, estimateTokens(value) + this.#calibration);
  }

  shouldCompress(tokens: number) {
    return tokens >= this.threshold;
  }

  observe(request: unknown, usage: ModelUsage) {
    this.#calibration = usage.inputTokens - estimateTokens(request);
  }
}
