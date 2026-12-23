// The routes that go by a secret of their own: the phone's text forwarder, the
// share link, and the way back from Google's consent screen.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-public-"));
process.env.DATA_DIR = DIR;
for (const name of ["OPENAI", "ANTHROPIC", "GEMINI", "CUSTOM_AI"]) delete process.env[`${name}_API_KEY`];

// Google's two routes ask for the owner first; apiGates.test.ts covers that part.
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), requireOwner: async () => null }));
vi.mock("@/lib/google/gmail", async (original) => ({ ...(await original<object>()), scanGmail: async () => {} }));

const asked: string[] = [];
vi.stubGlobal("fetch", async (url: string | URL) => {
  asked.push(String(url));
  return Response.json({ access_token: "a", refresh_token: "r", email: "me@example.com" });
});

const { getDb } = await import("@/lib/db");
const { inboxRepo, settingsRepo, tasksRepo } = await import("@/lib/db/repos");
const { lastScanState } = await import("@/lib/google/gmail");
const sms = await import("@/app/api/ingest/sms/route");
const share = await import("@/app/api/share/[token]/route");
const google = {
  connect: await import("@/app/api/google/connect/route"),
  callback: await import("@/app/api/google/callback/route"),
};

beforeEach(() => {
  asked.length = 0;
  getDb().exec("DELETE FROM settings; DELETE FROM inbox_items; DELETE FROM tasks;");
});

afterAll(() => {
  fs.rmSync(DIR, { recursive: true, force: true });
});

describe("a text the phone forwards", () => {
  const TOKEN = "t".repeat(24);
  const TEXT = { from: "Mom", body: "Call me", receivedAt: "2026-10-13T17:00:10Z" };
  const send = (token: string | null, change: Partial<typeof TEXT> = {}) =>
    sms.POST(
      new NextRequest("http://localhost/api/ingest/sms", {
        method: "POST",
        headers: { "content-type": "application/json", ...(token === null ? {} : { "x-donex-token": token }) },
        body: JSON.stringify({ ...TEXT, ...change }),
      }),
    );
  const kept = () => inboxRepo.list().length;

  it("is turned away without the right token, or before there is one", async () => {
    expect((await send(null)).status).toBe(401);
    settingsRepo.updateApp({ ingestToken: TOKEN });
    expect((await send(null)).status).toBe(401);
    expect((await send("x".repeat(24))).status).toBe(401);
    expect(kept()).toBe(0);
  });

  it("is turned away while capture is off, which only the token's holder is told", async () => {
    settingsRepo.updateApp({ ingestToken: TOKEN, smsCaptureEnabled: false });
    expect((await send(TOKEN)).status).toBe(403);
    expect((await send("wrong")).status).toBe(401);
    expect(kept()).toBe(0);
  });

  it("is kept once when it is sent twice, and again when it comes later", async () => {
    settingsRepo.updateApp({ ingestToken: TOKEN });
    expect(await (await send(TOKEN)).json()).toEqual({ ok: true, id: expect.any(String) });
    expect(await (await send(TOKEN, { receivedAt: "2026-10-13T17:00:50Z" })).json()).toEqual({ ok: true, deduped: true });
    expect(kept()).toBe(1);
    await send(TOKEN, { receivedAt: "2026-10-13T18:30:00Z" });
    expect(kept()).toBe(2);
  });

  it("is answered without asking a model: the scheduler sorts it later", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-not-real");
    settingsRepo.updateApp({ ingestToken: TOKEN, ai: { provider: "openai", model: "m" } });
    expect((await send(TOKEN)).status).toBe(200);
    vi.unstubAllEnvs();
    expect(asked).toEqual([]);
    expect(inboxRepo.list()[0].suggestion).toBeNull();
  });

  it("isn't taken for a different one that came in the same minute", async () => {
    settingsRepo.updateApp({ ingestToken: TOKEN });
    for (const change of [{}, { body: "Bring milk" }, { from: "Dad" }]) await send(TOKEN, change);
    expect(kept()).toBe(3);
  });
});

describe("the share link", () => {
  const TOKEN = "s".repeat(40);
  const open = (token: string, query = "") =>
    share.GET(new NextRequest(`http://localhost/api/share/${token}${query}`), { params: Promise.resolve({ token }) });

  it("opens the list with its own token, and with nothing else", async () => {
    tasksRepo.create({ title: "Renew passport" });
    expect((await open("")).status).toBe(404); // no link was made yet
    settingsRepo.updateApp({ shareToken: TOKEN });
    expect((await open("x".repeat(40))).status).toBe(404);
    const right = await open(TOKEN);
    expect(right.status).toBe(200);
    expect(await right.text()).toContain("Renew passport");
  });

  it("stays shut while its token is too short to be a secret", async () => {
    settingsRepo.updateApp({ shareToken: "short" });
    expect((await open("short")).status).toBe(404);
  });

  it("lets no cache keep the list", async () => {
    settingsRepo.updateApp({ shareToken: TOKEN });
    for (const query of ["", "?format=json"]) {
      expect((await open(TOKEN, query)).headers.get("cache-control"), query).toContain("no-store");
    }
  });

  it("leaves out what the partner took on", async () => {
    settingsRepo.updateApp({ shareToken: TOKEN });
    tasksRepo.create({ title: "Buy milk", space: "joint" });
    tasksRepo.create({ title: "Book the vet", space: "joint", assignedTo: "partner" });
    for (const query of ["", "?format=json"]) {
      const text = await (await open(TOKEN, query)).text();
      expect(text, query).toContain("Buy milk");
      expect(text, query).not.toContain("Book the vet");
    }
  });
});

describe("coming back from Google", () => {
  /** The state DoneX gives Google when the owner presses Connect. */
  const connect = async () => {
    const res = await google.connect.GET(new NextRequest("http://localhost/api/google/connect"));
    return new URL(res.headers.get("location")!).searchParams.get("state")!;
  };
  /** The page the browser is sent on to. */
  const comeBack = async (state: string | null) => {
    const url = `http://localhost/api/google/callback?code=c${state === null ? "" : `&state=${state}`}`;
    return (await google.callback.GET(new NextRequest(url))).headers.get("location");
  };

  beforeEach(() => {
    settingsRepo.updateApp({ google: { clientId: "id", clientSecret: "secret" } });
  });

  it("is refused with a state DoneX never gave, before Google is asked anything", async () => {
    const forged = "f".repeat((await connect()).length);
    // The first try uses up the state that was waiting; an empty or missing one must not match having none.
    for (const state of [forged, "", null]) {
      expect(await comeBack(state), `state: ${state}`).toContain("reason=state_mismatch");
    }
    expect(asked).toEqual([]);
  });

  it("forgets how the old connection's last mail check went, and leaves a switched-off check off", async () => {
    settingsRepo.setKV("gmail.lastScan", JSON.stringify({ at: "2026-10-13T17:00:00Z", error: "Google connection expired" }));
    expect(await comeBack(await connect())).toContain("google=connected");
    expect(lastScanState()).toMatchObject({ at: null, error: null });
    expect(settingsRepo.getApp().google.gmailScanEnabled).toBe(false);
  });

  it("works once with the state it gave", async () => {
    const state = await connect();
    expect(await comeBack(state)).toContain("google=connected");
    asked.length = 0;
    expect(await comeBack(state)).toContain("reason=state_mismatch");
    expect(asked).toEqual([]);
  });
});
