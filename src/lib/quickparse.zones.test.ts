import { afterAll, describe, expect, it } from "vitest";
import { parseQuickAdd } from "@/lib/quickparse";
import { localDateKey, localTimeKey } from "@/lib/utils";

// The server runs in UTC and the owner's phone in New York; the same text at
// the same moment must give the same due date in both.
const TZ = "America/New_York";
const ORIGINAL_TZ = process.env.TZ;
const local = (iso: string | null | undefined) => (iso ? `${localDateKey(iso, TZ)} ${localTimeKey(iso, TZ)}` : null);

afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

// Fri Oct 30 2026, 5:00 PM in New York.
const FRIDAY_5PM = new Date("2026-10-30T21:00:00Z");

const cases: [string, Date, string][] = [
  // A weekday and time already gone today means next week.
  ["call bob friday 2pm", FRIDAY_5PM, "2026-11-06 14:00"],
  ["standup fri 9am", FRIDAY_5PM, "2026-11-06 09:00"],
  // Still to come today stays today.
  ["dinner friday 8pm", FRIDAY_5PM, "2026-10-30 20:00"],
  // Within the minute it was typed, a time still counts as now.
  ["submit report by friday 5pm", new Date("2026-10-30T21:00:30Z"), "2026-10-30 17:00"],
  // A time alone, once gone, is tomorrow.
  ["call at 3pm", FRIDAY_5PM, "2026-10-31 15:00"],
  ["call at 9pm", FRIDAY_5PM, "2026-10-30 21:00"],
  // A whole day is only gone once it is over.
  ["friday call", FRIDAY_5PM, "2026-10-30 00:00"],
  ["oct 30 review", FRIDAY_5PM, "2026-10-30 00:00"],
  // A weekday earlier this week is next week's.
  ["monday 9am standup", FRIDAY_5PM, "2026-11-02 09:00"],
  ["tuesday catch up", FRIDAY_5PM, "2026-11-03 00:00"],
  // A day and month already gone this year means next year.
  ["doctor appt 10/30 2:15pm", new Date("2026-10-30T22:00:00Z"), "2027-10-30 14:15"],
  ["renew sep 1", FRIDAY_5PM, "2027-09-01 00:00"],
  // A stated year is kept, even in the past.
  ["file it oct 1 2026", FRIDAY_5PM, "2026-10-01 00:00"],
  // Monday morning, before 9 and after it.
  ["monday 9am standup", new Date("2026-10-26T12:00:00Z"), "2026-10-26 09:00"],
  ["monday 9am standup", new Date("2026-10-26T14:00:00Z"), "2026-11-02 09:00"],
];

for (const zone of ["UTC", "America/New_York", "America/Los_Angeles", "Asia/Kolkata"]) {
  describe(`quick-add dates with the process in ${zone}`, () => {
    for (const [input, ref, want] of cases) {
      it(`${JSON.stringify(input)} at ${ref.toISOString()} is ${want}`, () => {
        process.env.TZ = zone;
        expect(local(parseQuickAdd(input, TZ, ref).draft.dueAt)).toBe(want);
      });
    }

    it("never saves a weekday time in the past", () => {
      process.env.TZ = zone;
      const { draft } = parseQuickAdd("call bob friday 2pm", TZ, FRIDAY_5PM);
      expect(Date.parse(draft.dueAt!)).toBeGreaterThan(FRIDAY_5PM.getTime());
    });

    it("keeps an exact span and an explicit zone as instants", () => {
      process.env.TZ = zone;
      expect(parseQuickAdd("stretch in 2 hours", TZ, FRIDAY_5PM).draft.dueAt).toBe("2026-10-30T23:00:00.000Z");
      // 1pm Pacific has passed (it is 2pm there), so it is tomorrow's.
      expect(parseQuickAdd("call at 1pm PDT", TZ, FRIDAY_5PM).draft.dueAt).toBe("2026-10-31T20:00:00.000Z");
    });
  });
}

// A one-off time is read on the phone that typed it. Whole days and repeats
// stay on the home calendar, where every row and the Today list read them.
describe("quick add away from home", () => {
  const typed = (text: string, at: string, phone: string) =>
    parseQuickAdd(text, TZ, new Date(at), true, phone).draft;
  const on = (iso: string | null | undefined, tz: string) => `${localDateKey(iso!, tz)} ${localTimeKey(iso!, tz)}`;
  const LA = "America/Los_Angeles";
  // Tue Dec 22 2026 in each city.
  it.each([
    ["call mom 5pm", "2026-12-22T18:00:00Z", LA, "2026-12-22 17:00"],
    ["take meds at noon", "2026-12-22T18:00:00Z", LA, "2026-12-22 12:00"],
    ["call hotel tonight 11pm", "2026-12-23T06:30:00Z", LA, "2026-12-22 23:00"],
    ["call mom tomorrow 9am", "2026-12-23T06:30:00Z", LA, "2026-12-23 09:00"],
    ["call mom 5pm", "2026-12-22T10:00:00Z", "Europe/London", "2026-12-22 17:00"],
    ["call mom tomorrow 9am", "2026-12-21T23:00:00Z", "Asia/Tokyo", "2026-12-23 09:00"],
  ])("%s, typed at %s in %s, is %s there", (text, at, phone, want) => {
    expect(on(typed(text, at, phone).dueAt, phone)).toBe(want);
  });

  it.each([
    // 10:30 PM: home is on the 23rd already.
    ["pay rent tomorrow", "2026-12-23T06:30:00Z", LA, "2026-12-23"],
    // The 22nd is over at home, and would be overdue at once.
    ["take out trash tonight", "2026-12-23T06:30:00Z", LA, "2026-12-23"],
    // 8 AM: home is still on the 21st.
    ["pay rent tomorrow", "2026-12-21T23:00:00Z", "Asia/Tokyo", "2026-12-23"],
  ])("%s, typed at %s in %s, is all day %s at home", (text, at, phone, want) => {
    const draft = typed(text, at, phone);
    expect([draft.allDay, on(draft.dueAt, TZ)]).toEqual([true, `${want} 00:00`]);
  });

  // The hour of another zone falls on another day at home, so a repeat that has
  // already started has to step past its first days without standing still.
  it.each([
    ["call every day at 9am GMT starting dec 21", "2026-12-23T09:00:00.000Z"],
    ["take pill every day 11pm PT starting dec 21", "2026-12-23T07:00:00.000Z"],
    ["sync weekly 1am UTC starting dec 15", "2026-12-29T01:00:00.000Z"],
  ])("%s comes to an end", (text, want) => {
    expect(typed(text, "2026-12-22T15:20:00Z", TZ).dueAt).toBe(want);
  });

  it("keeps a repeat's hour and day on the home clock", () => {
    expect(on(typed("gym every monday 6am", "2026-12-22T18:00:00Z", LA).dueAt, TZ)).toBe("2026-12-28 06:00");
  });
});
