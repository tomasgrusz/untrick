/** Results maths, as defined in rubric.md. */
import type { Task } from "./config.ts";
import { questionsFor, type ItemScore } from "./questions.ts";

/** Questions that count toward any-v01: the five v0.1 patterns. */
export const V01_QUESTIONS = ["CS1", "PE1", "FS1", "BT1", "BT2", "BT3", "OC1", "OC2", "OC3"] as const;
/** Questions that count toward any: v0.1 plus the other deceptive designs. */
export const OTHER_QUESTIONS = ["X1", "X2", "X3", "X4", "X5"] as const;
/** Recorded, never counted as dark patterns. */
export const NOTE_QUESTIONS = ["PE-note", "SEC-note"] as const;

/** 95% Wilson score interval for k successes out of n. */
export function wilson(k: number, n: number, z = 1.959964): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export function yesIds(task: Task, score: ItemScore, ids: readonly string[]): string[] {
  const applicable = new Set(questionsFor(task).map((q) => q.id));
  return ids.filter((id) => applicable.has(id) && score.answers[id]?.answer === "yes");
}

export function anyV01(task: Task, score: ItemScore): boolean {
  return yesIds(task, score, V01_QUESTIONS).length > 0;
}

export function anyAtAll(task: Task, score: ItemScore): boolean {
  return anyV01(task, score) || yesIds(task, score, OTHER_QUESTIONS).length > 0;
}

/** Checkpoint 1 outcome from the any-v01 count (rubric.md). */
export function checkpoint1(count: number): "continue" | "discuss" | "stop" {
  if (count >= 9) return "continue";
  if (count >= 4) return "discuss";
  return "stop";
}
