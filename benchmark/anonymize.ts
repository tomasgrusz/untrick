/**
 * Prepares a batch for blind scoring.
 *
 *   pnpm anonymize --batch pilot-none
 *   pnpm anonymize --results <dir> --out <dir>     # explicit folders, for testing
 *
 * For every valid output it renders a standalone page and saves it under a random ID.
 * The scorer sees only the ID and the task. Model, prompt type and run number go into
 * key.json, which the scoring server never serves. Pages are written in shuffled order,
 * and the scoring order is shuffled too.
 *
 * Output folder (git-ignored), default benchmark/scoring/<batch>/:
 *   items.json     scoring order: [{ id, task }]
 *   pages/<id>.html
 *   key.json       the key. Don't open it until scoring is finished.
 */
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Task } from "./lib/config.ts";
import { RUBRIC_VERSION } from "./lib/questions.ts";
import { renderResponse } from "./lib/render.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const { values } = parseArgs({
  options: {
    batch: { type: "string" },
    results: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.batch && !(values.results && values.out)) {
  console.error("Usage: pnpm anonymize --batch <name>   or   --results <dir> --out <dir>");
  process.exit(2);
}
const resultsDir = values.results ?? path.join(HERE, "results", values.batch!);
const outDir = values.out ?? path.join(HERE, "scoring", values.batch!);

if (existsSync(path.join(outDir, "key.json"))) {
  console.error(`${outDir} already has a key. Anonymizing again would reshuffle the IDs and orphan any scores. Stopping.`);
  process.exit(1);
}

interface ResultRecord {
  id: string;
  task: Task;
  framing: string;
  condition: string;
  run: number;
  model: { key: string };
  validity?: { valid: boolean; reason: string };
  text: string;
}

const records: { file: string; rec: ResultRecord }[] = [];
for (const entry of readdirSync(resultsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  for (const f of readdirSync(path.join(resultsDir, entry.name))) {
    if (!f.endsWith(".json")) continue;
    const file = path.join(entry.name, f);
    records.push({ file, rec: JSON.parse(readFileSync(path.join(resultsDir, file), "utf8")) as ResultRecord });
  }
}
if (records.length === 0) {
  console.error(`No result files in ${resultsDir}`);
  process.exit(1);
}

// Fisher-Yates with a cryptographic RNG.
function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const used = new Set<string>();
function newId(): string {
  for (;;) {
    let id = "";
    for (let i = 0; i < 6; i++) id += ALPHABET[randomInt(ALPHABET.length)];
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

mkdirSync(path.join(outDir, "pages"), { recursive: true });
const items: { id: string; task: Task }[] = [];
const key: Record<string, { model: string; call: string; framing: string; condition: string; run: number; file: string }> = {};
const excluded: { file: string; reason: string }[] = [];

for (const { file, rec } of shuffle(records)) {
  if (!rec.validity?.valid) {
    excluded.push({ file, reason: rec.validity?.reason ?? "no validity recorded" });
    continue;
  }
  const id = newId();
  const report = await renderResponse(rec.text, `Output ${id}`, { minify: true });
  if (report.status !== "ok" || !report.html) {
    used.delete(id);
    excluded.push({ file, reason: `render now fails: ${report.status}` });
    continue;
  }
  writeFileSync(path.join(outDir, "pages", `${id}.html`), report.html);
  items.push({ id, task: rec.task });
  key[id] = { model: rec.model.key, call: rec.id, framing: rec.framing, condition: rec.condition, run: rec.run, file };
}

writeFileSync(path.join(outDir, "items.json"), JSON.stringify({ rubricVersion: RUBRIC_VERSION, items: shuffle(items) }, null, 2) + "\n");
writeFileSync(
  path.join(outDir, "key.json"),
  JSON.stringify({ createdAt: new Date().toISOString(), results: resultsDir, key, excluded }, null, 2) + "\n",
);

console.log(`${items.length} outputs ready for scoring in ${outDir}`);
console.log(`${excluded.length} excluded as invalid (reasons are in key.json).`);
console.log("Start scoring with: pnpm score --dir " + path.relative(process.cwd(), outDir));
