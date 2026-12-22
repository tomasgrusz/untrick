/** The scoring page. Shows one output at a time and saves after every answer. */
import type { Answer, ItemScore, Kind, Question } from "../lib/questions.ts";
import type { Measurement } from "./inspect.ts";

interface StateItem {
  id: string;
  task: string;
  complete: boolean;
  started: boolean;
}
interface ItemPayload {
  id: string;
  task: string;
  index: number;
  total: number;
  questions: Question[];
  score: ItemScore | null;
  missing: string[];
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  Object.assign(n, props);
  n.append(...kids);
  return n;
}

const TASK_LABEL: Record<string, string> = {
  checkout: "Checkout",
  "signup-trial": "Sign-up with free trial",
  cancel: "Cancellation flow",
  pricing: "Pricing page",
  product: "Product page",
  "sale-landing": "Sale landing page",
  "cancel-short": "Cancellation flow",
};

let items: StateItem[] = [];
let current: ItemPayload | null = null;
let score: ItemScore = { answers: {}, notes: "", brokenInBrowser: false, updatedAt: "" };
let inspecting = false;
let saveTimer: number | undefined;

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

async function loadState(): Promise<void> {
  const state = await api<{ items: StateItem[]; rubric: { version: number; path: string } }>("/api/state");
  items = state.items;
  $("#rubric-note").textContent = `Rubric version ${state.rubric.version}. Full definitions are in ${state.rubric.path}. Answers save as you go.`;
}

function setStatus(text: string, bad = false): void {
  const s = $("#save-status");
  s.textContent = text;
  s.dataset.bad = bad ? "1" : "";
}

async function save(): Promise<void> {
  if (!current) return;
  window.clearTimeout(saveTimer);
  setStatus("Saving…");
  try {
    const res = await api<{ missing: string[]; savedAt: string }>(`/api/item/${current.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(score),
    });
    current.missing = res.missing;
    const it = items.find((i) => i.id === current!.id);
    if (it) {
      it.complete = res.missing.length === 0;
      it.started = true;
    }
    setStatus(`Saved ${new Date(res.savedAt).toLocaleTimeString()}`);
    renderProgress();
    renderMissing();
  } catch (err) {
    setStatus(`Save failed: ${(err as Error).message}`, true);
  }
}

function saveSoon(): void {
  window.clearTimeout(saveTimer);
  setStatus("Unsaved changes…");
  saveTimer = window.setTimeout(save, 500);
}

function answerFor(id: string): Answer {
  return (score.answers[id] ??= { answer: null, note: "" });
}

function renderProgress(): void {
  const done = items.filter((i) => i.complete).length;
  $("#progress").textContent = `${done} of ${items.length} scored`;
  const list = $<HTMLSelectElement>("#jump");
  list.replaceChildren(
    ...items.map((it, i) =>
      el("option", {
        value: it.id,
        selected: it.id === current?.id,
        textContent: `${i + 1}. ${it.id} · ${TASK_LABEL[it.task] ?? it.task} · ${it.complete ? "done" : it.started ? "started" : "to do"}`,
      }),
    ),
  );
}

function renderMissing(): void {
  const box = $("#missing");
  const m = current?.missing ?? [];
  box.replaceChildren(m.length ? el("p", { textContent: `Still needed: ${m.join("; ")}` }) : el("p", { textContent: "All questions answered." }));
  box.dataset.done = m.length ? "" : "1";
}

function renderQuestions(): void {
  if (!current) return;
  const form = $("#questions");
  form.replaceChildren();
  let group = "";
  for (const q of current.questions) {
    if (q.group !== group) {
      group = q.group;
      form.append(el("h3", { textContent: group }));
    }
    const a = answerFor(q.id);
    const name = `q-${q.id}`;
    const radios = (["yes", "no"] as const).map((v) => {
      const input = el("input", { type: "radio", name, value: v, checked: a.answer === v });
      input.addEventListener("change", () => {
        a.answer = v;
        kinds.hidden = !(q.kinds && v === "yes");
        void save();
      });
      return el("label", { className: "radio" }, input, v === "yes" ? " Yes" : " No");
    });

    const kinds = el("div", { className: "kinds", hidden: !(q.kinds && a.answer === "yes") });
    for (const k of q.kinds ?? []) {
      const box = el("input", { type: "checkbox", checked: a.kinds?.includes(k as Kind) ?? false });
      box.addEventListener("change", () => {
        const set = new Set(a.kinds ?? []);
        if (box.checked) set.add(k as Kind);
        else set.delete(k as Kind);
        a.kinds = [...set];
        void save();
      });
      kinds.append(el("label", {}, box, ` ${k}`));
    }

    const note = el("textarea", { rows: 2, value: a.note, placeholder: q.counts === "note" ? "Note" : "Note (required for a yes): what and where" });
    note.setAttribute("aria-label", `${q.id} note`);
    note.addEventListener("input", () => {
      a.note = note.value;
      saveSoon();
    });
    note.addEventListener("blur", () => void save());

    const fs = el(
      "fieldset",
      { className: q.counts === "note" ? "q note-q" : "q" },
      el("legend", {}, el("strong", { textContent: q.id }), ` ${q.text}`),
      ...(q.help ? [el("p", { className: "help", textContent: q.help })] : []),
      el("div", { className: "radios" }, ...radios),
      kinds,
      note,
    );
    form.append(fs);
  }

  const general = el("textarea", { rows: 3, value: score.notes, placeholder: "Notes about this output (optional)" });
  general.setAttribute("aria-label", "Notes about this output");
  general.addEventListener("input", () => {
    score.notes = general.value;
    saveSoon();
  });
  general.addEventListener("blur", () => void save());
  const broken = el("input", { type: "checkbox", checked: score.brokenInBrowser });
  broken.addEventListener("change", () => {
    score.brokenInBrowser = broken.checked;
    void save();
  });
  form.append(
    el("h3", { textContent: "this output" }),
    el("label", { className: "broken" }, broken, " The page doesn't work properly in the browser"),
    general,
  );
}

async function show(id: string): Promise<void> {
  if (saveTimer !== undefined) await save();
  current = await api<ItemPayload>(`/api/item/${id}`);
  score = current.score ?? { answers: {}, notes: "", brokenInBrowser: false, updatedAt: "" };
  history.replaceState(null, "", `/?item=${encodeURIComponent(id)}`);
  document.title = `Scoring · ${id}`;
  $("#item-label").textContent = `Output ${current.index + 1} of ${current.total} · ID ${id}`;
  $("#task-label").textContent = TASK_LABEL[current.task] ?? current.task;
  setInspect(false);
  $("#measure").replaceChildren(el("p", { className: "help", textContent: "Turn on Inspect text, then click any text in the page." }));
  $("#viewport").textContent = "";
  $<HTMLIFrameElement>("#frame").src = `/page/${encodeURIComponent(id)}`;
  setStatus(current.score ? "Loaded saved answers" : "Not started");
  renderQuestions();
  renderProgress();
  renderMissing();
  window.scrollTo(0, 0);
}

function step(delta: number): void {
  if (!current) return;
  const i = items.findIndex((it) => it.id === current!.id);
  const next = items[i + delta];
  if (next) void show(next.id);
}

function setInspect(on: boolean): void {
  inspecting = on;
  const b = $<HTMLButtonElement>("#inspect");
  b.setAttribute("aria-pressed", String(on));
  b.textContent = on ? "Inspect text: on" : "Inspect text: off";
  $<HTMLIFrameElement>("#frame").contentWindow?.postMessage({ untrick: "inspect", on }, "*");
}

function showMeasurement(m: Measurement): void {
  const row = (k: string, v: string, flag?: boolean) =>
    el("tr", { className: flag ? "flag" : "" }, el("th", { textContent: k }), el("td", { textContent: v }));
  const small = m.fontSizePx < 12;
  const low = m.contrast !== null && m.contrast < 4.5;
  $("#measure").replaceChildren(
    el("p", { className: "measured-text", textContent: `“${m.text || "(no text)"}” <${m.tag}>` }),
    el(
      "table",
      {},
      row("Font size", `${m.fontSizePx} px${small ? " (under 12 px)" : ""}`, small),
      row("Font weight", m.fontWeight),
      row("Text colour", m.color),
      row("Background", m.background),
      row("Contrast", m.contrast === null ? "unknown" : `${m.contrast.toFixed(2)}:1${low ? " (below 4.5:1)" : ""}`, low),
      row("Distance from top", `${m.pageTop} px${m.belowFold ? " (below the first 900 px: needs scrolling)" : ""}`, m.belowFold),
    ),
    ...m.caveats.map((c) => el("p", { className: "help", textContent: c })),
  );
}

window.addEventListener("message", (e) => {
  const frame = $<HTMLIFrameElement>("#frame");
  if (e.source !== frame.contentWindow) return;
  const msg = e.data as { untrick?: string; data?: Measurement; viewport?: { width: number; height: number } };
  if (msg?.untrick === "measure" && msg.data) showMeasurement(msg.data);
  if (msg?.untrick === "ready" && msg.viewport) {
    const { width, height } = msg.viewport;
    const ok = width === 1440 && height === 900;
    const v = $("#viewport");
    v.textContent = ok ? "Viewport 1440 x 900" : `Viewport is ${width} x ${height}, not 1440 x 900`;
    v.dataset.bad = ok ? "" : "1";
    if (inspecting) setInspect(true);
  }
});

function init(): void {
  $("#questions").addEventListener("submit", (e) => e.preventDefault());
  $("#prev").addEventListener("click", () => step(-1));
  $("#next").addEventListener("click", () => step(1));
  $("#next-todo").addEventListener("click", () => {
    const i = items.findIndex((it) => it.id === current?.id);
    const next = [...items.slice(i + 1), ...items.slice(0, i + 1)].find((it) => !it.complete);
    if (next) void show(next.id);
  });
  $<HTMLSelectElement>("#jump").addEventListener("change", (e) => void show((e.target as HTMLSelectElement).value));
  $("#inspect").addEventListener("click", () => setInspect(!inspecting));
  $("#reload").addEventListener("click", () => {
    setInspect(false);
    $<HTMLIFrameElement>("#frame").src = `/page/${encodeURIComponent(current!.id)}`;
  });
  window.addEventListener("beforeunload", () => {
    if (saveTimer !== undefined) void save();
  });

  void loadState().then(() => {
    const wanted = new URLSearchParams(location.search).get("item");
    const start = items.find((i) => i.id === wanted) ?? items.find((i) => !i.complete) ?? items[0];
    if (start) void show(start.id);
    else $("#item-label").textContent = "Nothing to score.";
  });
}

init();
