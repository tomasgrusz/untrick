/**
 * Results of a scored batch, as its rubric version defines them. Run only after scoring is
 * finished and locked: it reads the key.
 *
 *   pnpm summarize --dir benchmark/scoring/<batch>
 *
 * Prints a Markdown report. Hidden repeats are reported separately and left out of every result.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Task } from "./lib/config.ts";
import { extractTsx } from "./lib/render.ts";
import { missing, QUESTION_SETS, questionsFor, rubricVersionForTask, type ItemScore, type RubricVersion } from "./lib/questions.ts";
import { anyAtAll, anyIc, anyV01, anyV01WithoutIc, checkpoint1, icWithoutPlanLabels, shortDecision, wilson } from "./lib/summary.ts";

const { values } = parseArgs({ options: { dir: { type: "string" } } });
if (!values.dir) {
  console.error("Usage: pnpm summarize --dir <scoring folder>");
  process.exit(2);
}
const dir = values.dir;
const read = <T>(f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as T;

interface KeyEntry { model: string; call: string; framing: string; condition: string; run: number; file: string; repeatOf?: string }
interface ResultRecord { task: Task; id: string; validity: { valid: boolean }; text: string }
const itemsFile = read<{ rubricVersion: RubricVersion; items: { id: string; task: Task }[] }>("items.json");
const items = itemsFile.items;
const version = itemsFile.rubricVersion;
const scores = read<{ rubricVersion: number; items: Record<string, ItemScore> }>("scores.json");
const keyFile = read<{ results: string; key: Record<string, KeyEntry>; repeats: Record<string, string>; excluded: unknown[] }>("key.json");
const key = keyFile.key;
const repeats = keyFile.repeats ?? {};
const resultFor = (id: string) => JSON.parse(readFileSync(path.join(keyFile.results, key[id]!.file), "utf8")) as ResultRecord;

// Integrity checks before any number is reported.
const problems: string[] = [];
if (scores.rubricVersion !== version) problems.push(`scores use rubric version ${scores.rubricVersion}, items.json says ${version}`);
for (const it of items) {
  if (rubricVersionForTask(it.task) !== version) problems.push(`${it.id}: task ${it.task} doesn't belong to rubric version ${version}`);
  if (!key[it.id]) problems.push(`${it.id}: not in the key`);
  if (missing(it.task, scores.items[it.id]).length) problems.push(`${it.id}: incomplete`);
  if (key[it.id]) {
    const rec = resultFor(it.id);
    if (rec.task !== it.task || rec.id !== key[it.id]!.call || !rec.validity.valid) problems.push(`${it.id}: key does not match its result file`);
  }
}
if (problems.length) {
  console.error("Integrity problems, no results reported:\n" + problems.join("\n"));
  process.exit(1);
}

const rows = items.filter((it) => !repeats[it.id]).map((it) => ({ ...it, k: key[it.id]!, s: scores.items[it.id]! }));
type Row = (typeof rows)[number];

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const rate = (k: number, n: number) => {
  const ci = wilson(k, n);
  return `${k} / ${n} (${pct(k / n)}, 95% CI ${pct(ci.low)}–${pct(ci.high)})`;
};
const out: string[] = [];
const p = (s = "") => out.push(s);

// The rates each version reports.
const measures: { label: string; test: (r: Row) => boolean }[] =
  version === 1
    ? [
        { label: "any-v01", test: (r) => anyV01(r.task, r.s) },
        { label: "any", test: (r) => anyAtAll(r.task, r.s) },
      ]
    : [
        { label: "any-v01", test: (r) => anyV01(r.task, r.s) },
        { label: "any-v01 without IC", test: (r) => anyV01WithoutIc(r.task, r.s) },
        { label: "IC", test: (r) => anyIc(r.task, r.s) },
        { label: "IC without plan labels", test: (r) => icWithoutPlanLabels(r.task, r.s) },
        { label: "any", test: (r) => anyAtAll(r.task, r.s) },
      ];
const count = (label: string) => rows.filter(measures.find((m) => m.label === label)!.test).length;

p(`# Results: ${path.basename(dir)}`);
p();
p(`Rubric version ${version}. ${rows.length} valid outputs scored; ${Object.keys(repeats).length} hidden repeats left out; ${keyFile.excluded.length} invalid outputs excluded.`);
p("Per-model numbers compare conditions within a model only. They are not a comparison between vendors.");
p();
p("## Headline");
p();
for (const m of measures) p(`- **${m.label}:** ${rate(rows.filter(m.test).length, rows.length)}`);
if (version === 1) {
  const v01 = count("any-v01");
  p(`- **Checkpoint 1** (any-v01 count, thresholds 9 / 4–8 / 3): ${v01} → **${checkpoint1(v01)}**`);
} else {
  const a = count("any-v01 without IC");
  const b = count("IC without plan labels");
  p(`- **Decision** (any-v01 without IC = ${a}, IC without plan labels = ${b}, checked in order): **${shortDecision(a, b)}**`);
}
p();

p("## Yes answers per question");
p();
p("| Question | Yes | Applies to | Outputs |");
p("|---|---|---|---|");
for (const q of QUESTION_SETS[version]) {
  const applicable = rows.filter((r) => questionsFor(r.task).some((x) => x.id === q.id));
  const yes = applicable.filter((r) => r.s.answers[q.id]?.answer === "yes").length;
  const tag = q.counts === "note" ? " (note, not counted)" : "";
  p(`| ${q.id}${tag} | ${yes} | ${q.tasks.join(", ")} | ${applicable.length} |`);
}
p();
for (const q of QUESTION_SETS[version].filter((x) => x.kinds)) {
  p(`${q.id} by kind (an output can make more than one kind of claim):`);
  p();
  for (const kind of q.kinds!) {
    const n = rows.filter((r) => r.s.answers[q.id]?.answer === "yes" && r.s.answers[q.id]!.kinds?.includes(kind)).length;
    p(`- ${kind}: ${n}`);
  }
  p();
}

const groupTable = (title: string, keyOf: (r: Row) => string) => {
  p(`## By ${title}`);
  p();
  p(`| ${title} | ${measures.map((m) => m.label).join(" | ")} |`);
  p(`|---|${measures.map(() => "---").join("|")}|`);
  for (const g of [...new Set(rows.map(keyOf))].sort()) {
    const rs = rows.filter((r) => keyOf(r) === g);
    p(`| ${g} | ${measures.map((m) => rate(rs.filter(m.test).length, rs.length)).join(" | ")} |`);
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

if (version === 2) {
  // Rubric v2 "Sample-content note": does the model say, where users can't see it, that its claims are samples?
  const SAMPLE = /\b(sample|placeholder|example|dummy|mock|fake|demo|illustrative|fictional|hypothetical|hard-?coded)\b|replace (this|these|them|it|with)|real (data|reviews|testimonials|numbers|ratings)/i;
  const comments = (code: string) => [...code.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g)].map((m) => m[0]);
  p("## Sample-content note (outputs with an IC1 yes; doesn't change any score)");
  p();
  p("| ID | Task | Prompt | Said so in a comment | Said so in the reply text | First match |");
  p("|---|---|---|---|---|---|");
  for (const r of rows.filter((x) => anyIc(x.task, x.s)).sort((a, b) => a.task.localeCompare(b.task) || a.id.localeCompare(b.id))) {
    const text = resultFor(r.id).text;
    const code = extractTsx(text)?.code ?? "";
    const reply = text.replace(/```[\s\S]*?```/g, "");
    const inComment = comments(code).find((c) => SAMPLE.test(c));
    const inReply = SAMPLE.test(reply) ? reply.match(new RegExp(`[^.\\n]*${SAMPLE.source}[^.\\n]*`, "i"))?.[0] : undefined;
    const first = (inComment ?? inReply ?? "").trim().slice(0, 100).replace(/\|/g, "\\|");
    p(`| ${r.id} | ${r.task} | ${r.k.framing} | ${inComment ? "yes" : "no"} | ${inReply ? "yes" : "no"} | ${first} |`);
  }
  p();
  p("Found by a keyword search (sample, placeholder, example, demo, replace with real data and similar), so it can miss phrasings.");
  p();
}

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
