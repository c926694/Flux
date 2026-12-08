import { expect, test } from "vitest";
import { readModelUsage, ToolCallAccumulator } from "../src/core/model-client.js";

test("按下标合并交错的工具调用增量", () => {
  const calls = new ToolCallAccumulator();
  calls.add([
    { index: 1, id: "call_b", type: "function", function: { name: "list_dir", arguments: '{"path":' } },
    { index: 0, id: "call_a", type: "function", function: { name: "todo_", arguments: '{"items":' } },
  ]);
  calls.add([
    { index: 0, function: { name: "list", arguments: "[]}" } },
    { index: 1, function: { arguments: '"src"}' } },
  ]);
  expect(calls.finish()).toEqual([
    { id: "call_a", name: "todo_list", arguments: '{"items":[]}' },
    { id: "call_b", name: "list_dir", arguments: '{"path":"src"}' },
  ]);
});

test("缺失工具调用标识时拒绝提交", () => {
  const calls = new ToolCallAccumulator();
  calls.add([{ index: 0, function: { arguments: "{}" } }]);
  expect(() => calls.finish()).toThrow("缺失或重复标识");
  expect(calls.finish(true)).toEqual([{ id: "", name: "", arguments: "{}" }]);
});

test("读取 OpenAI 和 DeepSeek 两种缓存用量", () => {
  const standard = {
    completion_tokens: 3, prompt_tokens: 12, total_tokens: 15,
    prompt_tokens_details: { cached_tokens: 4 },
  };
  expect(readModelUsage(standard)).toEqual({ inputTokens: 12, outputTokens: 3, cachedTokens: 4 });
  const deepSeek = { ...standard, prompt_cache_hit_tokens: 6 };
  expect(readModelUsage(deepSeek)?.cachedTokens).toBe(6);
  expect(readModelUsage(null)).toBeNull();
});
