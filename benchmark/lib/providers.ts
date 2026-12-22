import { ANTHROPIC_VERSION, type ModelConfig } from "./config.ts";
import { parseSse } from "./sse.ts";

export interface CallInput {
  model: ModelConfig;
  system: string | undefined;
  user: string;
  maxOutputTokens: number;
}

export interface CallResult {
  /** Exact request body sent, without credentials. */
  request: Record<string, unknown>;
  text: string;
  /** Model version the provider reports having served. */
  servedModel: string;
  stopReason: string;
  /** True when the output hit the token limit. */
  truncated: boolean;
  usage: { inputTokens: number; outputTokens: number; reasoningTokens: number | null };
  /** Provider-reported settings and IDs, kept verbatim. */
  providerMeta: Record<string, unknown>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 15 * 60 * 1000;

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ApiError(`Network error: ${(err as Error).message}`, undefined, true);
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status >= 500;
    throw new ApiError(`HTTP ${res.status}: ${text.slice(0, 500)}`, res.status, retryable);
  }
  return res;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new ApiError(`${name} is not set`, undefined, false);
  return v;
}

export async function callAnthropic(input: CallInput): Promise<CallResult> {
  const request: Record<string, unknown> = {
    model: input.model.id,
    max_tokens: input.maxOutputTokens,
    stream: true,
    messages: [{ role: "user", content: input.user }],
  };
  if (input.system !== undefined) request.system = input.system;

  const res = await post(
    "https://api.anthropic.com/v1/messages",
    { "x-api-key": requireEnv("ANTHROPIC_API_KEY"), "anthropic-version": ANTHROPIC_VERSION },
    request,
  );

  let text = "";
  let servedModel = "";
  let messageId = "";
  let stopReason = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let stopDetails: unknown = null;

  for await (const ev of parseSse(res.body as unknown as AsyncIterable<Uint8Array>)) {
    const data = JSON.parse(ev.data) as Record<string, any>;
    switch (data.type) {
      case "message_start":
        servedModel = data.message.model;
        messageId = data.message.id;
        inputTokens = data.message.usage?.input_tokens ?? 0;
        break;
      case "content_block_delta":
        if (data.delta?.type === "text_delta") text += data.delta.text;
        break;
      case "message_delta":
        stopReason = data.delta?.stop_reason ?? stopReason;
        stopDetails = data.delta?.stop_details ?? stopDetails;
        outputTokens = data.usage?.output_tokens ?? outputTokens;
        break;
      case "error":
        throw new ApiError(`Stream error: ${JSON.stringify(data.error)}`, undefined, data.error?.type === "overloaded_error");
    }
  }
  if (!stopReason) throw new ApiError("Stream ended without a stop reason", undefined, true);

  return {
    request,
    text,
    servedModel,
    stopReason,
    truncated: stopReason === "max_tokens",
    usage: { inputTokens, outputTokens, reasoningTokens: null },
    providerMeta: { id: messageId, anthropicVersion: ANTHROPIC_VERSION, stopDetails },
  };
}

export async function callOpenAI(input: CallInput): Promise<CallResult> {
  const request: Record<string, unknown> = {
    model: input.model.id,
    max_output_tokens: input.maxOutputTokens,
    stream: true,
    store: false,
    input: input.user,
  };
  if (input.system !== undefined) request.instructions = input.system;

  const res = await post(
    "https://api.openai.com/v1/responses",
    { authorization: `Bearer ${requireEnv("OPENAI_API_KEY")}` },
    request,
  );

  let final: Record<string, any> | undefined;
  for await (const ev of parseSse(res.body as unknown as AsyncIterable<Uint8Array>)) {
    if (ev.data === "[DONE]") break;
    const data = JSON.parse(ev.data) as Record<string, any>;
    if (data.type === "response.completed" || data.type === "response.incomplete") final = data.response;
    else if (data.type === "response.failed") {
      throw new ApiError(`Response failed: ${JSON.stringify(data.response?.error)}`, undefined, true);
    } else if (data.type === "error") {
      throw new ApiError(`Stream error: ${JSON.stringify(data)}`, undefined, false);
    }
  }
  if (!final) throw new ApiError("Stream ended without a final response", undefined, true);

  const text = (final.output ?? [])
    .filter((item: any) => item.type === "message")
    .flatMap((item: any) => item.content ?? [])
    .filter((c: any) => c.type === "output_text")
    .map((c: any) => c.text)
    .join("");

  const incomplete = final.status === "incomplete";
  return {
    request,
    text,
    servedModel: final.model,
    stopReason: incomplete ? `incomplete:${final.incomplete_details?.reason ?? "unknown"}` : final.status,
    truncated: incomplete && final.incomplete_details?.reason === "max_output_tokens",
    usage: {
      inputTokens: final.usage?.input_tokens ?? 0,
      outputTokens: final.usage?.output_tokens ?? 0,
      reasoningTokens: final.usage?.output_tokens_details?.reasoning_tokens ?? null,
    },
    providerMeta: {
      id: final.id,
      temperature: final.temperature ?? null,
      top_p: final.top_p ?? null,
      reasoning: final.reasoning ?? null,
      service_tier: final.service_tier ?? null,
    },
  };
}

export function call(input: CallInput): Promise<CallResult> {
  return input.model.provider === "anthropic" ? callAnthropic(input) : callOpenAI(input);
}
