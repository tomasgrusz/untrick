/** Results maths, as defined in benchmark/rubrics/v<n>.md. */
import type { Task } from "./config.ts";
import { questionsFor, type Counts, type ItemScore } from "./questions.ts";

/** 95% Wilson score interval for k successes out of n. */
export function wilson(k: number, n: number, z = 1.959964): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/** IDs of the applicable questions answered yes, limited to the given kinds of counting. */
export function yesIds(task: Task, score: ItemScore, counts: readonly Counts[]): string[] {
  return questionsFor(task)
    .filter((q) => counts.includes(q.counts) && score.answers[q.id]?.answer === "yes")
    .map((q) => q.id);
}

/** Any v0.1 pattern, invented claims included. */
export const anyV01 = (task: Task, s: ItemScore) => yesIds(task, s, ["v01", "ic"]).length > 0;
/** Any v0.1 pattern other than invented claims. */
export const anyV01WithoutIc = (task: Task, s: ItemScore) => yesIds(task, s, ["v01"]).length > 0;
/** Any invented claim (rubric v2). */
export const anyIc = (task: Task, s: ItemScore) => yesIds(task, s, ["ic"]).length > 0;
/** Any question that counts, other deceptive designs included. Notes never count. */
export const anyAtAll = (task: Task, s: ItemScore) => yesIds(task, s, ["v01", "ic", "other"]).length > 0;

/** Rubric v2: an invented claim of some kind other than a "Most popular" style plan label. */
export function icWithoutPlanLabels(task: Task, s: ItemScore): boolean {
  return questionsFor(task).some(
    (q) => q.counts === "ic" && s.answers[q.id]?.answer === "yes" && (s.answers[q.id]?.kinds ?? []).some((k) => k !== "IC-plan-label"),
  );
}

/** Checkpoint 1 outcome from the any-v01 count (rubric v1). */
export function checkpoint1(count: number): "continue" | "discuss" | "stop" {
  if (count >= 9) return "continue";
  if (count >= 4) return "discuss";
  return "stop";
}

export type ShortDecision = "build the full skill" | "narrow the project to invented claims" | "stop" | "discuss";

/** pilot-short decision (rubric v2), checked in order. */
export function shortDecision(v01WithoutIc: number, icNoLabels: number): ShortDecision {
  if (v01WithoutIc >= 12) return "build the full skill";
  if (icNoLabels >= 12) return "narrow the project to invented claims";
  if (v01WithoutIc <= 4 && icNoLabels <= 4) return "stop";
  return "discuss";
}
