// How a chat reply ends decides what may be kept, run or handed on.
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AISettings } from "@/lib/types";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-endings-"));
process.env.DATA_DIR = DIR;
Object.assign(process.env, { ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o" });

const { conversationsRepo, settingsRepo, tasksRepo, usageRepo } = await import("@/lib/db/repos");
const { runChatTurn } = await import("@/lib/ai/chat");

afterAll(() => {
  vi.unstubAllGlobals();
  fs.rmSync(DIR, { recursive: true, force: true });
});

// ── a scripted provider ────────────────────────────────────────────────────

interface Asked {
  host: string;
  body: { system: string; tools: unknown[]; messages: { role: string; content: unknown }[]; max_tokens: number };
}
let asked: Asked[] = [];
let script: (() => Response)[] = [];
vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
  const host = new URL(String(url)).host;
  if (!/anthropic|openai/.test(host)) return new Response("{}", { status: 404 });
  asked.push({ host, body: JSON.parse(String(init?.body)) });
  const next = script.shift();
  if (!next) throw new Error("unscripted call");
  return next();
});

type Frame = Record<string, unknown>;
const stream = (frames: (Frame | string)[], breaksOff = false) => () => {
  const left = [...frames];
  return new Response(
    new ReadableStream({
      pull(c) {
        const frame = left.shift();
        const data = typeof frame === "string" ? frame : JSON.stringify(frame);
        if (frame) c.enqueue(new TextEncoder().encode(`data: ${data}\n\n`));
        else if (breaksOff) c.error(new TypeError("terminated"));
        else c.close();
      },
    }),
  );
};
let index = 0;
const block = (content_block: Frame, deltas: Frame[], finished = true): Frame[] => {
  const at = index++;
  return [
    { type: "content_block_start", index: at, content_block },
    ...deltas.map((delta) => ({ type: "content_block_delta", index: at, delta })),
    ...(finished ? [{ type: "content_block_stop", index: at }] : []),
  ];
};
const think = (signature: string) =>
  block({ type: "thinking", thinking: "", signature: "" }, [{ type: "signature_delta", signature }]);
const say = (text: string, finished = true) =>
  block({ type: "text", text: "" }, (text.match(/.{1,8}/g) ?? []).map((t) => ({ type: "text_delta", text: t })), finished);
const create = (id: string, input: string, finished = true) =>
  block(
    { type: "tool_use", id, name: "create_task", input: {} },
    (input.match(/.{1,9}/g) ?? []).map((partial_json) => ({ type: "input_json_delta", partial_json })),
    finished,
  );
const end = (stop_reason: string): Frame[] => [
  { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 40 } },
  { type: "message_stop" },
];
const START: Frame = { type: "message_start", message: { usage: { input_tokens: 5000, output_tokens: 1 } } };
const claude = (...parts: Frame[][]) => stream([START, ...parts.flat()]);
const gpt = (...frames: (Frame | string)[]) => stream(frames);
const gptSays = (content: string) =>
  gpt({ choices: [{ delta: { content } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] });

const use = (ai: Partial<AISettings>) =>
  settingsRepo.updateApp({
    ai: { provider: "anthropic", model: "claude-test", fallbackProvider: "", fallbackModel: "", fallbackModelPinned: "", ...ai },
  });
const GPT_BACKUP = { fallbackProvider: "openai", fallbackModel: "gpt-test", fallbackModelPinned: "gpt-test" } as const;

async function turn(message: string, conversationId: string | null = null) {
  const text = await new Response(runChatTurn({ conversationId, message, mode: "chat" })).text();
  const events = text.split("\n\n").filter((f) => f.startsWith("data: ")).map((f) => JSON.parse(f.slice(6)));
  const last = events[events.length - 1];
  const kept = conversationsRepo.messages(last.conversationId).filter((m) => m.role === "assistant").pop();
  return { ended: last.type as string, said: last.message as string | undefined, kept: kept?.text ?? "", id: last.conversationId as string };
}
const made = (title: string) => tasksRepo.list({}).some((t) => t.title === title);
const hosts = () => asked.map((a) => a.host);

beforeEach(() => {
  asked = [];
  script = [];
  index = 0;
  usageRepo.clear();
  use({});
});

// ── tests ──────────────────────────────────────────────────────────────────

describe("a reply cut at the length limit", () => {
  it("runs the call that was complete, not the one it fell in", async () => {
    script = [
      claude(create("a", '{"title":"Renew passport"}'), create("b", '{"title":"Book flights to Li', false), end("max_tokens")),
      claude(say("Both are on your list."), end("end_turn")),
    ];
    await turn("plan the trip");
    expect(made("Renew passport")).toBe(true);
    expect(tasksRepo.list({}).some((t) => t.title.startsWith("Book flights"))).toBe(false);
    const results = asked[1].body.messages.at(-1)!.content as { tool_use_id: string; content: string }[];
    expect(results.find((r) => r.tool_use_id === "b")?.content).toMatch(/cut off at the length limit, so nothing was done/);
  });

  it("does the same for OpenAI", async () => {
    use({ provider: "openai", model: "gpt-test" });
    const call = (i: number, id: string, args: string) => ({ index: i, id, function: { name: "create_task", arguments: args } });
    script = [
      gpt(
        { choices: [{ delta: { tool_calls: [call(0, "c1", '{"title":"Pay water bill"}'), call(1, "c2", '{"title":"Pay gas"}')] } }] },
        { choices: [{ delta: {}, finish_reason: "length" }] },
      ),
      gptSays("Done."),
    ];
    await turn("add the bills");
    expect(made("Pay water bill")).toBe(true);
    expect(tasksRepo.list({}).some((t) => t.title.startsWith("Pay ga"))).toBe(false);
  });

  it("says so when it was the answer itself", async () => {
    script = [claude(say("First, pack the passports and th", false), end("max_tokens"))];
    const r = await turn("write it all out");
    expect(r.ended).toBe("done");
    expect(r.kept).toBe("First, pack the passports and th\n\nThat hit the length limit for one reply, so it stops here. Ask me to carry on.");
  });

  it("leaves room for thinking on top of the reply", async () => {
    script = [claude(say("Hi."), end("end_turn"))];
    await turn("hello");
    expect(asked[0].body.max_tokens).toBe(8192);
  });
});

describe("a reply that was refused", () => {
  it("goes to the backup if nothing was said yet", async () => {
    use(GPT_BACKUP);
    script = [claude(end("refusal")), gptSays("Here you go.")];
    expect((await turn("something harmless")).kept).toBe("Here you go.");
    expect(hosts()).toEqual(["api.anthropic.com", "api.openai.com"]);
  });

  it("runs nothing it asked for, and keeps none of it", async () => {
    use(GPT_BACKUP);
    script = [claude(say("Sure, first"), create("c", '{"title":"Half a plan"}'), end("refusal"))];
    const r = await turn("do the plan");
    expect(r.ended).toBe("error");
    expect(made("Half a plan")).toBe(false);
    expect(r.kept).toBe("Sorry — The model declined to answer this one.");
  });
});

describe("a connection that drops", () => {
  it("is not taken for the end of the answer, and what was said is kept", async () => {
    script = [claude(say("The first thing to do is ca", false))];
    const r = await turn("what first?");
    expect(r.ended).toBe("error");
    expect(r.kept).toMatch(/^The first thing to do is ca\n\nSorry — .*cut off before it finished/);
  });

  it("is noticed on OpenAI's side too, and [DONE] alone is an end", async () => {
    use({ provider: "openai", model: "gpt-test" });
    const half = { choices: [{ delta: { content: "The first thing to do is ca" } }] };
    script = [gpt(half), gpt(half, "[DONE]")];
    expect((await turn("what first?")).kept).toMatch(/^The first thing to do is ca\n\nSorry — .*cut off before it finished/);
    expect((await turn("and now?")).kept).toBe("The first thing to do is ca");
  });

  it("goes to the backup if nothing was said yet", async () => {
    use(GPT_BACKUP);
    script = [stream([START]), gptSays("Backup here.")];
    expect((await turn("and then?")).kept).toBe("Backup here.");
  });

  it("still counts what was billed", async () => {
    script = [stream([START, ...say("Half an ans", false)], true)];
    await turn("and last?");
    expect(usageRepo.lifetime().input).toBe(5000);
  });
});

describe("Claude's thinking between tool steps", () => {
  const twoSteps = () => [
    claude(think("SIG-1"), say("On it."), create("t1", '{"title":"Buy oat milk"}'), end("tool_use")),
    claude(say("Added."), end("end_turn")),
  ];

  it("goes back exactly as it came, with everything before it unchanged", async () => {
    script = twoSteps();
    const first = await turn("add oat milk");
    const [one, two] = asked.map((a) => a.body);
    expect(two.messages.find((m) => m.role === "assistant")?.content).toEqual([
      { type: "thinking", thinking: "", signature: "SIG-1" },
      { type: "text", text: "On it." },
      { type: "tool_use", id: "t1", name: "create_task", input: { title: "Buy oat milk" } },
    ]);
    expect([two.system, two.tools, two.messages.slice(0, one.messages.length)]).toEqual([one.system, one.tools, one.messages]);

    // The next turn's prompt has a new time, which would make it invalid.
    script = [claude(say("You're welcome."), end("end_turn"))];
    await turn("thanks", first.id);
    expect(JSON.stringify(asked[2].body)).not.toContain("SIG-1");
  });

  it("is not handed to another company that takes over between steps", async () => {
    use(GPT_BACKUP);
    script = [
      twoSteps()[0],
      () => new Response(JSON.stringify({ error: { message: "Overloaded" } }), { status: 529 }),
      gptSays("Added."),
    ];
    expect((await turn("add oat milk")).kept).toBe("On it.\n\nAdded.");
    expect(hosts()).toEqual(["api.anthropic.com", "api.anthropic.com", "api.openai.com"]);
    expect(JSON.stringify(asked.at(-1)!.body)).not.toMatch(/SIG-1|"thinking"|"native"/);
  });
});
