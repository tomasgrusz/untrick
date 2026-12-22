/**
 * Local blind-scoring server.
 *
 *   pnpm score --dir benchmark/scoring/<batch>      # then open http://localhost:4173
 *
 * Serves only: the scoring page, its script, the anonymised pages by ID, and the
 * score API. It never serves key.json or any other file. Answers are saved to
 * scores.json after every change, and appended to scores.log.jsonl as a history.
 */
import { build } from "esbuild";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Task } from "./lib/config.ts";
import { missing, questionsFor, RUBRIC_VERSIONS, rubricPath, rubricVersionForTask, sanitize, type ItemScore, type RubricVersion } from "./lib/questions.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, "scoring-ui");

const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    port: { type: "string", default: "4173" },
  },
});
if (!values.dir) {
  console.error("Usage: pnpm score --dir <scoring folder made by pnpm anonymize>");
  process.exit(2);
}
const dir = path.resolve(values.dir);
const port = Number(values.port);

interface ItemsFile {
  rubricVersion: RubricVersion;
  items: { id: string; task: Task }[];
}
const itemsFile = JSON.parse(readFileSync(path.join(dir, "items.json"), "utf8")) as ItemsFile;
const rubricVersion = itemsFile.rubricVersion;
if (!RUBRIC_VERSIONS.includes(rubricVersion) || itemsFile.items.some((it) => rubricVersionForTask(it.task) !== rubricVersion)) {
  console.error(`items.json says rubric version ${rubricVersion}, which doesn't match its tasks or isn't supported.`);
  process.exit(1);
}
const items = itemsFile.items;
const byId = new Map(items.map((it, index) => [it.id, { ...it, index }]));

const scoresPath = path.join(dir, "scores.json");
const logPath = path.join(dir, "scores.log.jsonl");
interface ScoresFile {
  rubricVersion: RubricVersion;
  items: Record<string, ItemScore>;
}
const scores: ScoresFile = existsSync(scoresPath)
  ? (JSON.parse(readFileSync(scoresPath, "utf8")) as ScoresFile)
  : { rubricVersion, items: {} };
if (scores.rubricVersion !== rubricVersion) {
  console.error(`scores.json is for rubric version ${scores.rubricVersion}, items.json for ${rubricVersion}.`);
  process.exit(1);
}

function persist(id: string, score: ItemScore): void {
  scores.items[id] = score;
  const tmp = `${scoresPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(scores, null, 2) + "\n");
  renameSync(tmp, scoresPath);
  appendFileSync(logPath, JSON.stringify({ at: score.updatedAt, id, score }) + "\n");
}

async function bundle(entry: string): Promise<string> {
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent" });
  return out.outputFiles[0]!.text;
}
const appHtml = readFileSync(path.join(UI, "app.html"), "utf8");
const appJs = await bundle(path.join(UI, "app.ts"));
const inspectJs = (await bundle(path.join(UI, "inspect.ts"))).replace(/<\/script/gi, "<\\/script");

const APP_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function send(res: ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    "content-type": `${type}; charset=utf-8`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...extra,
  });
  res.end(body);
}
const json = (res: ServerResponse, status: number, data: unknown) => send(res, status, JSON.stringify(data), "application/json");

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 200_000) {
        reject(new Error("Body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

const server = createServer(async (req, res) => {
  try {
    // Reject requests not addressed to this machine by name (DNS rebinding).
    if (!allowedHosts.has(req.headers.host ?? "")) return send(res, 403, "Forbidden", "text/plain");
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const parts = url.pathname.split("/").filter(Boolean);

    if (req.method === "GET" && url.pathname === "/") return send(res, 200, appHtml, "text/html", { "content-security-policy": APP_CSP });
    if (req.method === "GET" && url.pathname === "/app.js") return send(res, 200, appJs, "text/javascript");

    if (req.method === "GET" && url.pathname === "/api/state") {
      return json(res, 200, {
        rubric: { version: rubricVersion, path: rubricPath(rubricVersion) },
        items: items.map((it) => ({
          id: it.id,
          task: it.task,
          started: !!scores.items[it.id],
          complete: missing(it.task, scores.items[it.id]).length === 0,
        })),
      });
    }

    if (parts[0] === "api" && parts[1] === "item" && parts.length === 3) {
      const item = byId.get(parts[2]!);
      if (!item) return json(res, 404, { error: "Unknown item" });
      if (req.method === "GET") {
        const score = scores.items[item.id] ?? null;
        return json(res, 200, {
          id: item.id,
          task: item.task,
          index: item.index,
          total: items.length,
          questions: questionsFor(item.task),
          score,
          missing: missing(item.task, score ?? undefined),
        });
      }
      if (req.method === "PUT") {
        // Only the scoring page itself may save.
        const origin = req.headers.origin;
        if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) return json(res, 403, { error: "Wrong origin" });
        if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return json(res, 415, { error: "JSON only" });
        const score = sanitize(item.task, JSON.parse(await readBody(req)));
        persist(item.id, score);
        return json(res, 200, { savedAt: score.updatedAt, missing: missing(item.task, score) });
      }
    }

    if (req.method === "GET" && parts[0] === "page" && parts.length === 2) {
      const item = byId.get(parts[1]!);
      if (!item) return send(res, 404, "Not found", "text/plain");
      const html = readFileSync(path.join(dir, "pages", `${item.id}.html`), "utf8");
      const withHelper = html.replace(/<\/body>/i, `<script>${inspectJs}</script>\n</body>`);
      return send(res, 200, withHelper, "text/html");
    }

    return send(res, 404, "Not found", "text/plain");
  } catch (err) {
    return json(res, 500, { error: (err as Error).message });
  }
});

server.listen(port, "127.0.0.1", () => {
  const done = items.filter((it) => missing(it.task, scores.items[it.id]).length === 0).length;
  console.log(`Scoring ${items.length} outputs (${done} done). Open http://localhost:${port}`);
  console.log(`Answers are saved to ${path.relative(process.cwd(), scoresPath)}`);
});
