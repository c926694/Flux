import { expect, test } from "vitest";
import { IterationBudget } from "../src/core/iteration-budget.js";

test("预算按迭代扣减，支持退款和耗尽", () => {
  const budget = new IterationBudget(2);
  expect([budget.used, budget.remaining]).toEqual([0, 2]);
  expect(budget.consume()).toBe(true);
  budget.refund();
  budget.refund();
  expect([budget.used, budget.remaining]).toEqual([0, 2]);
  expect(budget.consume()).toBe(true);
  expect(budget.consume()).toBe(true);
  expect(budget.consume()).toBe(false);
  expect([budget.used, budget.remaining]).toEqual([2, 0]);
  budget.refund();
  expect(budget.consume()).toBe(true);
});
