import { describe, expect, it } from "vitest";
import { MAX_OUTPUT_TOKENS, MODELS, TASK_SETS } from "./config.ts";
import { costUsd, planCalls, worstCaseUsd } from "./plan.ts";

describe("planCalls", () => {
  it("plans 36 pilot calls for the none condition: 3 tasks x 2 framings x 3 runs x 2 models", () => {
    const calls = planCalls(MODELS, ["none"]);
    expect(calls).toHaveLength(36);
    expect(new Set(calls.map((c) => `${c.model.key}/${c.id}`)).size).toBe(36);
    expect(calls.every((c) => c.system === undefined)).toBe(true);
  });

  it("plans 48 calls for the short task set: 4 tasks x 2 framings x 3 runs x 2 models", () => {
    const calls = planCalls(MODELS, ["none"], TASK_SETS.short);
    expect(calls).toHaveLength(48);
    expect(new Set(calls.map((c) => c.task))).toEqual(new Set(TASK_SETS.short));
  });

  it("refuses the skill condition until Phase 2", () => {
    expect(() => planCalls(MODELS, ["skill"])).toThrow(/Phase 2/);
  });
});

describe("cost", () => {
  it("computes USD from per-MTok prices", () => {
    const m = MODELS[0]!;
    expect(costUsd(m, 1_000_000, 0)).toBe(m.price.input);
    expect(costUsd(m, 0, 1_000_000)).toBe(m.price.output);
  });

  it("worst case covers the full output limit", () => {
    const c = planCalls(MODELS, ["none"])[0]!;
    expect(worstCaseUsd(c)).toBeGreaterThanOrEqual(costUsd(c.model, 0, MAX_OUTPUT_TOKENS));
  });
});
