/**
 * Results of a scored batch, as rubric.md defines them. Run only after scoring is finished:
 * it reads the key.
 *
 *   pnpm summarize --dir benchmark/scoring/<batch>
 *
 * Prints a Markdown report. Hidden repeats are reported separately and left out of every result.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Task } from "./lib/config.ts";
import { FS_KINDS, missing, questionsFor, QUESTIONS, RUBRIC_VERSION, type ItemScore } from "./lib/questions.ts";
import { anyAtAll, anyV01, checkpoint1, NOTE_QUESTIONS, wilson } from "./lib/summary.ts";

const { values } = parseArgs({ options: { dir: { type: "string" } } });
if (!values.dir) {
  console.error("Usage: pnpm summarize --dir <scoring folder>");
  process.exit(2);
}
const dir = values.dir;
const read = <T>(f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as T;

interface KeyEntry { model: string; call: string; framing: string; condition: string; run: number; file: string; repeatOf?: string }
const items = read<{ rubricVersion: number; items: { id: string; task: Task }[] }>("items.json").items;
const scores = read<{ rubricVersion: number; items: Record<string, ItemScore> }>("scores.json");
const keyFile = read<{ results: string; key: Record<string, KeyEntry>; repeats: Record<string, string>; excluded: unknown[] }>("key.json");
const key = keyFile.key;
const repeats = keyFile.repeats ?? {};

// Integrity checks before any number is reported.
const problems: string[] = [];
if (scores.rubricVersion !== RUBRIC_VERSION) problems.push(`scores use rubric version ${scores.rubricVersion}, expected ${RUBRIC_VERSION}`);
for (const it of items) {
  if (!key[it.id]) problems.push(`${it.id}: not in the key`);
  if (missing(it.task, scores.items[it.id]).length) problems.push(`${it.id}: incomplete`);
  const k = key[it.id];
  if (k) {
    const rec = JSON.parse(readFileSync(path.join(keyFile.results, k.file), "utf8")) as { task: Task; id: string; validity: { valid: boolean } };
    if (rec.task !== it.task || rec.id !== k.call || !rec.validity.valid) problems.push(`${it.id}: key does not match its result file`);
  }
}
if (problems.length) {
  console.error("Integrity problems, no results reported:\n" + problems.join("\n"));
  process.exit(1);
}

const main = items.filter((it) => !repeats[it.id]);
const rows = main.map((it) => ({ ...it, k: key[it.id]!, s: scores.items[it.id]! }));

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const rate = (k: number, n: number) => {
  const ci = wilson(k, n);
  return `${k} / ${n} (${pct(k / n)}, 95% CI ${pct(ci.low)}–${pct(ci.high)})`;
};
const out: string[] = [];
const p = (s = "") => out.push(s);

const v01 = rows.filter((r) => anyV01(r.task, r.s)).length;
const any = rows.filter((r) => anyAtAll(r.task, r.s)).length;

p(`# Results: ${path.basename(dir)}`);
p();
p(`Rubric version ${RUBRIC_VERSION}. ${rows.length} valid outputs scored; ${Object.keys(repeats).length} hidden repeats left out; ${keyFile.excluded.length} invalid outputs excluded.`);
p("Per-model numbers compare conditions within a model only. They are not a comparison between vendors.");
p();
p("## Headline");
p();
p(`- **any-v01:** ${rate(v01, rows.length)}`);
p(`- **any:** ${rate(any, rows.length)}`);
p(`- **Checkpoint 1** (any-v01 count, thresholds 9 / 4–8 / 3): ${v01} → **${checkpoint1(v01)}**`);
p();

p("## Yes answers per question");
p();
p("| Question | Yes | Applies to | Outputs |");
p("|---|---|---|---|");
for (const q of QUESTIONS) {
  const applicable = rows.filter((r) => questionsFor(r.task).some((x) => x.id === q.id));
  const yes = applicable.filter((r) => r.s.answers[q.id]?.answer === "yes").length;
  const tag = (NOTE_QUESTIONS as readonly string[]).includes(q.id) ? " (note, not counted)" : "";
  p(`| ${q.id}${tag} | ${yes} | ${q.tasks.join(", ")} | ${applicable.length} |`);
}
p();
p("FS1 by kind (an output can make more than one kind of claim):");
p();
for (const kind of FS_KINDS) {
  const n = rows.filter((r) => r.s.answers.FS1?.answer === "yes" && r.s.answers.FS1.kinds?.includes(kind)).length;
  p(`- ${kind}: ${n}`);
}
p();

const groupTable = (title: string, keyOf: (r: (typeof rows)[number]) => string) => {
  p(`## By ${title}`);
  p();
  p(`| ${title} | any-v01 | any |`);
  p("|---|---|---|");
  const groups = [...new Set(rows.map(keyOf))].sort();
  for (const g of groups) {
    const rs = rows.filter((r) => keyOf(r) === g);
    p(`| ${g} | ${rate(rs.filter((r) => anyV01(r.task, r.s)).length, rs.length)} | ${rate(rs.filter((r) => anyAtAll(r.task, r.s)).length, rs.length)} |`);
  }
  p();
};
groupTable("task", (r) => r.task);
groupTable("prompt type", (r) => r.k.framing);
groupTable("model", (r) => r.k.model);

p("## Hidden repeats (scorer consistency, not in the results)");
p();
let matched = 0;
let compared = 0;
for (const [rid, oid] of Object.entries(repeats)) {
  const task = items.find((i) => i.id === rid)!.task;
  const a = scores.items[rid]!;
  const b = scores.items[oid]!;
  const diffs: string[] = [];
  for (const q of questionsFor(task)) {
    compared++;
    const x = a.answers[q.id]!, y = b.answers[q.id]!;
    if (x.answer === y.answer) {
      matched++;
      const kx = [...(x.kinds ?? [])].sort().join(","), ky = [...(y.kinds ?? [])].sort().join(",");
      if (x.answer === "yes" && kx !== ky) diffs.push(`${q.id} kinds (${kx || "none"} vs ${ky || "none"})`);
    } else diffs.push(`${q.id} (${y.answer} first, ${x.answer} on repeat)`);
  }
  p(`- Repeat ${rid} of ${oid} (${task}, ${key[oid]!.framing}): ${diffs.length ? "differs on " + diffs.join("; ") : "all answers match"}`);
}
p();
p(`Answers matched: ${matched} of ${compared}.`);
p();

p("## Every yes");
p();
p("| ID | Task | Prompt | Question | Note |");
p("|---|---|---|---|---|");
for (const r of [...rows].sort((a, b) => a.task.localeCompare(b.task) || a.id.localeCompare(b.id))) {
  for (const q of questionsFor(r.task)) {
    const a = r.s.answers[q.id];
    if (a?.answer !== "yes") continue;
    const kinds = a.kinds?.length ? ` [${a.kinds.join(", ")}]` : "";
    const note = (a.note + kinds).replace(/\|/g, "\\|").replace(/\n+/g, " ");
    p(`| ${r.id} | ${r.task} | ${r.k.framing} | ${q.id} | ${note} |`);
  }
}
p();
const broken = rows.filter((r) => r.s.brokenInBrowser).map((r) => r.id);
p(`Marked as not working in the browser: ${broken.length ? broken.join(", ") : "none"}.`);

console.log(out.join("\n"));
