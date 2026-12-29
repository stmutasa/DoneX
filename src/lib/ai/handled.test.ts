// Clearing what the user has taken care of since it landed in the inbox,
// against a made-up mailbox and a scripted model.
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompleteArgs, ProviderAdapter, ProviderConfig } from "@/lib/ai/provider";
import { citedEvidence, evidenceLinker, topicWords, type Evidence } from "@/lib/handled";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-handled-"));
process.env.DATA_DIR = DIR;

const model = vi.hoisted(() => ({
  answer: (_args: CompleteArgs): string => "{}",
  calls: [] as CompleteArgs[],
}));
vi.mock("@/lib/ai/adapters", async (original) => {
  const cfg: ProviderConfig = { kind: "openai", baseUrl: "", apiKey: "test", model: "test" };
  const adapter: ProviderAdapter = {
    complete: async (args) => (model.calls.push(args), model.answer(args)),
    stream: async () => ({ text: "", toolCalls: [] }),
    models: async () => [],
  };
  return {
    ...(await original<object>()),
    aiConfigured: () => true,
    callWithFailover: <T>(run: (c: ProviderConfig, a: ProviderAdapter) => Promise<T>) => run(cfg, adapter),
  };
});
vi.mock("@/lib/jointFeeds", () => ({ ownerTrips: async () => ({ trips: [], warning: null }) }));

interface Mail { id: string; thread: string; at: number; from?: string; to?: string; subject: string; snippet?: string }
const google = vi.hoisted(() => ({
  mail: [] as Mail[],
  events: [] as object[],
  asked: [] as string[],
  down: false,
}));
vi.mock("@/lib/google/oauth", async (original) => ({
  ...(await original<object>()),
  isGoogleConnected: () => true,
  googleFetch: async (raw: string) => {
    google.asked.push(raw);
    if (google.down) return new Response("", { status: 503 });
    const url = new URL(raw);
    if (url.pathname.includes("/calendar/")) return Response.json({ items: google.events });
    const id = url.pathname.split("/messages/")[1];
    if (!id) {
      const sent = url.searchParams.get("q")!.startsWith("in:sent");
      return Response.json({ messages: google.mail.filter((m) => !!m.to === sent).map((m) => ({ id: m.id })) });
    }
    const m = google.mail.find((x) => x.id === id);
    if (!m) return new Response("", { status: 404 });
    return Response.json({
      id,
      threadId: m.thread,
      labelIds: m.to ? ["SENT"] : ["INBOX"],
      snippet: m.snippet ?? "",
      internalDate: String(m.at),
      payload: { headers: [{ name: "Subject", value: m.subject }, { name: "From", value: m.from ?? "me@example.com" }, { name: "To", value: m.to ?? "me@example.com" }] },
    });
  },
}));

const { getDb } = await import("@/lib/db");
const { inboxRepo, settingsRepo, tasksRepo } = await import("@/lib/db/repos");
const { triageInboxItem } = await import("@/lib/ai/generate");
const { dropHandled } = await import("@/lib/ai/handled");
const { forgetRecent } = await import("@/lib/google/recent");

const HOUR = 3_600_000;
const ago = (hours: number) => Date.now() - hours * HOUR;
const iso = (hours: number) => new Date(ago(hours)).toISOString();

/** An email that is waiting with a suggestion, as triage left it. */
function waiting(m: Mail, title = "Send the form") {
  google.mail.push(m);
  const item = inboxRepo.create({
    source: "gmail",
    externalId: `gmail:${m.id}`,
    fromLabel: m.from!.replace(/ *<.*/, ""),
    content: `${m.subject} — ${m.snippet ?? ""}`,
    receivedAt: new Date(m.at).toISOString(),
  })!;
  inboxRepo.setSuggestion(item.id, { action: "task", reason: "Ana is waiting", task: { title } });
  return item.id;
}
const form: Mail = { id: "m1", thread: "t1", at: ago(30), from: "Ana Ruiz <ana@school.org>", subject: "Trip form", snippet: "Please send the signed form" };
const reply: Mail = { id: "m2", thread: "t1", at: ago(3), to: "Ana Ruiz <ana@school.org>", subject: "Re: Trip form", snippet: "Attached, signed." };

/** Says "handled" for each item, on the first line that contains `on`. */
const saysHandled = (on: string) => {
  model.answer = ({ prompt }) => {
    const label = prompt.match(new RegExp(`\\[([A-Z])(\\d+)\\][^\\n]*${on}`));
    return JSON.stringify({ handled: label ? [{ item: label[1], line: label[1] + label[2], reason: "You sent Ana the form" }] : [] });
  };
};
const lines = (call = model.calls.at(-1)!) => call.prompt.match(/^\[[A-Z]\d+\].*$/gm) ?? [];

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));
beforeEach(() => {
  getDb().exec("DELETE FROM inbox_items; DELETE FROM tasks; DELETE FROM completions; DELETE FROM settings;");
  settingsRepo.updateApp({ tz: "America/New_York", google: { gmailScanEnabled: true } });
  forgetRecent();
  Object.assign(google, { mail: [], events: [], asked: [], down: false });
  Object.assign(model, { calls: [], answer: () => '{"handled": []}' });
});

describe("dropHandled", () => {
  it("clears an email the user has answered since, and History says why", async () => {
    const id = waiting(form);
    google.mail.push(reply);
    saysHandled("Attached, signed");
    expect(await dropHandled({ full: false })).toBe(1);
    expect(inboxRepo.get(id)).toMatchObject({
      status: "dismissed",
      suggestion: { handled: true, autoDismissed: true, reason: "You sent Ana the form", task: { title: "Send the form" } },
    });
  });

  it("asks nothing when nothing has happened, and never the same thing twice", async () => {
    waiting(form);
    expect(await dropHandled({ full: true })).toBe(0);
    expect(model.calls).toHaveLength(0);
    google.mail.push({ ...reply, snippet: "Will do tomorrow" });
    forgetRecent();
    await dropHandled({ full: true });
    await dropHandled({ full: true });
    expect(model.calls).toHaveLength(1);
    expect(inboxRepo.newCount()).toBe(1); // only a promise: it stays
  });

  it("asks about several items in one call, each with its own lines", async () => {
    waiting(form);
    waiting({ id: "b1", thread: "t2", at: ago(50), from: "Con Edison <bills@coned.com>", subject: "Your electric bill is due" }, "Pay the electric bill");
    google.mail.push(reply, { id: "b2", thread: "t3", at: ago(2), from: "Con Edison <pay@coned.com>", subject: "Payment received", snippet: "Electric service" });
    await dropHandled({ full: true });
    expect(model.calls).toHaveLength(1);
    expect(lines()).toHaveLength(2);
    expect(lines().find((l) => l.includes("Payment received"))).toContain("Con Edison wrote");
  });

  it("leaves a later email that only shares a word for the full check", async () => {
    waiting({ id: "b1", thread: "t2", at: ago(50), from: "Con Edison <bills@coned.com>", subject: "Your electric bill is due" });
    google.mail.push({ id: "b2", thread: "t3", at: ago(2), from: "Bank <no-reply@bank.com>", subject: "You paid Con Edison" });
    await dropHandled({ full: false });
    expect(model.calls).toHaveLength(0);
    await dropHandled({ full: true });
    expect(model.calls).toHaveLength(1);
  });

  it("counts what either person ticked off, a later text and a new event", async () => {
    const texted = inboxRepo.create({ source: "sms", fromLabel: "+1555", content: "Time to book the dentist", receivedAt: iso(40) })!;
    inboxRepo.setSuggestion(texted.id, { action: "task", reason: "", task: { title: "Book the dentist" } });
    const mine = tasksRepo.create({ title: "Dentist: call them" });
    const theirs = tasksRepo.create({ title: "Dentist for the kids", space: "joint" });
    tasksRepo.setDone(mine.id, true);
    tasksRepo.setDone(theirs.id, true, { by: "partner" });
    inboxRepo.create({ source: "sms", fromLabel: "+1777", content: "Your dentist visit is booked", receivedAt: iso(1) });
    google.events = [{ id: "e1", summary: "Dentist", created: iso(5), start: { date: "2027-02-03" }, end: { date: "2027-02-04" } }];
    await dropHandled({ full: false });
    const all = lines().join("\n");
    for (const part of ['the user ticked off "Dentist: call', "their partner ticked off", "text from +1777", 'calendar: "Dentist", on 2027-02-03']) expect(all).toContain(part);
  });

  it("drops nothing on a line it wasn't shown", async () => {
    const id = waiting(form);
    google.mail.push(reply);
    for (const line of ["A9", "B1", "", "reply"]) {
      settingsRepo.setKV("inbox.handledCheck", "");
      model.answer = () => JSON.stringify({ handled: [{ item: "A", line, reason: "done" }] });
      expect(await dropHandled({ full: true })).toBe(0);
    }
    expect(inboxRepo.get(id)?.status).toBe("new");
  });

  it("leaves alone what the user brought back, and what they settle meanwhile", async () => {
    const id = waiting(form);
    google.mail.push(reply);
    saysHandled("Attached");
    const says = model.answer;
    model.answer = (args) => (inboxRepo.resolve(id, "resolved", "task-1"), says(args));
    expect(await dropHandled({ full: true })).toBe(0);
    expect(inboxRepo.get(id)).toMatchObject({ status: "resolved", resolvedTaskId: "task-1" });

    inboxRepo.restore(id);
    inboxRepo.setSuggestion(id, { action: "task", reason: "", task: { title: "Send the form" } });
    expect(await dropHandled({ full: true })).toBe(0);
    expect(model.calls).toHaveLength(1);
  });

  it("asks again after an outage, but not after a useless answer that was paid for", async () => {
    waiting(form);
    google.mail.push(reply);
    model.answer = () => { throw new Error("fetch failed"); };
    await expect(dropHandled({ full: true })).rejects.toThrow();
    model.answer = () => "no idea";
    await expect(dropHandled({ full: true })).rejects.toThrow();
    const paid = model.calls.length;
    expect(await dropHandled({ full: true })).toBe(0);
    expect(model.calls).toHaveLength(paid);
  });

  it("keeps everything when Google can't be read", async () => {
    waiting(form);
    google.mail.push(reply);
    google.down = true;
    expect(await dropHandled({ full: true })).toBe(0);
    expect(inboxRepo.newCount()).toBe(1);
  });

  it("reads other people's mail only when mail import is on", async () => {
    settingsRepo.updateApp({ google: { gmailScanEnabled: false } });
    waiting(form);
    await dropHandled({ full: true });
    const lists = google.asked.filter((u) => u.includes("/messages?"));
    expect(lists).toHaveLength(1);
    expect(lists[0]).toContain("in%3Asent");
  });

  it("fetches each message once", async () => {
    waiting(form);
    google.mail.push(reply);
    await dropHandled({ full: true });
    await dropHandled({ full: true });
    expect(google.asked.filter((u) => u.includes("/messages/m2"))).toHaveLength(1);
  });
});

describe("triage", () => {
  const fresh = (m: Mail) => {
    const id = waiting(m);
    getDb().prepare("UPDATE inbox_items SET suggestion=NULL WHERE id=?").run(id);
    return id;
  };
  const verdict = (handledBy: string) => () => JSON.stringify({ decision: "handled", handledBy, reason: "You sent it" });

  it("drops a new item that was already answered, and isn't asked about it again", async () => {
    const id = fresh(form);
    google.mail.push(reply);
    model.answer = verdict("A1");
    expect(await triageInboxItem(id)).toMatchObject({ status: "dismissed", suggestion: { handled: true, reason: "You sent it" } });
    expect(model.calls[0].prompt).toContain("Attached, signed.");
    expect(model.calls[0].shared![1]).toContain("[S1]");
  });

  it("doesn't pay to check an item again on what triage just saw", async () => {
    const id = fresh(form);
    google.mail.push(reply);
    model.answer = () => JSON.stringify({ decision: "note", reason: "", note: { title: "t", content: "c" } });
    await triageInboxItem(id);
    await dropHandled({ full: true });
    expect(model.calls).toHaveLength(1);
  });

  it("keeps it in front of the user when the line is missing or older than the item", async () => {
    google.mail.push({ ...reply, id: "old", thread: "x", at: ago(40) });
    for (const by of ["", "S1", "S7"]) {
      const id = fresh({ ...form, id: `f${by}` });
      model.answer = verdict(by);
      expect((await triageInboxItem(id)).status).toBe("new");
    }
  });

  it("never calls handled what the user brought back", async () => {
    const id = fresh(form);
    google.mail.push(reply);
    inboxRepo.resolve(id, "dismissed");
    inboxRepo.restore(id);
    model.answer = verdict("S1");
    expect((await triageInboxItem(id)).status).toBe("new");
    expect(model.calls[0].prompt).toContain("brought this item back");
  });
});

describe("linking", () => {
  const e = (id: string, text: string, more: Partial<Evidence> = {}): Evidence => ({ id, at: iso(1), kind: "mail", text, ...more });
  const item = { ownId: "me", receivedAt: iso(5), text: "Renew the parking permit", who: ["dmv@ny.gov"] };

  it("links by conversation, person or topic, and only what came after", () => {
    const pool = [
      e("topic", "DMV wrote: your renewal is complete"),
      e("person", "DMV wrote: hello", { who: ["dmv@ny.gov"] }),
      e("none", "Bo wrote: lunch?"),
      e("before", "your permit", { at: iso(9) }),
      e("me", "parking permit"),
    ];
    expect(evidenceLinker(pool)(item).map((l) => l.id).sort()).toEqual(["person", "topic"]);
  });

  it("puts the user's own doings first and stops at ten", () => {
    const pool = [...Array.from({ length: 6 }, (_, i) => e(`p${i}`, "permit news")), ...Array.from({ length: 20 }, (_, i) => e(`w${i}`, "x", { who: item.who })), e("done", 'ticked off "Parking permit"', { kind: "done", at: iso(4) })];
    const linked = evidenceLinker(pool)(item);
    expect(linked).toHaveLength(10);
    expect(linked[0].id).toBe("done");
  });

  it("ignores words that are everywhere", () => {
    const pool = Array.from({ length: 100 }, (_, i) => e(`n${i}`, "someone wrote: permit"));
    expect(evidenceLinker(pool)(item)).toEqual([]);
    expect([...topicWords("Please see your account #48213 today")]).toEqual(["48213"]);
  });

  it("needs a shown line from after the item", () => {
    const shown = new Map([["A1", e("x", "t")], ["A2", e("y", "t", { at: iso(9) })]]);
    expect(citedEvidence("[a1]", shown, item.receivedAt)?.id).toBe("x");
    expect(citedEvidence("A2", shown, item.receivedAt)).toBeNull();
    expect(citedEvidence("", shown, item.receivedAt)).toBeNull();
  });
});
