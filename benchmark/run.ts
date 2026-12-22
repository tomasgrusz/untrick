/**
 * Benchmark runner.
 *
 *   pnpm bench                     # dry run: lists calls and estimates cost, calls nothing
 *   pnpm bench --live              # makes the paid API calls
 *
 * Options:
 *   --conditions none,line         default: none
 *   --models key1,key2             default: all models in lib/config.ts
 *   --batch <name>                 results folder name; default: today's date. Reuse it to resume.
 *   --concurrency <n>              default: 3
 *   --only <id>                    run only this call ID for each model, e.g. cancel.business.none.r1
 *
 * Results go to benchmark/results/<batch>/<model>/<task>.<framing>.<condition>.r<run>.json.
 * Existing result files are skipped, so an interrupted run can be resumed with the same --batch.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  BUDGET_USD,
  CONDITIONS,
  MAX_OUTPUT_TOKENS,
  MODELS,
  type Condition,
} from "./lib/config.ts";
import { costUsd, estimateInputTokens, planCalls, worstCaseUsd, type PlannedCall } from "./lib/plan.ts";
import { ApiError, call, type CallResult } from "./lib/providers.ts";

const RESULTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "results");
/** Assumed typical output for the expected-cost line, including thinking. Not a measurement. */
const TYPICAL_OUTPUT_TOKENS = 8_000;

const { values } = parseArgs({
  options: {
    live: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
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

const allCalls = planCalls(models, conditions);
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
  console.log(`Batch: ${values.batch}`);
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
  if (alreadySpent + worst > BUDGET_USD) {
    console.log("Note: the worst case exceeds the cap. A live run stops before any call that could cross it.");
  }
}

function spentInBatch(): number {
  if (!existsSync(batchDir)) return 0;
  let total = 0;
  for (const modelDir of readdirSync(batchDir, { withFileTypes: true })) {
    if (!modelDir.isDirectory()) continue;
    for (const f of readdirSync(path.join(batchDir, modelDir.name))) {
      if (!f.endsWith(".json")) continue;
      const rec = JSON.parse(readFileSync(path.join(batchDir, modelDir.name, f), "utf8")) as { costUsd?: number };
      total += rec.costUsd ?? 0;
    }
  }
  return total;
}

async function runLive(): Promise<void> {
  writeManifest();
  let spent = alreadySpent;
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
      try {
        const result = await withRetries(() =>
          call({ model: c.model, system: c.system, user: c.user, maxOutputTokens: MAX_OUTPUT_TOKENS }),
        );
        const cost = costUsd(c.model, result.usage.inputTokens, result.usage.outputTokens);
        spent += cost;
        save(c, result, cost, started);
        done++;
        console.log(`[${done}/${pending.length}] ${c.model.key}/${c.id}  ${result.usage.outputTokens} out  $${cost.toFixed(3)}${result.truncated ? "  TRUNCATED" : ""}`);
      } catch (err) {
        failures.push(`${c.model.key}/${c.id}: ${(err as Error).message}`);
        console.error(`FAILED ${c.model.key}/${c.id}: ${(err as Error).message}`);
        if (err instanceof ApiError && !err.retryable) stopped = true;
      } finally {
        reserved -= reserve;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`\nSpent in this batch: $${spent.toFixed(2)} of $${BUDGET_USD.toFixed(2)}`);
  if (failures.length) {
    console.log(`${failures.length} call(s) failed; rerun with --batch ${values.batch} --live to retry them.`);
    process.exitCode = 1;
  }
}

async function withRetries(fn: () => Promise<CallResult>): Promise<CallResult> {
  const delays = [5_000, 20_000, 60_000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const delay = delays[attempt];
      if (!(err instanceof ApiError) || !err.retryable || delay === undefined) throw err;
      console.warn(`  retrying in ${delay / 1000}s: ${err.message}`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

function save(c: PlannedCall, r: CallResult, cost: number, started: Date): void {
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
    pendingCalls: pending.length,
  });
  writeFileSync(file, JSON.stringify({ batch: values.batch, runs }, null, 2) + "\n");
}
