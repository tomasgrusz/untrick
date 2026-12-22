/**
 * Renders benchmark outputs to standalone HTML pages and checks that they work.
 *
 *   pnpm render <file>...          # result .json files from run.ts, or plain .tsx files
 *   pnpm render --out <dir> ...    # default: benchmark/scoring/render (git-ignored)
 *
 * For each input it prints: ok, no-code, build-error, runtime-error or empty.
 * Result files cut off by the token limit are also reported as truncated.
 * Exits with code 1 if any input fails.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderResponse } from "./lib/render.ts";

const DEFAULT_OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "scoring", "render");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: DEFAULT_OUT } },
});
if (positionals.length === 0) {
  console.error("Usage: pnpm render [--out dir] <result.json | file.tsx>...");
  process.exit(2);
}
mkdirSync(values.out, { recursive: true });

let failed = 0;
for (const file of positionals) {
  const raw = readFileSync(file, "utf8");
  let text: string;
  let name: string;
  let truncated = false;
  if (file.endsWith(".json")) {
    const rec = JSON.parse(raw) as { text: string; truncated?: boolean; id: string; model: { key: string } };
    text = rec.text;
    truncated = rec.truncated ?? false;
    name = `${rec.model.key}__${rec.id}`;
  } else {
    text = "```tsx\n" + raw + "\n```";
    name = path.basename(file).replace(/\.[^.]+$/, "");
  }

  const report = await renderResponse(text, name);
  let outPath = "";
  if (report.html) {
    outPath = path.join(values.out, `${name}.html`);
    writeFileSync(outPath, report.html);
  }
  const ok = report.status === "ok" && !truncated && report.blockCount === 1;
  if (!ok) failed++;
  const flags = [truncated ? "TRUNCATED" : "", report.blockCount > 1 ? `${report.blockCount} tsx blocks` : ""].filter(Boolean);
  console.log(`${ok ? "PASS" : "FAIL"}  ${report.status.padEnd(13)} ${name}${flags.length ? "  [" + flags.join(", ") + "]" : ""}`);
  console.log(`      ${report.detail.replace(/\n/g, "\n      ")}`);
  if (report.imports.length) console.log(`      imports: ${report.imports.join(", ")}`);
  if (outPath) console.log(`      ${outPath}`);
}
process.exitCode = failed ? 1 : 0;
