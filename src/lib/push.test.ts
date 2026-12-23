// Whose phone a push goes to, what its push service is asked for, and who has to wait for it.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRole, Task } from "@/lib/types";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-push-"));
process.env.DATA_DIR = DIR;

const asked: { to: string; body: Record<string, unknown>; options: Record<string, unknown> }[] = [];
let service: (to: string) => Promise<unknown>;
let signedBy = "";
vi.mock("web-push", () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: "pub", privateKey: "priv" }),
    setVapidDetails: (contact: string) => void (signedBy = contact),
    sendNotification: ({ endpoint }: { endpoint: string }, body: string, options: Record<string, unknown>) => {
      asked.push({ to: endpoint, body: JSON.parse(body), options });
      return service(endpoint);
    },
  },
}));
let role: SessionRole = "owner";
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<object>()),
  requireSession: async () => null,
  sessionRole: async () => role,
}));

const { getDb } = await import("@/lib/db");
const { pushRepo, settingsRepo, tasksRepo } = await import("@/lib/db/repos");
const { KV_APP_ORIGIN, hasPushSubscriptions, sendPushToAll, sentMessage } = await import("@/lib/push");
const { describeSession } = await import("@/lib/auth");
const { POST } = await import("@/app/api/tasks/route");
const { PATCH } = await import("@/app/api/tasks/[id]/route");

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
});
beforeEach(() => {
  asked.length = 0;
  getDb().exec("DELETE FROM push_subscriptions");
  service = async () => ({});
  role = "owner";
  for (const who of ["owner", "partner"] as const) {
    pushRepo.add({ endpoint: `https://push.test/${who}`, keys: { p256dh: "p", auth: "a" } }, who);
  }
});

describe("a push", () => {
  it("wakes the phone for a reminder only, and is dropped after a day", async () => {
    await sendPushToAll({ title: "⏰ Tablets", body: "Due now", urgent: true }, ["owner"]);
    await sendPushToAll({ title: "Good morning", body: "..." }, ["owner"]);
    expect(asked.map((a) => [a.options.urgency, a.options.TTL])).toEqual([["high", 86_400], ["normal", 86_400]]);
    expect(asked[0].body).toEqual({ title: "⏰ Tablets", body: "Due now" });
  });

  it("goes to the person it is for, not to the other one", async () => {
    for (const who of ["owner", "partner"] as const) {
      asked.length = 0;
      expect(await sendPushToAll({ title: "Yours", body: "..." }, [who])).toBe(1);
      expect(asked.map((a) => a.to)).toEqual([`https://push.test/${who}`]);
    }
    pushRepo.remove("https://push.test/owner");
    expect([hasPushSubscriptions(["owner"]), hasPushSubscriptions(["partner"])]).toEqual([false, true]);
  });

  it("doesn't hold up saving the task it is about", async () => {
    service = () => new Promise(() => {}); // a push service that never answers
    const send = (body: object) => new NextRequest("http://x/api/tasks", { method: "POST", body: JSON.stringify(body) });
    const { task } = (await (await POST(send({ title: "Call the plumber", space: "joint", assignedTo: "partner" }))).json()) as { task: Task };
    const again = await PATCH(send({ assignedTo: null }), { params: Promise.resolve({ id: task.id }) });
    expect(again.status).toBe(200);
    expect(asked.map((a) => a.body.title)).toHaveLength(1);
  });
});

describe("a phone that can't be reached", () => {
  const refuse = (statusCode?: number) => {
    service = async (to) => {
      if (to.endsWith("owner")) throw Object.assign(new Error("refused"), { statusCode });
    };
  };
  const phones = () => pushRepo.list().map((row) => row.endpoint).sort();

  it.each([404, 410])("is forgotten when it is gone for good (%i)", async (statusCode) => {
    refuse(statusCode);
    expect(await sendPushToAll({ title: "Hello", body: "..." })).toBe(1);
    expect(phones()).toEqual(["https://push.test/partner"]);
  });

  it.each([
    ["its service is down", 503],
    ["its service is busy", 429],
    ["no answer came", undefined],
  ])("is kept when the trouble may pass (%s)", async (_why, statusCode) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    refuse(statusCode);
    expect(await sendPushToAll({ title: "Hello", body: "..." })).toBe(1);
    expect(phones()).toEqual(["https://push.test/owner", "https://push.test/partner"]);
  });
});

describe("an alert the push service didn't take", () => {
  const MINUTES = 60_000;
  const down = (statusCode?: number, body?: string) => async (to: string) => {
    if (to.endsWith("partner")) throw Object.assign(new Error("no"), { statusCode, body });
  };
  const sentTo = (who: SessionRole) => asked.filter((a) => a.to.endsWith(who)).length;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => void vi.useRealTimers());

  it("is sent again only to the phone it missed, until it arrives", async () => {
    service = down(503);
    expect(await sendPushToAll({ title: "⏰ Dinner", body: "..." }, undefined, { retry: true })).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    service = async () => ({});
    await vi.advanceTimersByTimeAsync(60 * MINUTES);
    expect([sentTo("owner"), sentTo("partner")]).toEqual([1, 3]);
  });

  it("is given up after a few tries, and at once when trying again is no use", async () => {
    service = down();
    await sendPushToAll({ title: "Hello", body: "..." }, ["partner"], { retry: true });
    await vi.advanceTimersByTimeAsync(60 * MINUTES);
    expect(sentTo("partner")).toBe(5);

    service = down(403);
    await sendPushToAll({ title: "Hello", body: "..." }, ["partner"], { retry: true });
    await vi.advanceTimersByTimeAsync(60 * MINUTES);
    expect(sentTo("partner")).toBe(6);
  });

  it("isn't sent again once it no longer holds, or the phone has changed hands", async () => {
    service = down(503);
    let holds = true;
    await sendPushToAll({ title: "⏰ Dinner", body: "..." }, ["partner"], { retry: () => holds });
    holds = false;
    await sendPushToAll({ title: "Yours", body: "..." }, ["partner"], { retry: true });
    pushRepo.add({ endpoint: "https://push.test/partner", keys: { p256dh: "p", auth: "a" } }, "owner");
    await vi.advanceTimersByTimeAsync(60 * MINUTES);
    expect(sentTo("partner")).toBe(2);
  });

  it("is remembered with the service's own reason until one gets through", async () => {
    service = down(403, '{"reason":"BadJwtToken"}');
    await sendPushToAll({ title: "Hello", body: "..." });
    expect(describeSession("owner").theirAlerts).toEqual({ on: true, missed: "403 BadJwtToken" });
    expect(describeSession("partner").theirAlerts).toEqual({ on: true, missed: "" });
    expect(sentMessage(0, "partner")).toMatch("didn’t get through");
    service = async () => ({});
    await sendPushToAll({ title: "Hello", body: "..." });
    expect(describeSession("owner").theirAlerts.missed).toBe("");
  });

  it("isn't counted as missed when another of their devices has it", async () => {
    pushRepo.add({ endpoint: "https://push.test/tablet-partner", keys: { p256dh: "p", auth: "a" } }, "partner");
    service = async (to) => {
      if (to.endsWith("tablet-partner")) throw Object.assign(new Error("no"), { statusCode: 403 });
    };
    expect(await sendPushToAll({ title: "Hello", body: "..." }, ["partner"])).toBe(1);
    expect(describeSession("owner").theirAlerts).toEqual({ on: true, missed: "" });
  });

  it("says nobody is signed up once the phone has ended it", async () => {
    service = down(410);
    await sendPushToAll({ title: "Hello", body: "..." }, ["partner"]);
    expect(describeSession("owner").theirAlerts.on).toBe(false);
    expect(sentMessage(0, "partner")).toMatch("no device is signed up");
  });
});

describe("the address alerts are signed with", () => {
  afterEach(() => vi.unstubAllEnvs());
  const signed = async (appUrl: string, opened = "") => {
    vi.stubEnv("APP_URL", appUrl);
    settingsRepo.setKV(KV_APP_ORIGIN, opened);
    expect(await sendPushToAll({ title: "Hello", body: "..." }, ["owner"])).toBe(1);
    return signedBy;
  };

  it("is one that exists: the app's own, or a stand-in web-push accepts", async () => {
    expect(await signed("https://donex.example.com/")).toBe("https://donex.example.com");
    expect(await signed("", "https://opened.example.com")).toBe("https://opened.example.com");
    for (const unusable of ["", "donex.example.com", "http://donex.example.com", "https://localhost:3000"]) {
      expect(await signed(unusable)).toBe("mailto:donex@example.com");
    }
  });
});

describe("who did the tagging", () => {
  const edit = async (id: string, patch: object, by: SessionRole) => {
    role = by;
    await PATCH(new NextRequest("http://x", { method: "PATCH", body: JSON.stringify(patch) }), { params: Promise.resolve({ id }) });
    return tasksRepo.get(id)!.assignedBy ?? null;
  };

  it("is kept through other edits, and cleared with the tag", async () => {
    const { id } = tasksRepo.create({ title: "Book the vet", space: "joint" }, "owner");
    expect(await edit(id, { assignedTo: "partner" }, "partner")).toBe("partner"); // claimed by the partner
    expect(await edit(id, { title: "Book the vet for Friday", assignedTo: "partner" }, "owner")).toBe("partner");
    expect(await edit(id, { assignedTo: null }, "owner")).toBeNull();
    expect(await edit(id, { assignedTo: "partner" }, "owner")).toBe("owner");
  });
});
