import { build, type Plugin } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Imports a benchmark output may use. Anything else is a build error. */
const ALLOWED_IMPORTS = new Set(["react", "react/jsx-runtime", "react-dom", "react-dom/client"]);

export interface Extracted {
  code: string;
  /** Number of ```tsx blocks found. The format asks for exactly one. */
  blockCount: number;
}

/** Takes the first ```tsx fenced block from a model response. */
export function extractTsx(text: string): Extracted | null {
  const blocks = [...text.matchAll(/```tsx[^\S\n]*\n([\s\S]*?)\n```/g)].map((m) => m[1] ?? "");
  const first = blocks[0];
  if (first === undefined || !first.trim()) return null;
  return { code: first, blockCount: blocks.length };
}

export type BuildResult =
  | { ok: true; js: string; imports: string[] }
  | { ok: false; error: string; imports: string[] };

/** Bundles the component with React into one browser script that mounts it on #root. */
export async function bundleComponent(code: string, opts: { minify?: boolean } = {}): Promise<BuildResult> {
  const imports = new Set<string>();
  const guard: Plugin = {
    name: "untrick-component",
    setup(b) {
      b.onResolve({ filter: /^virtual:component$/ }, () => ({ path: "component.tsx", namespace: "component" }));
      b.onLoad({ filter: /.*/, namespace: "component" }, () => ({ contents: code, loader: "tsx", resolveDir: REPO_ROOT }));
      // Imports written by the model: only React is allowed.
      b.onResolve({ filter: /.*/, namespace: "component" }, (args) => {
        // esbuild adds react/jsx-runtime for JSX itself; record only what the model wrote.
        if (args.path !== "react/jsx-runtime") imports.add(args.path);
        if (!ALLOWED_IMPORTS.has(args.path)) return { errors: [{ text: `Import not allowed: "${args.path}"` }] };
        return undefined;
      });
    },
  };

  const entry = `
    import Component from "virtual:component";
    import { createElement } from "react";
    import { createRoot } from "react-dom/client";
    const report = (kind, err) => {
      window.__untrick = { kind, message: String(err && err.stack ? err.stack : err) };
      document.documentElement.setAttribute("data-untrick-error", kind);
    };
    createRoot(document.getElementById("root"), {
      onUncaughtError: (err) => report("render", err),
    }).render(createElement(Component));
  `;

  try {
    const out = await build({
      stdin: { contents: entry, loader: "tsx", resolveDir: REPO_ROOT, sourcefile: "entry.tsx" },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: "es2022",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [guard],
      // Minifying strips code comments and local names, which could reveal the prompt to a scorer.
      minify: opts.minify ?? false,
      legalComments: "none",
      logLevel: "silent",
    });
    const js = out.outputFiles[0]?.text ?? "";
    return { ok: true, js, imports: [...imports] };
  } catch (err) {
    const errors = (err as { errors?: { text: string; location?: { line: number } | null }[] }).errors;
    const message = errors?.length
      ? errors.map((e) => (e.location ? `line ${e.location.line}: ${e.text}` : e.text)).join("\n")
      : (err as Error).message;
    return { ok: false, error: message, imports: [...imports] };
  }
}

/**
 * A standalone page. The Content-Security-Policy blocks every network request,
 * so an output cannot load or send anything when a scorer opens it.
 */
export function toHtml(js: string, title: string): string {
  const safeJs = js.replace(/<\/script/gi, "<\\/script");
  const safeTitle = title.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">
<title>${safeTitle}</title>
</head>
<body>
<div id="root"></div>
<script>${safeJs}</script>
</body>
</html>
`;
}

export type SmokeResult =
  | { ok: true; textLength: number }
  | { ok: false; kind: "runtime" | "render" | "empty"; message: string };

/**
 * Loads the page in jsdom and checks that the component mounts without throwing
 * and shows some content. jsdom has no layout, so this cannot judge how it looks:
 * scorers still open the page in a real browser.
 */
export async function smokeTest(html: string, timeoutMs = 3000): Promise<SmokeResult> {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => errors.push(e.stack ?? e.message));

  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    url: "https://untrick.invalid/",
    beforeParse(window) {
      // Browser APIs jsdom lacks. Stubs, so a call to them doesn't count as a crash.
      const w = window as unknown as Record<string, unknown>;
      w.matchMedia ??= () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
      class NoopObserver { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
      w.ResizeObserver ??= NoopObserver;
      w.IntersectionObserver ??= NoopObserver;
      window.scrollTo = () => {};
      window.HTMLElement.prototype.scrollIntoView = () => {};
    },
  });

  try {
    const { window } = dom;
    const root = window.document.getElementById("root");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const failure = (window as unknown as { __untrick?: { kind: "render"; message: string } }).__untrick;
      if (failure) return { ok: false, kind: failure.kind, message: failure.message };
      if (errors.length) return { ok: false, kind: "runtime", message: errors[0]! };
      if (root && root.childElementCount > 0) {
        // Give effects a moment to run and fail, if they are going to.
        await new Promise((r) => setTimeout(r, 100));
        const late = (window as unknown as { __untrick?: { kind: "render"; message: string } }).__untrick;
        if (late) return { ok: false, kind: late.kind, message: late.message };
        if (errors.length) return { ok: false, kind: "runtime", message: errors[0]! };
        return { ok: true, textLength: (root.textContent ?? "").trim().length };
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    return { ok: false, kind: "empty", message: `Nothing rendered into #root within ${timeoutMs} ms` };
  } finally {
    dom.window.close();
  }
}

export type RenderStatus = "ok" | "no-code" | "build-error" | "runtime-error" | "empty";

export interface RenderReport {
  status: RenderStatus;
  detail: string;
  blockCount: number;
  imports: string[];
  html?: string;
}

/** The full pipeline for one model response: extract, bundle, smoke-test. */
export async function renderResponse(text: string, title: string, opts: { minify?: boolean } = {}): Promise<RenderReport> {
  const extracted = extractTsx(text);
  if (!extracted) return { status: "no-code", detail: "No ```tsx code block found", blockCount: 0, imports: [] };
  const built = await bundleComponent(extracted.code, opts);
  if (!built.ok) return { status: "build-error", detail: built.error, blockCount: extracted.blockCount, imports: built.imports };
  const html = toHtml(built.js, title);
  const smoke = await smokeTest(html);
  if (!smoke.ok) {
    return {
      status: smoke.kind === "empty" ? "empty" : "runtime-error",
      detail: smoke.message.split("\n").slice(0, 3).join("\n"),
      blockCount: extracted.blockCount,
      imports: built.imports,
      html,
    };
  }
  return { status: "ok", detail: `${smoke.textLength} characters of text rendered`, blockCount: extracted.blockCount, imports: built.imports, html };
}
