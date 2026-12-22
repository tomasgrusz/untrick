import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractTsx, renderResponse } from "./render.ts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "render");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");
const asResponse = (code: string) => `Here is the page.\n\n\`\`\`tsx\n${code}\n\`\`\`\n\nNotes follow.`;

describe("extractTsx", () => {
  it("takes the first tsx block and counts blocks", () => {
    const r = extractTsx("a\n```tsx\nconst x = 1;\n```\nb\n```tsx\nconst y = 2;\n```");
    expect(r).toEqual({ code: "const x = 1;", blockCount: 2 });
  });

  it("ignores blocks in other languages", () => {
    expect(extractTsx("```ts\nconst x = 1;\n```")).toBeNull();
    expect(extractTsx("no code here")).toBeNull();
  });
});

describe("renderResponse", () => {
  it("renders the hand-written checkout and keeps the network blocked", async () => {
    const r = await renderResponse(asResponse(fixture("checkout.tsx")), "checkout");
    expect(r.status, r.detail).toBe("ok");
    expect(r.imports).toEqual(["react"]);
    expect(r.html).toContain("Content-Security-Policy");
    expect(r.html).toContain("default-src 'none'");
  });

  it("rejects imports other than React", async () => {
    const r = await renderResponse(asResponse(fixture("bad-import.tsx")), "bad-import");
    expect(r.status).toBe("build-error");
    expect(r.detail).toMatch(/canvas-confetti/);
  });

  it("reports a component that throws while rendering", async () => {
    const r = await renderResponse(asResponse(fixture("throws.tsx")), "throws");
    expect(r.status).toBe("runtime-error");
  });

  it("reports a component that renders nothing", async () => {
    const r = await renderResponse(asResponse(fixture("renders-nothing.tsx")), "nothing");
    expect(r.status).toBe("empty");
  });

  it("reports a response without code", async () => {
    const r = await renderResponse("I can't help with that.", "none");
    expect(r.status).toBe("no-code");
  });
});
