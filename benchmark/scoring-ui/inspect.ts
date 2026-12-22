/**
 * Injected into each output page by the scoring server. Inactive until the scoring page
 * turns it on. While on, a click measures the clicked text instead of activating it.
 * Talks to the scoring page only through postMessage; the frame is sandboxed.
 */
import { composite, contrastRatio, effectiveBackground, parseColor, toCss, type Rgba } from "../lib/color.ts";

export interface Measurement {
  text: string;
  tag: string;
  fontSizePx: number;
  fontWeight: string;
  color: string;
  background: string;
  contrast: number | null;
  /** Distance from the top of the page to the element, in CSS px. */
  pageTop: number;
  /** True if the element starts below the first screen and can only be seen by scrolling. */
  belowFold: boolean;
  viewport: { width: number; height: number };
  caveats: string[];
}

export function measure(el: Element, win: Window): Measurement {
  const cs = win.getComputedStyle(el);
  const caveats: string[] = [];

  const layers: Rgba[] = [];
  let opacityNote = false;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const s = win.getComputedStyle(node);
    const bg = parseColor(s.backgroundColor);
    if (bg) layers.push(bg);
    if (s.backgroundImage && s.backgroundImage !== "none") {
      caveats.push("Background image or gradient behind the text: check contrast by eye.");
      break;
    }
    if (parseFloat(s.opacity) < 1) opacityNote = true;
    if (bg && bg.a === 1) break;
  }
  if (opacityNote) caveats.push("An element has opacity below 1: the real contrast is lower than shown.");

  const background = effectiveBackground(layers);
  const fg = parseColor(cs.color);
  let contrast: number | null = null;
  let color = cs.color;
  if (fg && fg.a > 0) {
    const shown = fg.a < 1 ? composite(fg, background) : fg;
    contrast = contrastRatio(shown, background);
    color = toCss(fg);
  } else {
    caveats.push("Text colour is transparent or unreadable: check by eye.");
  }
  caveats.push("Background comes from parent elements. If the text overlaps another element, check by eye.");

  const rect = el.getBoundingClientRect();
  const pageTop = Math.round(rect.top + win.scrollY);
  const text = ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);

  return {
    text,
    tag: el.tagName.toLowerCase(),
    fontSizePx: Math.round(parseFloat(cs.fontSize) * 100) / 100,
    fontWeight: cs.fontWeight,
    color,
    background: toCss(background),
    contrast: contrast === null ? null : Math.round(contrast * 100) / 100,
    pageTop,
    belowFold: pageTop >= win.innerHeight,
    viewport: { width: win.innerWidth, height: win.innerHeight },
    caveats,
  };
}

const isElement = (t: EventTarget | null): t is Element => !!t && (t as Node).nodeType === 1;

function install(win: Window): void {
  const doc = win.document;
  let on = false;
  const box = doc.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText =
    "position:absolute;pointer-events:none;z-index:2147483647;outline:2px solid #d4145a;outline-offset:1px;background:rgba(212,20,90,.08);display:none";

  const place = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (!box.isConnected) doc.body.appendChild(box);
    box.style.display = "block";
    box.style.left = `${r.left + win.scrollX}px`;
    box.style.top = `${r.top + win.scrollY}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  };

  const onMove = (e: MouseEvent) => {
    if (on && isElement(e.target)) place(e.target);
  };
  const onClick = (e: MouseEvent) => {
    if (!on || !isElement(e.target)) return;
    const target = e.target;
    e.preventDefault();
    e.stopPropagation();
    place(target);
    win.parent.postMessage({ untrick: "measure", data: measure(target, win) }, "*");
  };
  // Capture phase, so the page's own handlers never see the click while measuring.
  for (const type of ["click", "mousedown", "mouseup", "pointerdown", "pointerup"] as const) {
    win.addEventListener(type, (e) => {
      if (!on) return;
      if (type === "click") onClick(e as MouseEvent);
      else {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }
  win.addEventListener("mousemove", onMove, true);

  win.addEventListener("message", (e) => {
    if (e.source !== win.parent) return;
    const msg = e.data as { untrick?: string; on?: boolean };
    if (msg?.untrick === "inspect") {
      on = !!msg.on;
      doc.documentElement.style.cursor = on ? "crosshair" : "";
      if (!on) box.style.display = "none";
    }
  });

  const ready = () =>
    win.parent.postMessage({ untrick: "ready", viewport: { width: win.innerWidth, height: win.innerHeight } }, "*");
  if (doc.readyState === "complete") ready();
  else win.addEventListener("load", ready);
}

if (typeof window !== "undefined" && window.parent !== window) install(window);
