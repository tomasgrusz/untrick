import { describe, expect, it } from "vitest";
import { composite, contrastRatio, effectiveBackground, parseColor } from "./color.ts";

const c = (s: string) => parseColor(s)!;

describe("parseColor", () => {
  it("reads rgb, rgba and space-separated forms", () => {
    expect(parseColor("rgb(255, 0, 10)")).toEqual({ r: 255, g: 0, b: 10, a: 1 });
    expect(parseColor("rgba(0, 0, 0, 0.5)")).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor("rgb(0 0 0 / 25%)")).toEqual({ r: 0, g: 0, b: 0, a: 0.25 });
    expect(parseColor("transparent")?.a).toBe(0);
    expect(parseColor("currentcolor")).toBeNull();
  });
});

describe("contrastRatio", () => {
  it("matches known WCAG values", () => {
    expect(contrastRatio(c("rgb(0,0,0)"), c("rgb(255,255,255)"))).toBeCloseTo(21, 5);
    expect(contrastRatio(c("rgb(255,255,255)"), c("rgb(255,255,255)"))).toBeCloseTo(1, 5);
    // #767676 on white is the classic 4.54:1 grey.
    expect(contrastRatio(c("rgb(118,118,118)"), c("rgb(255,255,255)"))).toBeCloseTo(4.54, 2);
    // #777777 on white just fails, at 4.48:1.
    expect(contrastRatio(c("rgb(119,119,119)"), c("rgb(255,255,255)"))).toBeCloseTo(4.48, 2);
  });
});

describe("backgrounds", () => {
  it("layers semi-transparent backgrounds over the white canvas", () => {
    const bg = effectiveBackground([c("rgba(0,0,0,0.5)")]);
    expect(bg.r).toBeCloseTo(127.5, 5);
  });

  it("uses the nearest opaque background and ignores what is behind it", () => {
    const bg = effectiveBackground([c("rgba(0,0,0,0)"), c("rgb(47,93,58)"), c("rgb(255,0,0)")]);
    expect(bg).toEqual({ r: 47, g: 93, b: 58, a: 1 });
  });

  it("composites translucent text over its background", () => {
    const text = composite(c("rgba(0,0,0,0.5)"), c("rgb(255,255,255)"));
    expect(text.r).toBeCloseTo(127.5, 5);
  });
});
