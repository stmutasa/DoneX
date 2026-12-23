// Whose event is whose in the Sunday week-ahead, and what happens when a calendar can't be read.
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, SessionRole } from "@/lib/types";
import type { FeedResult } from "@/lib/jointFeeds";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-week-"));
process.env.DATA_DIR = DIR;
process.env.ANTHROPIC_API_KEY = "test";

const ev = (title: string, start: string): CalendarEvent => ({
  id: `${title}-${start}`, title, start, end: start, allDay: false, location: null,
});
const REVIEW = ev("Performance review", "2026-11-09T15:00:00.000Z");
const DENTIST = ev("Dentist", "2026-11-10T20:00:00.000Z");
const DINNER = ev("Dinner with the Lees", "2026-11-11T23:00:00.000Z");

let sam: Partial<FeedResult>;
let annette: Partial<FeedResult>;
vi.mock("@/lib/jointFeeds", async (original) => ({
  ...(await original<object>()),
  ownerEvents: async () => ({ events: [], source: "ics", warning: null, ...sam }),
  partnerEvents: async () => ({ events: [], source: "ics", warning: null, ...annette }),
}));

const { settingsRepo } = await import("@/lib/db/repos");
const { buildWeekAhead, weekEvents } = await import("@/lib/weekAheadStore");

let prompt = "";
let answer = '{"digest":"A busy one."}';
vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
  prompt = JSON.stringify(JSON.parse(String(init.body)));
  return new Response(
    JSON.stringify({ content: [{ type: "text", text: answer }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }),
  );
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  sam = { events: [REVIEW, DINNER] };
  annette = { events: [DENTIST, { ...DINNER, id: "their-copy" }] };
  prompt = "";
  answer = '{"digest":"A busy one."}';
  settingsRepo.updateApp({
    tz: "America/New_York",
    joint: { ownerName: "Sam", partnerName: "Annette" },
    ai: { provider: "anthropic", model: "claude-test" },
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(DIR, { recursive: true, force: true });
});

const SUNDAY = "2026-11-08";
const write = (role: SessionRole) => buildWeekAhead(role, SUNDAY);

describe("the week ahead's calendar", () => {
  it("counts an evening on both calendars once, and knows whose the rest are", async () => {
    const { events } = await weekEvents(settingsRepo.getApp(), SUNDAY);
    expect(events.map((e) => [e.title, e.who])).toEqual([
      ["Performance review", "owner"],
      ["Dinner with the Lees", "both"],
      ["Dentist", "partner"],
    ]);
  });

  it("still calls it both of yours when it is on one calendar twice", async () => {
    annette = { events: [{ ...DINNER, id: "copy-1" }, { ...DINNER, id: "copy-2" }] };
    const { events } = await weekEvents(settingsRepo.getApp(), SUNDAY);
    expect(events.filter((e) => e.title === DINNER.title).map((e) => e.who)).toEqual(["both"]);
  });

  it("tells each of you whose is whose", async () => {
    await write("partner");
    expect(prompt).toContain("Performance review (Sam’s)");
    expect(prompt).toContain("Dentist (yours)");
    expect(prompt).toContain("Dinner with the Lees (both of you)");
    await write("owner");
    expect(prompt).toContain("Performance review (yours)");
    expect(prompt).toContain("Dentist (Annette’s)");
  });

  it("says when a calendar couldn't be read, instead of calling the week clear", async () => {
    annette = { warning: "busy" };
    expect((await write("owner")).missing).toBe("Annette’s calendar couldn’t be read.");
    expect(prompt).toContain("Annette’s calendar couldn’t be read. Its events are missing above");
    answer = "not json at all";
    expect((await write("owner")).text).toMatch(/^Week ahead: 2 things on the calendar\. Annette’s calendar couldn’t be read\.$/);

    sam = { events: [], warning: "expired" };
    expect(await write("partner")).toEqual({ text: "", missing: "Neither calendar could be read." });
  });
});
