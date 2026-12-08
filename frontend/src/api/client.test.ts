import { describe, expect, it } from "vitest";
import { parseSseFrame } from "./client";

describe("parseSseFrame", () => {
  it("parses standard text_delta event frame", () => {
    const frame = [
      "event: text_delta",
      'data: {"turnId":"turn_1","iteration":1,"delta":"你好 Flux"}',
    ].join("\n");

    const parsed = parseSseFrame(frame);
    expect(parsed).toEqual({
      type: "text_delta",
      data: {
        turnId: "turn_1",
        iteration: 1,
        delta: "你好 Flux",
      },
    });
  });

  it("ignores comment heartbeat lines and handles multiline data", () => {
    const frame = [
      ": keep-alive",
      "event: turn_done",
      'data: {"turnId":"turn_2",',
      'data: "assistantMessageId":"msg_1","exitReason":"completed","iterationsUsed":2,"graceCallUsed":false}',
    ].join("\n");

    const parsed = parseSseFrame(frame);
    expect(parsed).toEqual({
      type: "turn_done",
      data: {
        turnId: "turn_2",
        assistantMessageId: "msg_1",
        exitReason: "completed",
        iterationsUsed: 2,
        graceCallUsed: false,
      },
    });
  });

  it("returns null for empty or comment-only frames", () => {
    expect(parseSseFrame(": ping")).toBeNull();
    expect(parseSseFrame("   ")).toBeNull();
  });
});
