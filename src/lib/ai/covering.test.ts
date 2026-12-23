// When the main model can't answer: who is asked next, how many times, and who gets told.
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AISettings } from "@/lib/types";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-covering-"));
process.env.DATA_DIR = DIR;
Object.assign(process.env, { ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o", GEMINI_API_KEY: "test-g" });

const pushes: { title: string; body: string }[] = [];
vi.mock("@/lib/push", async (original) => ({
  ...(await original<object>()),
  sendPushToAll: async (push: { title: string; body: string }) => void pushes.push(push),
}));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), requireOwner: async () => null }));

const { getDb } = await import("@/lib/db");
const { inboxRepo, settingsRepo } = await import("@/lib/db/repos");
const { generateBriefing, lastFallbackEvent, testProvider, triageItems } = await import("@/lib/ai");
const { GET: visitToday } = await import("@/app/api/assistant/briefing/route");
const { PATCH } = await import("@/app/api/settings/route");
const { POST: saveModels } = await import("@/app/api/settings/ai-models/route");

afterAll(() => {
  vi.unstubAllGlobals();
  fs.rmSync(DIR, { recursive: true, force: true });
});

// ── two stand-in companies ─────────────────────────────────────────────────

interface Asked {
  who: "claude" | "gpt" | "gemini";
  body: Record<string, unknown> | null;
}
let asked: Asked[] = [];
let answer: (ask: Asked) => Response | Promise<Response>;

vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
  const host = new URL(String(url)).host;
  const who = host.includes("anthropic") ? "claude" : host.includes("openai") ? "gpt" : "gemini";
  if (who === "gemini" && !host.includes("generativelanguage")) return new Response("{}", { status: 404 }); // weather
  const ask: Asked = { who, body: init?.body ? JSON.parse(String(init.body)) : null };
  asked.push(ask);
  return answer(ask);
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const claude = (text: string, stop_reason = "end_turn") =>
  json({ content: text ? [{ type: "text", text }] : [], stop_reason, usage: { input_tokens: 10, output_tokens: 5 } });
const gpt = (content: string | null, finish_reason = "stop") =>
  json({ choices: [{ message: { content }, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const claudeSays = (type: string, message: string, status: number) => json({ type: "error", error: { type, message } }, status);
const deadClaude = () => claudeSays("authentication_error", "invalid x-api-key", 401);
const deadGpt = () => json({ error: { message: "Incorrect API key provided: sk-xx", code: "invalid_api_key" } }, 401);

const BRIEFING = JSON.stringify({ greeting: "Hi", narrative: "A day.", focusTaskIds: [] });
const GPT_BACKUP = { fallbackProvider: "openai", fallbackModel: "gpt-test", fallbackModelPinned: "gpt-test" } as const;
const use = (ai: Partial<AISettings>) =>
  settingsRepo.updateApp({
    ai: {
      provider: "anthropic", model: "claude-test", anthropicModel: "", openaiModel: "", geminiModel: "",
      fallbackProvider: "", fallbackModel: "", fallbackModelPinned: "", ...ai,
    },
  });
const brief = () => generateBriefing("2026-12-22", { force: true }).then(() => "written", (e: Error) => e.message);
/** Alerts go out on their own, a moment after the call they are about. */
const alerts = async (count: number) => {
  await vi.waitFor(() => expect(pushes.length).toBeGreaterThanOrEqual(count));
  await new Promise((r) => setTimeout(r, 10)); // and no more than that
  return pushes;
};
const who = () => asked.filter((a) => a.body).map((a) => a.who);

beforeEach(() => {
  asked = [];
  pushes.length = 0;
  settingsRepo.setKV("ai.lastKeyAlertDay", "");
  use({});
});

// ── tests ──────────────────────────────────────────────────────────────────

describe("a model that declines", () => {
  it("is asked once, then the backup answers and the reason is the real one", async () => {
    use(GPT_BACKUP);
    answer = (a) => (a.who === "claude" ? claude("", "refusal") : gpt(BRIEFING));
    expect(await brief()).toBe("written");
    expect(who()).toEqual(["claude", "gpt"]);
    expect(lastFallbackEvent()?.reason).toBe("The model declined to answer this one.");
  });

  it("is recognised in OpenAI's and Gemini's words too", async () => {
    use({ provider: "openai", model: "gpt-test", fallbackProvider: "anthropic", fallbackModel: "claude-test", fallbackModelPinned: "claude-test" });
    answer = (a) => (a.who === "gpt" ? gpt(null, "content_filter") : claude(BRIEFING));
    expect(await brief()).toBe("written");
    expect(who()).toEqual(["gpt", "claude"]);

    asked = [];
    answer = (a) => (a.who === "gpt" ? gpt('{"greeting": "Hi", "narr', "content_filter") : claude(BRIEFING)); // stopped halfway
    expect(await brief()).toBe("written");
    expect(who()).toEqual(["gpt", "claude"]);
  });
});

describe("a main model with no key", () => {
  afterEach(() => void (process.env.ANTHROPIC_API_KEY = "test-a"));

  it("is not asked at all, even if an older version left a key in the app", async () => {
    process.env.ANTHROPIC_API_KEY = "";
    use(GPT_BACKUP);
    getDb().exec("UPDATE settings SET value = json_set(value, '$.ai.anthropicKey', 'sk-old') WHERE key = 'app'");
    answer = (a) => (a.who === "claude" ? claude(BRIEFING) : gpt(BRIEFING));
    expect(await brief()).toBe("written");
    expect(who()).toEqual(["gpt"]);
    expect(lastFallbackEvent()?.model).toBe("gpt-test");
    expect((await alerts(1))[0].body).toMatch(/^Anthropic has no API key set\. Your backup \(gpt-test\) is covering/);
  });
});

describe("telling the owner", () => {
  it("speaks up when the key is dead and the backup covers", async () => {
    use(GPT_BACKUP);
    answer = (a) => (a.who === "claude" ? deadClaude() : gpt(BRIEFING));
    await brief();
    expect((await alerts(1)).map((p) => p.title)).toEqual(["Anthropic needs attention"]);
    expect(pushes[0].body).toMatch(/^invalid x-api-key\. Your backup \(gpt-test\) is covering until you fix it — keys are set in Railway/);
  });

  it("speaks up when nothing can cover, which matters more", async () => {
    answer = deadClaude;
    expect(await brief()).toBe("invalid x-api-key");
    expect((await alerts(1))[0].body).toContain("No backup can take over, so AI is off until you fix it");

    settingsRepo.setKV("ai.lastKeyAlertDay", "");
    use(GPT_BACKUP);
    answer = (a) => (a.who === "claude" ? deadClaude() : deadGpt());
    expect(await brief()).toMatch(/^invalid x-api-key — and the openai backup \(gpt-test\) also failed: Incorrect API key/);
    expect((await alerts(2))[1].body).toContain("The other one didn't answer either");
  });

  it("speaks up once more the same day when the backup that covered stops too", async () => {
    use(GPT_BACKUP);
    answer = (a) => (a.who === "claude" ? deadClaude() : gpt(BRIEFING));
    await brief();
    await alerts(1);
    answer = (a) => (a.who === "claude" ? deadClaude() : deadGpt());
    await brief();
    await brief();
    const [covering, off, ...more] = (await alerts(2)).map((p) => p.body);
    expect(covering).toContain("is covering until you fix it");
    expect(off).toContain("so AI is off for now");
    expect(more).toEqual([]);
  });

  it("sends you to Settings, not to Railway, when no model is chosen", async () => {
    use({ model: "" });
    answer = () => json({ data: [], has_more: false });
    await brief();
    expect((await alerts(1))[0].body).toMatch(/^No model selected .* pick another model in Settings\.$/);
  });

  it("names the backup when the main model's own trouble will pass", async () => {
    use(GPT_BACKUP);
    answer = (a) => (a.who === "claude" ? claudeSays("overloaded_error", "Overloaded", 529) : deadGpt());
    await brief();
    expect((await alerts(1)).map((p) => p.title)).toEqual(["OpenAI needs attention"]);
  });

  it("says when the chosen model is gone, and that Settings is the place to fix it", async () => {
    use(GPT_BACKUP);
    answer = (a) => (a.who === "claude" ? claudeSays("not_found_error", "model: claude-test", 404) : gpt(BRIEFING));
    await brief();
    expect((await alerts(1))[0].body).toMatch(/^The model claude-test isn't available on this account\. It may have been retired\. Your backup .* pick another model in Settings\.$/);
  });

  it("stays quiet about trouble that passes, and says the rest once a day", async () => {
    answer = () => claudeSays("overloaded_error", "Overloaded", 529);
    await brief();
    answer = deadClaude;
    await brief();
    await brief();
    expect((await alerts(1)).map((p) => p.body.slice(0, 17))).toEqual(["invalid x-api-key"]);
  });
});

describe("a briefing that couldn't be written", () => {
  let now = Date.parse("2026-12-22T10:00:00Z");
  const visit = (query = "") => visitToday(new Request(`http://x/api/assistant/briefing${query}`)).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  beforeEach(() => {
    now += 3_600_000; // well past what the test before remembers
    vi.useFakeTimers({ toFake: ["Date"], now });
    getDb().exec("DELETE FROM briefings");
  });
  afterEach(() => void vi.useRealTimers());

  it("is paid for once, not on every look at Today, whoever asked first", async () => {
    answer = () => claude("sorry, no");
    await generateBriefing("2026-12-22").catch(() => {}); // the morning send
    const tries = who().length;
    for (let i = 0; i < 5; i++) expect(await visit()).toMatchObject({ status: 502, error: "The model did not return valid JSON." });
    expect(who()).toHaveLength(tries);

    answer = () => claude(BRIEFING);
    expect((await visit("?refresh=1")).status).toBe(200); // asking for it outright always tries
    getDb().exec("DELETE FROM briefings");
    vi.setSystemTime(now + 16 * 60_000);
    expect((await visit()).status).toBe(200); // and a quarter of an hour later, so does a visit
  });

  /** What Node says when a connection is lost. */
  const lost = (message: string, code?: string) => () => {
    throw new TypeError(message, { cause: { code } });
  };

  it.each([
    ["before anything came back", lost("fetch failed", "UND_ERR_SOCKET")],
    ["part-way through the answer", lost("terminated")],
  ])("counts a line that broke %s as paid for", async (_when, broke) => {
    answer = broke;
    for (let i = 0; i < 3; i++) expect((await visit()).error).toMatch(/cut off before it finished/);
    expect(who()).toHaveLength(1);
  });

  it.each([
    ["a refused key", deadClaude, "invalid x-api-key"],
    ["a provider nobody could reach", lost("fetch failed", "ECONNREFUSED"), "fetch failed"],
  ])("tries again on the next visit when the failure cost nothing (%s)", async (_why, fails, message) => {
    answer = fails;
    expect(await visit()).toMatchObject({ status: 502, error: expect.stringContaining(message) });
    answer = () => claude(BRIEFING);
    expect((await visit()).status).toBe(200);
  });

  it("shares one being written, and shows the saved one during a rewrite", async () => {
    let write = () => {};
    const slow = new Promise<void>((r) => (write = r));
    answer = async () => (await slow, claude(BRIEFING));
    const both = Promise.all([generateBriefing("2026-12-22"), visit("?refresh=1")]);
    write();
    await both;
    expect(who()).toHaveLength(1);

    let rewrite = () => {};
    const slower = new Promise<void>((r) => (rewrite = r));
    answer = async () => (await slower, claude(BRIEFING));
    const again = generateBriefing("2026-12-22", { force: true });
    expect((await visit()).briefing.greeting).toBe("Hi"); // without waiting for it
    rewrite();
    await again;
  });
});

describe("the briefing on a trip", () => {
  const visit = async (query: string) => {
    const res = await visitToday(new Request(`http://x/api/assistant/briefing${query}`));
    return (await res.json()).briefing.dateLocal as string;
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T06:30:00Z") }); // 1:30 AM on the 23rd at home
    getDb().exec("DELETE FROM briefings");
    answer = () => claude(BRIEFING);
  });
  afterEach(() => void vi.useRealTimers());

  it("is about the phone's day, and not paid for twice", async () => {
    await generateBriefing("2026-12-22", { awayOffsetMinutes: -480 }); // the morning send in Los Angeles
    expect(who()).toHaveLength(1);
    expect(await visit("?offset=-480")).toBe("2026-12-22"); // 10:30 PM there
    expect(who()).toHaveLength(1);
  });

  it.each([
    ["?offset=0", "2026-12-23"],
    ["?offset=-480", "2026-12-22"],
    ["?offset=840", "2026-12-23"],
    // What can't be a clock: home's day.
    ["?offset=9000", "2026-12-23"],
    ["?offset=soon", "2026-12-23"],
    ["?offset=", "2026-12-23"],
  ])("reads %s as the day it is there", async (query, day) => {
    expect(await visit(query)).toBe(day);
  });
});

describe("Auto on the main model", () => {
  const listing = (...ids: string[]) => json({ data: ids.map((id) => ({ id, display_name: id })), has_more: false });
  let newest: string[];
  beforeEach(() => {
    newest = ["claude-test-2"];
    use({ model: "" });
    answer = (a) => (a.body ? claude(a.who === "claude" ? BRIEFING : "ok") : listing(...newest));
  });

  const save = (body: object) =>
    saveModels(new Request("http://x", { method: "POST", body: JSON.stringify(body) }) as never);

  it("names its pick as soon as it is saved, and tests that one", async () => {
    const res = await save({ model: "" });
    const body = await res.json();
    expect(body.saved.model).toBe("claude-test-2");
    expect(body.primary.message).toContain("claude-test-2");
    expect(asked.filter((a) => a.body).map((a) => a.body?.model)).toEqual(["claude-test-2"]);
  });

  it("tests the one a save would pick, not the one saved before", async () => {
    use({ model: "claude-test" });
    expect((await testProvider("anthropic", "")).message).toContain("claude-test-2");
  });

  it("isn't saved over a provider switched to in the meantime", async () => {
    use({ provider: "openai", model: "gpt-test" });
    const res = await save({ expectedProvider: "anthropic", provider: "anthropic", model: "claude-test-2" });
    expect(res.status).toBe(409);
    expect(settingsRepo.getApp().ai).toMatchObject({ provider: "openai", model: "gpt-test" });
  });

  it("moves to another provider and the model picked there in one save", async () => {
    use({ model: "claude-test", ...GPT_BACKUP });
    const res = await save({
      expectedProvider: "anthropic", provider: "openai", model: "gpt-mine",
      fallbackProvider: "anthropic", fallbackModelPinned: "claude-test",
    });
    expect(await res.json()).toMatchObject({
      saved: { provider: "openai", model: "gpt-mine", fallbackProvider: "anthropic", fallbackModel: "claude-test", fallbackAuto: false },
      note: null,
    });
    // The old pick waits where the switch back will find it, and only the two chosen models were called.
    expect(settingsRepo.getApp().ai.anthropicModel).toBe("claude-test");
    expect(asked.map((a) => a.body?.model).sort()).toEqual(["claude-test", "gpt-mine"]);
  });

  it("says so when the backup becomes the main provider and leaves none behind", async () => {
    use({ model: "claude-test", ...GPT_BACKUP });
    const res = await save({
      expectedProvider: "anthropic", provider: "openai", model: "gpt-mine",
      fallbackProvider: "openai", fallbackModelPinned: "gpt-test",
    });
    const body = await res.json();
    expect(body.saved).toMatchObject({ provider: "openai", model: "gpt-mine", fallbackProvider: "" });
    expect(body.note).toMatch(/backup was turned off/);
  });

  it("stays on its pick when something newer comes out", async () => {
    await brief();
    newest = ["claude-test-3", ...newest];
    await brief();
    expect(asked.filter((a) => a.body).map((a) => a.body?.model)).toEqual(["claude-test-2", "claude-test-2"]);
    expect(asked.filter((a) => !a.body)).toHaveLength(1); // the list is read once
  });

  it("gives a dead key as the reason, not a missing model", async () => {
    use({ model: "", ...GPT_BACKUP });
    answer = (a) => (a.who === "claude" ? deadClaude() : gpt(BRIEFING));
    await brief();
    expect(lastFallbackEvent()?.reason).toBe("Anthropic: invalid x-api-key");
  });

  it("never writes a late list onto the provider switched to meanwhile", async () => {
    use({ provider: "openai", model: "gpt-mine", openaiModel: "gpt-mine" });
    let list = () => {};
    const slow = new Promise<void>((r) => (list = r));
    answer = async () => (await slow, json({ data: [{ id: "models/gemini-9-pro" }] }));
    const choose = (provider: string) =>
      PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ ai: { provider } }) }) as never);
    const toGemini = choose("gemini");
    await new Promise((r) => setTimeout(r, 5));
    await choose("openai");
    list();
    await toGemini;
    expect(settingsRepo.getApp().ai).toMatchObject({ provider: "openai", model: "gpt-mine", geminiModel: "" });
  });
});

describe("triage in a batch", () => {
  let n = 0;
  const waiting = (count: number) =>
    Array.from({ length: count }, () => {
      const item = inboxRepo.create({
        source: "gmail", externalId: `m${n++}`, fromLabel: "Ana", content: `Form ${n}, please send it back`, receivedAt: new Date().toISOString(),
      } as never);
      return item!.id;
    });
  const TASK = JSON.stringify({ decision: "task", reason: "r", task: { title: "Send the form", summary: "x", priority: 1 } });
  const marked = (a: Asked) => JSON.stringify(a.body?.system).includes("cache_control");

  it("sends the first alone, so the rest can read the rules it cached", async () => {
    let busy = 0;
    const together: number[] = [];
    answer = async () => {
      together.push(++busy);
      await new Promise((r) => setTimeout(r, 5));
      busy--;
      return claude(TASK);
    };
    const done = await triageItems(waiting(5));
    expect(done.map((d) => d.status)).toEqual(Array(5).fill("fulfilled"));
    expect(together).toEqual([1, 1, 2, 2, 2]);
    expect(asked.every(marked)).toBe(true);
  });

  it("doesn't pay to cache for an item on its own", async () => {
    answer = () => claude(TASK);
    await triageItems(waiting(1));
    expect(asked).toHaveLength(1);
    expect(marked(asked[0])).toBe(false);
  });

  it("carries on when the first one fails", async () => {
    let first = true;
    answer = () => (first ? ((first = false), deadClaude()) : claude(TASK));
    const done = await triageItems(waiting(3));
    expect(done.map((d) => d.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
  });
});
