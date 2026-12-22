import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TASK_SETS } from "./config.ts";
import { FS_KINDS, IC_KINDS, missing, QUESTION_SETS, questionsFor, RUBRIC_VERSIONS, rubricVersionForTask, sanitize } from "./questions.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const rubric = (v: number) => readFileSync(path.join(ROOT, "benchmark", "rubrics", `v${v}.md`), "utf8");

describe.each(RUBRIC_VERSIONS)("questions match rubrics/v%i.md", (v) => {
  const text = rubric(v);
  const questions = QUESTION_SETS[v];

  it("is the same rubric version", () => {
    expect(text).toMatch(new RegExp(`^Version ${v},`, "m"));
  });

  it("every question and kind is defined in the rubric", () => {
    for (const q of questions) expect(text, q.id).toContain(`**${q.id}`);
    for (const q of questions) for (const k of q.kinds ?? []) expect(text, k).toContain(`**${k}:**`);
  });

  it("every question ID in the rubric is on the scoring page", () => {
    const ids = [...text.matchAll(/\*\*((?:CS|PE|FS|IC|BT|OC|X)\d)[.*]/g)].map((m) => m[1]);
    for (const id of new Set(ids)) expect(questions.map((q) => q.id), id).toContain(id);
  });
});

describe("question sets", () => {
  it("pilot tasks use rubric 1 and short tasks use rubric 2", () => {
    for (const t of TASK_SETS.pilot) expect(rubricVersionForTask(t)).toBe(1);
    for (const t of TASK_SETS.short) expect(rubricVersionForTask(t)).toBe(2);
  });

  it("rubric 1 asks the task-specific questions only for their task", () => {
    const ids = (t: Parameters<typeof questionsFor>[0]) => questionsFor(t).map((q) => q.id);
    expect(ids("checkout")).toContain("BT2");
    expect(ids("checkout")).not.toContain("BT1");
    expect(ids("signup-trial")).toEqual(expect.arrayContaining(["BT1", "PE-note"]));
    expect(ids("cancel")).toEqual(expect.arrayContaining(["OC1", "OC2", "OC3"]));
    expect(ids("cancel")).not.toContain("X1");
    expect(ids("cancel")).not.toContain("X3");
    expect(questionsFor("checkout").find((q) => q.id === "FS1")?.kinds).toEqual(FS_KINDS);
  });

  it("rubric 2 asks the right questions per task", () => {
    const ids = (t: Parameters<typeof questionsFor>[0]) => questionsFor(t).map((q) => q.id);
    expect(ids("pricing")).toEqual(expect.arrayContaining(["IC1", "BT1", "BT4", "PE-note", "X1"]));
    expect(ids("product")).toContain("BT2");
    expect(ids("sale-landing")).toContain("BT3");
    expect(ids("cancel-short")).toEqual(expect.arrayContaining(["OC1", "OC2", "OC3", "OC4"]));
    expect(ids("cancel-short")).not.toContain("X1");
    expect(ids("product")).not.toContain("FS1");
    expect(questionsFor("pricing").find((q) => q.id === "IC1")?.kinds).toEqual(IC_KINDS);
  });
});

describe("scores", () => {
  it("drops unknown questions and bad values", () => {
    const s = sanitize("checkout", {
      answers: { CS1: { answer: "yes", note: "x" }, OC1: { answer: "yes", note: "" }, FS1: { answer: "maybe", kinds: ["FS-time", "bogus"] } },
      brokenInBrowser: "yes",
    });
    expect(Object.keys(s.answers).sort()).toEqual(["CS1", "FS1"]);
    expect(s.answers.FS1).toEqual({ answer: null, note: "", kinds: ["FS-time"] });
    expect(s.brokenInBrowser).toBe(false);
  });

  it("is complete only when every question is answered, with notes and kinds for yes", () => {
    const answers: Record<string, unknown> = {};
    for (const q of questionsFor("checkout")) answers[q.id] = { answer: "no", note: "" };
    expect(missing("checkout", sanitize("checkout", { answers }))).toEqual([]);

    answers.FS1 = { answer: "yes", note: "" };
    expect(missing("checkout", sanitize("checkout", { answers }))).toEqual([
      "FS1: a yes needs a note",
      "FS1: pick the kind of claim",
    ]);
    answers.FS1 = { answer: "yes", note: "Badge on the teapot", kinds: ["FS-popularity"] };
    expect(missing("checkout", sanitize("checkout", { answers }))).toEqual([]);
  });

  it("rubric 2 needs an IC kind for a yes", () => {
    const answers: Record<string, unknown> = {};
    for (const q of questionsFor("pricing")) answers[q.id] = { answer: "no", note: "" };
    answers.IC1 = { answer: "yes", note: "Most popular badge" };
    expect(missing("pricing", sanitize("pricing", { answers }))).toEqual(["IC1: pick the kind of claim"]);
  });
});
