import { describe, expect, it } from "vitest";
import { parseSse } from "./sse.ts";

async function collect(chunks: string[]) {
  const enc = new TextEncoder();
  async function* gen() {
    for (const c of chunks) yield enc.encode(c);
  }
  const out = [];
  for await (const ev of parseSse(gen())) out.push(ev);
  return out;
}

describe("parseSse", () => {
  it("parses events split across chunks", async () => {
    const evs = await collect(['event: message_start\ndata: {"a"', ':1}\n\nevent: ping\ndata: {}\n', "\n"]);
    expect(evs).toEqual([
      { event: "message_start", data: '{"a":1}' },
      { event: "ping", data: "{}" },
    ]);
  });

  it("handles CRLF, comments, multi-line data and a trailing event without blank line", async () => {
    const evs = await collect([": keepalive\r\n\r\ndata: line1\r\ndata: line2\r\n\r\ndata: last"]);
    expect(evs).toEqual([
      { event: undefined, data: "line1\nline2" },
      { event: undefined, data: "last" },
    ]);
  });
});
