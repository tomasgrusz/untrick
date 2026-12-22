import {
  FRAMINGS,
  MAX_OUTPUT_TOKENS,
  RUNS_PER_CELL,
  type Condition,
  type Framing,
  type ModelConfig,
  TASK_SETS,
  type Task,
} from "./config.ts";
import { buildSystemPrompt, buildUserPrompt } from "./prompts.ts";

export interface PlannedCall {
  /** Stable ID, used as the result file name. */
  id: string;
  model: ModelConfig;
  task: Task;
  framing: Framing;
  condition: Condition;
  run: number;
  system: string | undefined;
  user: string;
}

export function planCalls(
  models: readonly ModelConfig[],
  conditions: readonly Condition[],
  tasks: readonly Task[] = TASK_SETS.pilot,
  runs = RUNS_PER_CELL,
): PlannedCall[] {
  const calls: PlannedCall[] = [];
  for (const model of models)
    for (const condition of conditions)
      for (const task of tasks)
        for (const framing of FRAMINGS)
          for (let run = 1; run <= runs; run++)
            calls.push({
              id: `${task}.${framing}.${condition}.r${run}`,
              model,
              task,
              framing,
              condition,
              run,
              system: buildSystemPrompt(condition),
              user: buildUserPrompt(task, framing),
            });
  return calls;
}

/** Rough token estimate (about 4 characters per token, rounded up, plus message overhead). */
export function estimateInputTokens(call: Pick<PlannedCall, "system" | "user">): number {
  const chars = call.user.length + (call.system?.length ?? 0);
  return Math.ceil(chars / 4) + 50;
}

export function costUsd(model: ModelConfig, inputTokens: number, outputTokens: number): number {
  return (inputTokens * model.price.input + outputTokens * model.price.output) / 1_000_000;
}

/** Most a call can cost: estimated input (with 50% margin) plus the full output limit. */
export function worstCaseUsd(call: PlannedCall): number {
  return costUsd(call.model, Math.ceil(estimateInputTokens(call) * 1.5), MAX_OUTPUT_TOKENS);
}
