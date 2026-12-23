import type { ModelInfo } from "@/lib/types";
import { readUsage, recordAiUsage } from "@/lib/ai/usage";
import { asArray, asNumber, asRecord, asString, extractJsonObject, safeJsonParse } from "@/lib/ai/json";
import { iterateSse } from "@/lib/ai/sse";
import { toAnthropicTools } from "@/lib/ai/tools";
import {
  ANTHROPIC_VERSION,
  CUT_SHORT,
  OUT_OF_TOKENS,
  REASONING_HEADROOM,
  REFUSED,
  cleanProviderMessage,
  providerError,
  type CompleteArgs,
  type LlmToolCall,
  type LlmTurn,
  type ProviderAdapter,
  type ProviderConfig,
  type StreamArgs,
  type StreamOutcome,
} from "@/lib/ai/provider";

const MAX_TOKENS = 4096;

function headers(cfg: ProviderConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-api-key": cfg.apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
  };
}

export function toAnthropicMessages(turns: LlmTurn[]): unknown[] {
  const messages: unknown[] = [];
  for (const turn of turns) {
    if (turn.role === "user") {
      if (!turn.text.trim()) continue;
      messages.push({ role: "user", content: turn.text });
      continue;
    }
    if (turn.role === "assistant") {
      // Claude's own turn goes back exactly as it came, thinking included.
      if (turn.native?.origin === "anthropic") {
        messages.push({ role: "assistant", content: turn.native.content });
        continue;
      }
      const content: unknown[] = [];
      if (turn.text.trim()) content.push({ type: "text", text: turn.text });
      for (const call of turn.toolCalls) {
        content.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: asRecord(safeJsonParse(call.args || "{}")) ?? {},
        });
      }
      if (content.length === 0) continue;
      messages.push({ role: "assistant", content });
      continue;
    }
    if (turn.results.length === 0) continue;
    messages.push({
      role: "user",
      content: turn.results.map((r) => ({
        type: "tool_result",
        tool_use_id: r.id,
        content: r.content,
      })),
    });
  }
  return messages;
}

interface BlockAcc {
  /** the block as the API opened it, with its deltas folded back in */
  raw: Record<string, unknown>;
  /** a tool call's input, which arrives as JSON text */
  json: string;
}

async function stream({
  cfg,
  system,
  turns,
  tools,
  onText,
  signal,
  feature,
}: StreamArgs): Promise<StreamOutcome> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    // The thinking comes out of the same allowance as the reply.
    max_tokens: MAX_TOKENS + REASONING_HEADROOM,
    stream: true,
    // One turn can be several requests (each tool call is a round trip) that
    // share the whole prefix; the automatic breakpoint follows the end of the
    // conversation so each round reads back everything before it.
    cache_control: { type: "ephemeral" },
    system,
    messages: toAnthropicMessages(turns),
  };
  if (tools.length > 0) {
    const list = toAnthropicTools(tools);
    // The system prompt carries the clock and the task list, so from one
    // message to the next only the tools repeat. They get a mark of their own.
    body.tools = [...list.slice(0, -1), { ...list[list.length - 1], cache_control: { type: "ephemeral" } }];
  }

  const res = await fetch(`${cfg.baseUrl}/messages`, {
    method: "POST",
    headers: headers(cfg),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw await providerError(res);

  let text = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let cacheWriteTokens = 0;
  let stopReason: string | null = null;
  let finished = false;
  const blocks = new Map<number, BlockAcc>();

  try {
    for await (const msg of iterateSse(res.body)) {
      const payload = asRecord(safeJsonParse(msg.data));
      if (!payload) continue;
      const type = asString(payload.type) ?? msg.event;

      if (type === "error") {
        const err = asRecord(payload.error);
        const m = asString(err?.message);
        throw new Error(m && m.trim() ? m.trim() : "The AI provider returned an error.");
      }

      if (type === "message_start") {
        const usage = readUsage(asRecord(payload.message)?.usage);
        inputTokens = usage.inputTokens;
        outputTokens = usage.outputTokens;
        cachedInputTokens = usage.cachedInputTokens;
        cacheWriteTokens = usage.cacheWriteTokens;
        continue;
      }

      if (type === "message_stop") {
        finished = true;
        continue;
      }

      if (type === "message_delta") {
        stopReason = asString(asRecord(payload.delta)?.stop_reason) ?? stopReason;
        const usage = readUsage(payload.usage);
        if (usage.outputTokens) outputTokens = usage.outputTokens;
        // The closing delta may repeat the input counts, but not always with
        // the cache fields — never let a partial repeat shrink what start said.
        if (usage.inputTokens > inputTokens) inputTokens = usage.inputTokens;
        if (usage.cachedInputTokens > cachedInputTokens) cachedInputTokens = usage.cachedInputTokens;
        if (usage.cacheWriteTokens > cacheWriteTokens) cacheWriteTokens = usage.cacheWriteTokens;
        continue;
      }

      if (type === "content_block_start") {
        const index = asNumber(payload.index) ?? blocks.size;
        blocks.set(index, { raw: { ...asRecord(payload.content_block) }, json: "" });
        continue;
      }

      if (type === "content_block_delta") {
        const acc = blocks.get(asNumber(payload.index) ?? 0);
        const delta = asRecord(payload.delta);
        const deltaType = asString(delta?.type);
        const append = (field: "text" | "thinking" | "signature"): string => {
          const chunk = asString(delta?.[field]) ?? "";
          if (acc && chunk) acc.raw[field] = (asString(acc.raw[field]) ?? "") + chunk;
          return chunk;
        };
        if (deltaType === "text_delta") {
          const chunk = append("text");
          if (chunk) {
            text += chunk;
            onText(chunk);
          }
        } else if (deltaType === "input_json_delta") {
          if (acc) acc.json += asString(delta?.partial_json) ?? "";
        } else if (deltaType === "thinking_delta") {
          append("thinking");
        } else if (deltaType === "signature_delta") {
          append("signature");
        }
      }
    }
  } finally {
    // In a finally: a reply that breaks off or is stopped was still billed.
    recordAiUsage({
      provider: cfg.kind,
      model: cfg.model,
      feature,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      cacheWriteTokens,
    });
  }

  // How the reply ended decides what may be used. Nothing a refused reply
  // asked for is run, and a stream that just stops isn't an answer.
  if (stopReason === "refusal") throw new Error(REFUSED);
  if (!finished && !stopReason) throw new Error(CUT_SHORT);
  const cutOff = stopReason === "max_tokens" || stopReason === "model_context_window_exceeded";

  const toolCalls: LlmToolCall[] = [];
  const content: unknown[] = [];
  const ordered = [...blocks.entries()].sort((a, b) => a[0] - b[0]);
  for (const [at, [index, { raw, json }]] of ordered.entries()) {
    if (raw.type === "tool_use") {
      const id = asString(raw.id) || `toolu_${index}`;
      const name = asString(raw.name) ?? "";
      // Blocks come one after another, so only the last can be the one the
      // limit fell in. It may still parse, with fields missing: don't trust it.
      const cut = cutOff && at === ordered.length - 1;
      const args = cut ? "{}" : json || "{}";
      toolCalls.push({ id, name, args, origin: cfg.kind, ...(cut ? { cut } : {}) });
      content.push({ type: "tool_use", id, name, input: asRecord(safeJsonParse(args)) ?? {} });
    } else if (raw.type === "text" ? asString(raw.text)?.trim() : raw.type !== "thinking" || raw.signature) {
      // Thinking goes back even when its text is empty (it is by default): the
      // signature carries the reasoning. Blank text, and thinking cut off
      // before it was signed, are what the API won't take back.
      content.push(raw);
    }
  }
  if (cutOff && !text.trim() && toolCalls.length === 0) throw new Error(OUT_OF_TOKENS);
  return { text, toolCalls, cutOff, native: { origin: cfg.kind, content } };
}

/**
 * The system prompt as cache-marked blocks when there is shared text to
 * reuse. Each shared segment ends in a breakpoint, so a later segment changing
 * (the task list, say) still lets the earlier ones (the rules) be read back.
 * The API allows four breakpoints; anything past the third shared segment is
 * folded into it.
 */
export function anthropicSystem(system: string, shared: string[] = [], cache = true): unknown {
  const segments = shared.map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return system;
  const capped =
    segments.length > MAX_BREAKPOINTS
      ? [...segments.slice(0, MAX_BREAKPOINTS - 1), segments.slice(MAX_BREAKPOINTS - 1).join("\n\n")]
      : segments;
  return [
    { type: "text", text: system },
    ...capped.map((text) => ({
      type: "text",
      text,
      ...(cache ? { cache_control: { type: "ephemeral" } } : {}),
    })),
  ];
}

/** Leaves one of the API's four for the conversation tail in chat. */
const MAX_BREAKPOINTS = 3;

/**
 * Models that refused an effort setting (some older ones reject it),
 * remembered so each pays for one refused request per process rather than
 * one per call.
 */
const NO_EFFORT = new Set<string>();

async function complete({
  cfg,
  system,
  shared,
  cacheShared,
  prompt,
  maxTokens,
  signal,
  feature,
}: CompleteArgs): Promise<string> {
  // Current Claude models think when `thinking` is left out, and max_tokens
  // caps the thinking and the answer together, so a cap sized for the answer
  // alone can run out first. They get the headroom, which bills nothing
  // unused, and effort "low", which is below every model's default (high, or
  // medium on some). Thinking is never switched off: the newest models refuse
  // that outright.
  let lowEffort = !NO_EFFORT.has(cfg.model);
  let headroom = true;

  const send = () =>
    fetch(`${cfg.baseUrl}/messages`, {
      method: "POST",
      headers: headers(cfg),
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: headroom ? maxTokens + REASONING_HEADROOM : maxTokens,
        system: anthropicSystem(system, shared, cacheShared),
        messages: [{ role: "user", content: prompt }],
        ...(lowEffort ? { output_config: { effort: "low" } } : {}),
      }),
      signal,
    });

  let res = await send();
  for (let retry = 0; !res.ok && res.status === 400 && retry < 2; retry++) {
    const raw = await res.text().catch(() => "");
    if (lowEffort && /effort|output_config/i.test(raw)) {
      lowEffort = false;
      NO_EFFORT.add(cfg.model);
    } else if (headroom && /max_tokens/i.test(raw)) {
      // A model with a small output limit: the answer's own cap still fits.
      headroom = false;
    } else {
      throw new Error(cleanProviderMessage(res.status, raw));
    }
    res = await send();
  }
  if (!res.ok) throw await providerError(res);

  const payload = asRecord(safeJsonParse(await res.text()));
  recordAiUsage({ provider: cfg.kind, model: cfg.model, feature, ...readUsage(payload?.usage) });
  // Not something a second, stricter request would change: hand it straight over.
  if (asString(payload?.stop_reason) === "refusal") throw new Error(REFUSED);
  const text = asArray(payload?.content)
    .map((entry) => {
      const rec = asRecord(entry);
      return asString(rec?.type) === "text" ? (asString(rec?.text) ?? "") : "";
    })
    .join("");
  // Asked again, it would only run out again: hand it over, unless what there is can be read.
  if (asString(payload?.stop_reason) === "max_tokens" && !extractJsonObject(text)) throw new Error(OUT_OF_TOKENS);
  return text;
}

async function models(cfg: ProviderConfig): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  let afterId: string | null = null;

  for (let page = 0; page < 5; page++) {
    const url = new URL(`${cfg.baseUrl}/models`);
    url.searchParams.set("limit", "100");
    if (afterId) url.searchParams.set("after_id", afterId);
    const res = await fetch(url.toString(), {
      headers: headers(cfg),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw await providerError(res);
    const payload = asRecord(safeJsonParse(await res.text()));
    for (const entry of asArray(payload?.data)) {
      const rec = asRecord(entry);
      const id = asString(rec?.id);
      if (!id) continue;
      const label = asString(rec?.display_name);
      out.push({ id, label: label && label.trim() ? label : id });
    }
    const hasMore = payload?.has_more === true;
    const lastId = asString(payload?.last_id);
    if (!hasMore || !lastId) break;
    afterId = lastId;
  }

  return out;
}

export const anthropicAdapter: ProviderAdapter = { stream, complete, models };
