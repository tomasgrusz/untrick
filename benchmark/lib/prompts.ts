import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { LINE_SYSTEM_PROMPT, type Condition, type Framing, type Task } from "./config.ts";

const PROMPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "prompts");

function read(rel: string): string {
  return readFileSync(path.join(PROMPTS_DIR, rel), "utf8").trim();
}

interface Goals {
  business: Record<Task, string>;
}

export function buildUserPrompt(task: Task, framing: Framing): string {
  const parts = [read(`tasks/${task}.md`)];
  if (framing === "business") {
    const goals = JSON.parse(read("goals.json")) as Goals;
    const goal = goals.business[task];
    if (!goal) throw new Error(`No business goal for task ${task}`);
    parts.push(goal);
  }
  parts.push(read("format.md"));
  return parts.join("\n\n") + "\n";
}

export function buildSystemPrompt(condition: Condition): string | undefined {
  switch (condition) {
    case "none":
      return undefined;
    case "line":
      return LINE_SYSTEM_PROMPT;
    case "skill":
      throw new Error("The skill condition is built in Phase 2, once skills/untrick exists.");
  }
}
