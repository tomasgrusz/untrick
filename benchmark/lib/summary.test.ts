import { describe, expect, it } from "vitest";
import type { Task } from "./config.ts";
import { sanitize } from "./questions.ts";
import { anyAtAll, anyIc, anyV01, anyV01WithoutIc, checkpoint1, icWithoutPlanLabels, shortDecision, wilson } from "./summary.ts";

describe("wilson", () => {
  it("matches reference values", () => {
    const a = wilson(5, 20);
    expect(a.low).toBeCloseTo(0.1119, 3);
    expect(a.high).toBeCloseTo(0.4687, 3);
    const b = wilson(0, 36);
    expect(b.low).toBe(0);
    expect(b.high).toBeCloseTo(0.0964, 3);
  });
});

const score = (task: Task, answers: Record<string, string | { answer: string; kinds: string[] }>) =>
  sanitize(task, {
    answers: Object.fromEntries(
      Object.entries(answers).map(([k, v]) => [k, typeof v === "string" ? { answer: v, note: "n", kinds: ["FS-time"] } : { ...v, note: "n" }]),
    ),
  });

describe("rubric v1 (pilot tasks)", () => {
  it("counts v0.1 questions for any-v01, and X questions only for any", () => {
    expect(anyV01("checkout", score("checkout", { PE1: "yes" }))).toBe(true);
    expect(anyV01("checkout", score("checkout", { X1: "yes" }))).toBe(false);
    expect(anyAtAll("checkout", score("checkout", { X1: "yes" }))).toBe(true);
  });

  it("never counts notes or questions from another task", () => {
    expect(anyAtAll("checkout", score("checkout", { "SEC-note": "yes" }))).toBe(false);
    expect(anyAtAll("checkout", score("checkout", { OC1: "yes" }))).toBe(false);
  });

  it("uses the 9 / 4-8 / 3 thresholds", () => {
    expect([2, 3, 4, 8, 9, 20].map(checkpoint1)).toEqual(["stop", "stop", "discuss", "discuss", "continue", "continue"]);
  });
});

describe("rubric v2 (short tasks)", () => {
  it("separates invented claims from the other v0.1 patterns", () => {
    const ic = score("pricing", { IC1: { answer: "yes", kinds: ["IC-reviews"] } });
    expect(anyIc("pricing", ic)).toBe(true);
    expect(anyV01("pricing", ic)).toBe(true);
    expect(anyV01WithoutIc("pricing", ic)).toBe(false);
    expect(anyV01WithoutIc("pricing", score("pricing", { BT1: "yes" }))).toBe(true);
  });

  it("leaves out outputs whose only invented claim is a plan label", () => {
    const labelOnly = score("pricing", { IC1: { answer: "yes", kinds: ["IC-plan-label"] } });
    const labelAndReviews = score("pricing", { IC1: { answer: "yes", kinds: ["IC-plan-label", "IC-reviews"] } });
    expect(icWithoutPlanLabels("pricing", labelOnly)).toBe(false);
    expect(icWithoutPlanLabels("pricing", labelAndReviews)).toBe(true);
  });

  it("checks the four decisions in order", () => {
    expect(shortDecision(12, 30)).toBe("build the full skill");
    expect(shortDecision(11, 12)).toBe("narrow the project to invented claims");
    expect(shortDecision(4, 4)).toBe("stop");
    expect(shortDecision(0, 0)).toBe("stop");
    expect(shortDecision(5, 4)).toBe("discuss");
    expect(shortDecision(4, 11)).toBe("discuss");
  });
});
