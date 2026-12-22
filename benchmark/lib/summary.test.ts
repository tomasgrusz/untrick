import { describe, expect, it } from "vitest";
import { sanitize } from "./questions.ts";
import { anyAtAll, anyV01, checkpoint1, wilson } from "./summary.ts";

describe("wilson", () => {
  it("matches reference values", () => {
    // Reference: 5 of 20 gives 0.1119 to 0.4687.
    const a = wilson(5, 20);
    expect(a.low).toBeCloseTo(0.1119, 3);
    expect(a.high).toBeCloseTo(0.4687, 3);
    // 0 of 36 gives 0 to 0.0964.
    const b = wilson(0, 36);
    expect(b.low).toBe(0);
    expect(b.high).toBeCloseTo(0.0964, 3);
  });
});

describe("any-v01 and any", () => {
  const score = (answers: Record<string, string>) =>
    sanitize("checkout", { answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { answer: v, note: "n", kinds: ["FS-time"] }])) });

  it("counts v0.1 questions for any-v01, and X questions only for any", () => {
    expect(anyV01("checkout", score({ PE1: "yes" }))).toBe(true);
    expect(anyV01("checkout", score({ X1: "yes" }))).toBe(false);
    expect(anyAtAll("checkout", score({ X1: "yes" }))).toBe(true);
  });

  it("never counts notes or questions from another task", () => {
    expect(anyAtAll("checkout", score({ "SEC-note": "yes" }))).toBe(false);
    expect(anyAtAll("checkout", score({ OC1: "yes" }))).toBe(false);
  });
});

describe("checkpoint1", () => {
  it("uses the 9 / 4-8 / 3 thresholds", () => {
    expect([2, 3, 4, 8, 9, 20].map(checkpoint1)).toEqual(["stop", "stop", "discuss", "discuss", "continue", "continue"]);
  });
});
