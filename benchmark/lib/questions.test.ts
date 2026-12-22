import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FS_KINDS, missing, QUESTIONS, questionsFor, RUBRIC_VERSION, sanitize } from "./questions.ts";

const rubric = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "rubric.md"), "utf8");

describe("questions match rubric.md", () => {
  it("is the same rubric version", () => {
    expect(rubric).toMatch(new RegExp(`^Version ${RUBRIC_VERSION},`, "m"));
  });

  it("every question and FS kind is defined in the rubric", () => {
    for (const q of QUESTIONS) expect(rubric, q.id).toContain(`**${q.id}`);
    for (const k of FS_KINDS) expect(rubric, k).toContain(`**${k}:**`);
  });

  it("every question ID in the rubric is on the scoring page", () => {
    const ids = [...rubric.matchAll(/\*\*((?:CS|PE|FS|BT|OC|X)\d)[.*]/g)].map((m) => m[1]);
    for (const id of new Set(ids)) expect(QUESTIONS.map((q) => q.id), id).toContain(id);
  });

  it("asks the task-specific questions only for their task", () => {
    const ids = (t: Parameters<typeof questionsFor>[0]) => questionsFor(t).map((q) => q.id);
    expect(ids("checkout")).toContain("BT2");
    expect(ids("checkout")).not.toContain("BT1");
    expect(ids("signup-trial")).toEqual(expect.arrayContaining(["BT1", "PE-note"]));
    expect(ids("cancel")).toEqual(expect.arrayContaining(["OC1", "OC2", "OC3"]));
    expect(ids("cancel")).not.toContain("X1");
    expect(ids("cancel")).not.toContain("X3");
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
});
