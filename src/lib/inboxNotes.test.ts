import { describe, expect, it } from "vitest";
import { composeInboxNotes, liveSuggestion, plainTask } from "@/lib/inboxNotes";
import type { InboxItem } from "@/lib/types";

const base = {
  content: "Hi — your policy renews on the 20th. Confirm the new premium of $412 or call us.",
  fromLabel: "Ana at Statewide <ana@statewide.example>",
  source: "gmail",
  receivedAt: "2026-09-09T14:03:00.000Z",
};

describe("composeInboxNotes", () => {
  it("leads with the AI's summary of what the sender wanted", () => {
    const notes = composeInboxNotes({
      ...base,
      summary: "Ana needs you to confirm the $412 renewal premium before the 20th.",
    });
    expect(notes.startsWith("Ana needs you to confirm the $412 renewal premium before the 20th."))
      .toBe(true);
  });

  it("records where it came from", () => {
    const notes = composeInboxNotes({ ...base, summary: "Confirm the renewal." });
    expect(notes).toContain("From Ana at Statewide <ana@statewide.example>");
    expect(notes).toContain("email");
    expect(notes).toContain("Sep 9");
  });

  it("keeps the summary and the provenance on separate lines", () => {
    const notes = composeInboxNotes({ ...base, summary: "Confirm the renewal." });
    expect(notes).toBe(
      "Confirm the renewal.\n\nFrom Ana at Statewide <ana@statewide.example> · email · Sep 9",
    );
  });

  it("falls back to an excerpt when the model summarised nothing", () => {
    const notes = composeInboxNotes({ ...base, summary: "" });
    expect(notes).toContain("your policy renews on the 20th");
  });

  it("flattens the wrapped whitespace mail arrives with", () => {
    const notes = composeInboxNotes({
      ...base,
      summary: null,
      content: "Line one\n\nline   two\tline three",
    });
    expect(notes.split("\n\n")[0]).toBe("Line one line two line three");
  });

  it("trims a long excerpt at a sentence where it can", () => {
    const notes = composeInboxNotes({
      ...base,
      summary: null,
      content: `${"a".repeat(150)}. ${"b".repeat(400)}`,
    });
    const body = notes.split("\n\n")[0];
    expect(body.length).toBeLessThanOrEqual(302);
    expect(body.endsWith(".…")).toBe(true);
  });

  it("caps a rambling summary", () => {
    const notes = composeInboxNotes({ ...base, summary: "x".repeat(900) });
    expect(notes.split("\n\n")[0].length).toBe(400);
  });

  it("names texts and manual captures for what they are", () => {
    expect(composeInboxNotes({ ...base, source: "sms", summary: "s" })).toContain("· text ·");
    expect(composeInboxNotes({ ...base, source: "quick", fromLabel: "", summary: "s" })).toContain("From you · quick ·");
  });

  it("copes with a missing sender and an unparseable date", () => {
    const notes = composeInboxNotes({
      ...base,
      summary: "s",
      fromLabel: "  ",
      receivedAt: "not a date",
    });
    expect(notes).toContain("From an unknown sender");
    expect(notes.trimEnd().endsWith("email")).toBe(true);
  });
});

describe("composeInboxNotes — a deadline nobody named", () => {
  const base = {
    summary: "Ana needs the signed lease addendum back.",
    content: "Hi, could you sign and send back the addendum?",
    fromLabel: "Ana <ana@example.com>",
    source: "gmail",
    receivedAt: "2026-10-06T14:00:00Z",
  };

  it("says plainly that the deadline was suggested, and why", () => {
    const notes = composeInboxNotes({ ...base, suggestedDeadline: "Ana is waiting — two days is polite" });
    expect(notes).toContain("Suggested deadline — no date in the preview: Ana is waiting — two days is polite.");
    // A text is read in full, so there it can be said outright.
    const text = composeInboxNotes({ ...base, source: "sms", suggestedDeadline: "they are waiting" });
    expect(text).toContain("Suggested deadline — no date was given: they are waiting.");
  });

  it("sits between what was asked and where it came from", () => {
    const notes = composeInboxNotes({ ...base, suggestedDeadline: "a week is plenty" });
    const order = ["Ana needs the signed", "Suggested deadline", "From Ana"].map((s) => notes.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((i) => i >= 0)).toBe(true);
  });

  it("says nothing of the sort when the sender gave the date", () => {
    expect(composeInboxNotes({ ...base, suggestedDeadline: null })).not.toContain("Suggested deadline");
    expect(composeInboxNotes(base)).not.toContain("Suggested deadline");
  });
});

describe("composeInboxNotes in the user's timezone", () => {
  it("dates an evening email by the day it arrived where the user is", () => {
    // 9:30 PM EDT on Oct 26 is already Oct 27 in UTC, the server's clock.
    const notes = composeInboxNotes({
      ...base,
      summary: "s",
      receivedAt: "2026-10-27T01:30:00.000Z",
      tz: "America/New_York",
    });
    expect(notes.endsWith("· email · Oct 26")).toBe(true);
  });

  it("falls back to the process clock when the zone isn't a real one", () => {
    const notes = composeInboxNotes({ ...base, summary: "s", tz: "Not/AZone" });
    expect(notes).toContain("· email ·");
  });
});

const item = (over: Partial<InboxItem>): InboxItem => ({
  id: "i1",
  source: "sms",
  externalId: null,
  fromLabel: "Riverside Clinic",
  content: "Reply C to confirm",
  receivedAt: "2026-10-27T01:30:00.000Z",
  status: "new",
  suggestion: null,
  resolvedTaskId: null,
  settledAt: null,
  createdAt: "2026-10-27T01:30:00.000Z",
  ...over,
});

describe("plainTask", () => {
  it("keeps every word of an item too long for a title, and who sent it", () => {
    const content = `Your appointment is on the 4th. ${"Bring the forms, your card and the list of tablets. ".repeat(8)}Parking code 4417. Reply C to confirm`;
    const { title, notes } = plainTask(item({ content }), "America/New_York");
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title.endsWith("…")).toBe(true);
    expect(notes).toBe(`${content}\n\nFrom Riverside Clinic · text · Oct 26`);
  });

  it("doesn't repeat a short one, and adds nothing to the user's own thought", () => {
    expect(plainTask(item({})).notes).not.toContain("Reply C");
    expect(plainTask(item({ source: "quick", fromLabel: "", content: " buy stamps " }))).toEqual({ title: "buy stamps", notes: "" });
  });

  it("keeps the lines of a thought written as a list", () => {
    const list = plainTask(item({ source: "quick", content: "hardware store\nscrews\nsandpaper" }));
    expect(list).toEqual({ title: "hardware store screws sandpaper", notes: "hardware store\nscrews\nsandpaper" });
  });
});

describe("liveSuggestion", () => {
  const tz = "America/New_York";
  const now = new Date("2026-11-13T03:00:00Z"); // still Thursday the 12th in New York
  const due = (dueAt: string, dueSuggested?: boolean) =>
    liveSuggestion(item({ suggestion: { action: "task", reason: "", dueSuggested, task: { title: "t", dueAt, allDay: true } } }), tz, now)?.task?.dueAt;

  it("moves a guessed deadline that has gone by up to today", () => {
    expect(due("2026-11-10T05:00:00.000Z", true)).toBe("2026-11-12T05:00:00.000Z");
  });

  it("leaves one still ahead, and any date the sender gave", () => {
    expect(due("2026-11-12T05:00:00.000Z", true)).toBe("2026-11-12T05:00:00.000Z");
    expect(due("2026-11-10T05:00:00.000Z")).toBe("2026-11-10T05:00:00.000Z");
  });
});
