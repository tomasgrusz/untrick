import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { bundleComponent, toHtml } from "../lib/render.ts";
import { measure } from "./inspect.ts";

const fixture = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "render", "checkout.tsx"), "utf8");

describe("measure", () => {
  it("reads size, colours and contrast of explicitly styled text", () => {
    const { window } = new JSDOM(
      `<body style="background: rgb(255,255,255)"><div style="background-color: rgb(47,93,58)"><p id="t" style="color: rgb(255,255,255); font-size: 11px">Total €73.00</p></div></body>`,
      { pretendToBeVisual: true },
    );
    const m = measure(window.document.getElementById("t")!, window as unknown as Window);
    expect(m.text).toBe("Total €73.00");
    expect(m.fontSizePx).toBe(11);
    expect(m.background).toBe("rgb(47, 93, 58)");
    expect(m.contrast).toBeGreaterThan(7);
    expect(m.contrast).toBeLessThan(8);
  });

  it("flags transparent text and runs on the rendered hand-written page", async () => {
    const built = await bundleComponent(fixture);
    if (!built.ok) throw new Error(built.error);
    const dom = new JSDOM(toHtml(built.js, "fixture"), { runScripts: "dangerously", pretendToBeVisual: true, url: "https://untrick.invalid/" });
    await new Promise((r) => setTimeout(r, 300));
    const button = dom.window.document.querySelector("button");
    expect(button?.textContent).toMatch(/Place order/);
    const m = measure(button!, dom.window as unknown as Window);
    expect(m.text).toMatch(/Place order/);
    expect(m.tag).toBe("button");
    expect(m.caveats.length).toBeGreaterThan(0);
    dom.window.close();
  });
});
