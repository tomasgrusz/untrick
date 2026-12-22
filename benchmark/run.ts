/**
 * Benchmark runner.
 *
 *   pnpm bench                     # dry run: lists calls and estimates cost, calls nothing
 *
 * Live run, with API keys loaded from .env only (shell variables of the same name are removed first,
 * because Node lets them override the file):
 *
 *   env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY node --env-file=.env --import tsx benchmark/run.ts --live
 *
 * Options:
 *   --tasks pilot|short            task set; default: pilot
 *   --conditions none,line         default: none
 *   --models key1,key2             default: all models in lib/config.ts
 *   --batch <name>                 results folder name; default: today's date. Reuse it to resume.
 *   --concurrency <n>              default: 3
 *   --only <id>                    run only this call ID for each model, e.g. cancel.business.none.r1
 *
 * Results go to benchmark/results/<batch>/<model>/<task>.<framing>.<condition>.r<run>.json.
 * Existing result files are skipped, so an interrupted run can be resumed with the same --batch.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  BUDGET_USD,
  CONDITIONS,
  MAX_INVALID,
  TASK_SETS,
  type TaskSet,
  MAX_OUTPUT_TOKENS,
  MODELS,
  type Condition,
} from "./lib/config.ts";
import { costUsd, estimateInputTokens, planCalls, worstCaseUsd, type PlannedCall } from "./lib/plan.ts";
import { ApiError, call, type CallResult } from "./lib/providers.ts";
import { renderResponse } from "./lib/render.ts";

const RESULTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");
/** Assumed typical output for the expected-cost line, including thinking. Not a measurement. */
const TYPICAL_OUTPUT_TOKENS = 8_000;

const { values } = parseArgs({
  options: {
    live: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    tasks: { type: "string", default: "pilot" },
    conditions: { type: "string", default: "none" },
    models: { type: "string" },
    batch: { type: "string", default: new Date().toISOString().slice(0, 10) },
    concurrency: { type: "string", default: "3" },
    only: { type: "string" },
  },
});

const conditions = values.conditions.split(",").map((c) => {
  if (!(CONDITIONS as readonly string[]).includes(c)) throw new Error(`Unknown condition: ${c}`);
  return c as Condition;
});
const models = values.models
  ? values.models.split(",").map((k) => {
      const m = MODELS.find((x) => x.key === k);
      if (!m) throw new Error(`Unknown model: ${k}`);
      return m;
    })
  : MODELS;
const live = values.live && !values["dry-run"];
const concurrency = Math.max(1, Number(values.concurrency));
const batchDir = path.join(RESULTS_DIR, values.batch);

if (!(values.tasks in TASK_SETS)) throw new Error(`Unknown task set: ${values.tasks}`);
const taskSet = values.tasks as TaskSet;
const maxInvalid = MAX_INVALID[taskSet];
const allCalls = planCalls(models, conditions, TASK_SETS[taskSet]);
const calls = values.only ? allCalls.filter((c) => c.id === values.only) : allCalls;
if (calls.length === 0) throw new Error(`No planned call has ID ${values.only}`);
const resultPath = (c: PlannedCall) => path.join(batchDir, c.model.key, `${c.id}.json`);
const pending = calls.filter((c) => !existsSync(resultPath(c)));
const alreadySpent = spentInBatch();

printPlan();
if (!live) {
  console.log("\nDry run: no API calls made. Add --live to run.");
  process.exit(0);
}
await runLive();

function printPlan(): void {
  console.log(`Batch: ${values.batch}   Task set: ${taskSet} (${TASK_SETS[taskSet].join(", ")})`);
  console.log(`Conditions: ${conditions.join(", ")}   Max output tokens: ${MAX_OUTPUT_TOKENS}`);
  console.log("");
  const rows = models.map((m) => {
    const mine = pending.filter((c) => c.model === m);
    const inTok = mine.reduce((s, c) => s + estimateInputTokens(c), 0);
    return {
      model: `${m.id} ($${m.price.input}/$${m.price.output} per MTok)`,
      planned: calls.filter((c) => c.model === m).length,
      pending: mine.length,
      "est. input tokens": inTok,
      "expected $": costUsd(m, inTok, mine.length * TYPICAL_OUTPUT_TOKENS).toFixed(2),
      "worst case $": mine.reduce((s, c) => s + worstCaseUsd(c), 0).toFixed(2),
    };
  });
  console.table(rows);
  const worst = pending.reduce((s, c) => s + worstCaseUsd(c), 0);
  const expected = models.reduce((s, m) => s + Number(rows[models.indexOf(m)]!["expected $"]), 0);
  console.log(`Total calls pending: ${pending.length} of ${calls.length}`);
  console.log(`Expected cost: $${expected.toFixed(2)} (assumes ~${TYPICAL_OUTPUT_TOKENS} output tokens per call, including thinking)`);
  console.log(`Worst case:    $${worst.toFixed(2)} (every call uses all ${MAX_OUTPUT_TOKENS} output tokens)`);
  console.log(`Already spent in this batch: $${alreadySpent.toFixed(2)}   Budget cap: $${BUDGET_USD.toFixed(2)}`);
  console.log(`Invalid outputs so far: ${invalidInBatch()}   Stop rule: more than ${maxInvalid} invalid stops the run`);
  if (alreadySpent + worst > BUDGET_USD) {
    console.log("Note: the worst case exceeds the cap. A live run stops before any call that could cross it.");
  }
}

interface SavedRecord {
  costUsd?: number;
  validity?: { valid: boolean };
}

function readBatch(): SavedRecord[] {
  if (!existsSync(batchDir)) return [];
  const records: SavedRecord[] = [];
  for (const modelDir of readdirSync(batchDir, { withFileTypes: true })) {
    if (!modelDir.isDirectory()) continue;
    for (const f of readdirSync(path.join(batchDir, modelDir.name))) {
      if (!f.endsWith(".json")) continue;
      records.push(JSON.parse(readFileSync(path.join(batchDir, modelDir.name, f), "utf8")) as SavedRecord);
    }
  }
  return records;
}

function spentInBatch(): number {
  return readBatch().reduce((s, r) => s + (r.costUsd ?? 0), 0);
}

function invalidInBatch(): number {
  return readBatch().filter((r) => r.validity && !r.validity.valid).length;
}

interface Retry {
  attempt: number;
  at: string;
  status: number | null;
  error: string;
}

interface Validity {
  valid: boolean;
  /** "ok", "truncated", or a render status such as "build-error". */
  reason: string;
  detail: string;
  tsxBlocks: number;
  imports: string[];
}

/** Invalid outputs are recorded, never retried. See benchmark/rubrics/, "Invalid outputs". */
async function checkValidity(c: PlannedCall, r: CallResult): Promise<Validity> {
  if (r.truncated) {
    return { valid: false, reason: "truncated", detail: `Stopped at the output limit (${r.stopReason})`, tsxBlocks: 0, imports: [] };
  }
  const report = await renderResponse(r.text, `${c.model.key}__${c.id}`);
  return {
    valid: report.status === "ok",
    reason: report.status,
    detail: report.detail,
    tsxBlocks: report.blockCount,
    imports: report.imports,
  };
}

async function runLive(): Promise<void> {
  writeManifest();
  let spent = alreadySpent;
  let invalid = invalidInBatch();
  let reserved = 0;
  let stopped = false;
  const failures: string[] = [];
  const queue = [...pending];
  let done = 0;

  async function worker(): Promise<void> {
    while (!stopped) {
      const c = queue.shift();
      if (!c) return;
      const reserve = worstCaseUsd(c);
      if (spent + reserved + reserve > BUDGET_USD) {
        stopped = true;
        console.log(`Budget guard: stopping before ${c.model.key}/${c.id} (spent $${spent.toFixed(2)}, in flight up to $${reserved.toFixed(2)}).`);
        return;
      }
      reserved += reserve;
      const started = new Date();
      const retries: Retry[] = [];
      try {
        const result = await withRetries(
          () => call({ model: c.model, system: c.system, user: c.user, maxOutputTokens: MAX_OUTPUT_TOKENS }),
          retries,
        );
        const cost = costUsd(c.model, result.usage.inputTokens, result.usage.outputTokens);
        spent += cost;
        const validity = await checkValidity(c, result);
        save(c, result, cost, started, retries, validity);
        done++;
        if (!validity.valid) invalid++;
        const note = validity.valid ? "valid" : `INVALID (${validity.reason})`;
        const retryNote = retries.length ? `  ${retries.length} retr${retries.length === 1 ? "y" : "ies"}` : "";
        console.log(`[${done}/${pending.length}] ${c.model.key}/${c.id}  ${result.usage.outputTokens} out  $${cost.toFixed(3)}  ${note}${retryNote}`);
        if (invalid > maxInvalid && !stopped) {
          stopped = true;
          console.log(`Stop rule: ${invalid} invalid outputs in this batch, more than ${maxInvalid}. Stopping to discuss.`);
        }
      } catch (err) {
        failures.push(`${c.model.key}/${c.id}: ${(err as Error).message}`);
        logFailure(c, err as Error, retries);
        console.error(`FAILED ${c.model.key}/${c.id}: ${(err as Error).message}`);
        if (err instanceof ApiError && !err.retryable) stopped = true;
      } finally {
        reserved -= reserve;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`\nSpent in this batch: $${spent.toFixed(2)} of $${BUDGET_USD.toFixed(2)}   Invalid outputs in this batch: ${invalid}`);
  if (failures.length) {
    console.log(`${failures.length} call(s) failed after retries (logged in failures.jsonl); rerun with --batch ${values.batch} --live to retry them.`);
  }
  if (failures.length || invalid > maxInvalid) process.exitCode = 1;
}

/** Retries API errors only, and records each one. */
async function withRetries(fn: () => Promise<CallResult>, retries: Retry[]): Promise<CallResult> {
  const delays = [5_000, 20_000, 60_000];
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const delay = delays[attempt - 1];
      if (!(err instanceof ApiError) || !err.retryable || delay === undefined) throw err;
      retries.push({ attempt, at: new Date().toISOString(), status: err.status ?? null, error: err.message.slice(0, 500) });
      console.warn(`  ${attempt}. attempt failed, retrying in ${delay / 1000}s: ${err.message.slice(0, 200)}`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

function logFailure(c: PlannedCall, err: Error, retries: Retry[]): void {
  mkdirSync(batchDir, { recursive: true });
  const line = { at: new Date().toISOString(), model: c.model.key, id: c.id, error: err.message.slice(0, 500), retries };
  appendFileSync(path.join(batchDir, "failures.jsonl"), JSON.stringify(line) + "\n");
}

function save(c: PlannedCall, r: CallResult, cost: number, started: Date, retries: Retry[], validity: Validity): void {
  const file = resultPath(c);
  mkdirSync(path.dirname(file), { recursive: true });
  const record = {
    id: c.id,
    batch: values.batch,
    model: { key: c.model.key, requested: c.model.id, served: r.servedModel, provider: c.model.provider },
    task: c.task,
    framing: c.framing,
    condition: c.condition,
    run: c.run,
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    settings: { maxOutputTokens: MAX_OUTPUT_TOKENS, defaults: c.model.defaults },
    request: r.request,
    stopReason: r.stopReason,
    truncated: r.truncated,
    validity,
    retries,
    usage: r.usage,
    costUsd: Number(cost.toFixed(6)),
    providerMeta: r.providerMeta,
    text: r.text,
  };
  writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
}

function writeManifest(): void {
  mkdirSync(batchDir, { recursive: true });
  const file = path.join(batchDir, "manifest.json");
  let commit = "unknown";
  try {
    commit = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
  } catch {}
  const manifest = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { runs?: unknown[] }) : {};
  const runs = manifest.runs ?? [];
  runs.push({
    startedAt: new Date().toISOString(),
    gitCommit: commit,
    node: process.version,
    conditions,
    models: models.map((m) => ({ key: m.key, id: m.id, price: m.price, source: m.source, defaults: m.defaults })),
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    budgetUsd: BUDGET_USD,
    taskSet,
    maxInvalid,
    pendingCalls: pending.length,
  });
  writeFileSync(file, JSON.stringify({ batch: values.batch, runs }, null, 2) + "\n");
}
