import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// A phone in Los Angeles, for a user whose zone is New York.
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = "America/Los_Angeles";

const {
  allDayKey,
  atTimeToday,
  awayOffset,
  dayHeading,
  deadlineChip,
  dueLabel,
  isOverdue,
  keyToDate,
  onThisClock,
  setDisplayTimeZone,
  whenLabel,
} = await import("@/lib/format");
const { isoFromLocal } = await import("@/lib/utils");

const NY = "America/New_York";
/** All-day dates are stored at midnight in the user's zone. */
const allDay = (key: string) => isoFromLocal(key, "00:00", NY);

beforeAll(() => {
  vi.useFakeTimers();
  // Tue Oct 27 2026, 9:00 AM in Los Angeles, noon in New York.
  vi.setSystemTime(new Date("2026-10-27T16:00:00Z"));
});

afterEach(() => setDisplayTimeZone(null));

afterAll(() => {
  vi.useRealTimers();
  process.env.TZ = ORIGINAL_TZ;
});

describe("all-day dates without a display zone", () => {
  it("read in the device zone, as before", () => {
    // New York midnight is 9 PM the evening before here.
    expect(isOverdue(allDay("2026-10-27"), true)).toBe(true);
    expect(dueLabel(allDay("2026-10-27"), true)).toBe("Overdue · 1d");
    expect(allDayKey(allDay("2026-10-27"))).toBe("2026-10-26");
  });
});

describe("all-day dates in the display zone", () => {
  it("shows today's task as today, not overdue", () => {
    setDisplayTimeZone(NY);
    expect(isOverdue(allDay("2026-10-27"), true)).toBe(false);
    expect(dueLabel(allDay("2026-10-27"), true)).toBe("Today");
    expect(allDayKey(allDay("2026-10-27"))).toBe("2026-10-27");
  });

  it("labels the days around it", () => {
    setDisplayTimeZone(NY);
    expect(dueLabel(allDay("2026-10-26"), true)).toBe("Overdue · 1d");
    expect(isOverdue(allDay("2026-10-26"), true)).toBe(true);
    expect(dueLabel(allDay("2026-10-28"), true)).toBe("Tomorrow");
    expect(dueLabel(allDay("2026-10-30"), true)).toBe("Fri");
    expect(dueLabel(allDay("2026-11-12"), true)).toBe("Thu, Nov 12");
    expect(dueLabel(allDay("2027-01-04"), true)).toBe("Jan 4, 2027");
  });

  it("reads deadline chips the same way", () => {
    setDisplayTimeZone(NY);
    expect(deadlineChip(allDay("2026-10-27"), true)).toBe("By today");
    // Without the flag, a display-zone midnight counts as a whole day.
    expect(deadlineChip(allDay("2026-10-27"))).toBe("By today");
    expect(deadlineChip(allDay("2026-10-30"))).toBe("By Fri · 3d left");
    expect(deadlineChip(allDay("2026-10-26"))).toBe("Overdue · 1d");
  });

  it("keeps a device-local midnight on its own day", () => {
    setDisplayTimeZone(NY);
    // e.g. a date built on this device from a "YYYY-MM-DD" key
    const local = keyToDate("2026-10-30").toISOString();
    expect(allDayKey(local)).toBe("2026-10-30");
    expect(dueLabel(local, true)).toBe("Fri");
  });

  it("leaves timed tasks in the device zone", () => {
    setDisplayTimeZone(NY);
    // 3 PM in New York is noon here.
    expect(dueLabel("2026-10-27T19:00:00.000Z", false)).toBe("Today 12:00 PM");
    expect(isOverdue("2026-10-27T15:00:00.000Z", false)).toBe(true);
    expect(deadlineChip("2026-10-28T19:00:00.000Z", false)).toBe("By tomorrow");
  });

  it("ignores a zone the runtime does not know", () => {
    setDisplayTimeZone("Not/A_Zone");
    expect(dueLabel(allDay("2026-10-27"), true)).toBe("Overdue · 1d");
  });
});

describe("away from home", () => {
  it("is told by the clock, not by the name of the zone", () => {
    expect(awayOffset()).toBeUndefined(); // where home is isn't known yet
    setDisplayTimeZone("America/Vancouver");
    expect(awayOffset()).toBeUndefined();
    setDisplayTimeZone(NY);
    expect(awayOffset()).toBe(-7 * 60);
  });

  it("says with a quick add what its time comes to at home", () => {
    const cake = { dueAt: "2026-10-28T21:00:00Z", allDay: false, dueKind: "by" as const };
    const weekly = { freq: "weekly" as const, byWeekday: [3] };
    setDisplayTimeZone("America/Vancouver");
    expect(whenLabel({ ...cake, recurrence: weekly })).toBe("By Tomorrow 2:00 PM · Every week on Wed");
    setDisplayTimeZone(NY);
    expect(whenLabel(cake)).toMatch(/^By Tomorrow 2:00 PM · 5:00\sPM at home$/);
    expect(whenLabel({ dueAt: allDay("2026-10-28"), allDay: true })).toBe("Tomorrow");
    expect(whenLabel({ recurrence: null })).toBe("");
  });

  it("has tonight on Today until midnight here, not in New York", () => {
    const at = (dueAt: string, more = {}) => atTimeToday({ dueAt, dueKind: "on", allDay: false, ...more });
    expect(at("2026-10-28T05:30:00Z")).toBe(true); // 10:30 PM here, the 28th there
    expect(at("2026-10-28T08:00:00Z")).toBe(false); // 1 AM tomorrow here
    expect(at("2026-10-28T05:30:00Z", { dueKind: "by" })).toBe(false);
    expect(at(allDay("2026-10-28"), { allDay: true })).toBe(false);
  });

  it("keeps a day's ticks together in the Logbook, up to midnight here", () => {
    const tick = (completedAt: string) => ({ id: completedAt, taskId: "t", title: "t", completedAt });
    const [night, afternoon, morning, before] = ["28T05:30", "27T22:00", "27T15:49", "27T03:00"].map((at) => tick(`2026-10-${at}:00Z`));
    // By New York's days 10:30 PM here is already the 28th.
    const days = onThisClock([
      { dateLocal: "2026-10-28", entries: [night] },
      { dateLocal: "2026-10-27", entries: [afternoon, morning] },
      { dateLocal: "2026-10-26", entries: [before] },
    ]);
    expect(days.map((day) => [dayHeading(day.dateLocal), day.entries])).toEqual([
      ["Today", [night, afternoon, morning]],
      ["Yesterday", [before]],
    ]);
  });
});

describe("display zone updates", () => {
  it("tells subscribers once per change, after the current call", async () => {
    const { subscribeDisplayTimeZone, getDisplayTimeZone } = await import("@/lib/format");
    const seen: (string | null)[] = [];
    const stop = subscribeDisplayTimeZone(() => seen.push(getDisplayTimeZone()));
    setDisplayTimeZone(NY);
    expect(seen).toEqual([]);
    await Promise.resolve();
    expect(seen).toEqual([NY]);
    setDisplayTimeZone(NY); // no change, no news
    setDisplayTimeZone("Not/A_Zone"); // read as unset
    await Promise.resolve();
    expect(seen).toEqual([NY, null]);
    stop();
    setDisplayTimeZone(NY);
    await Promise.resolve();
    expect(seen).toEqual([NY, null]);
  });
});

describe("display zone in the browser", () => {
  const store = new Map<string, string>();
  const fakeWindow = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    store.clear();
  });

  it("is remembered, so a cold start reads all-day dates right away", async () => {
    (globalThis as { window?: unknown }).window = fakeWindow;
    vi.resetModules();
    const first = await import("@/lib/format");
    expect(first.getDisplayTimeZone()).toBeNull();
    first.setDisplayTimeZone(NY);
    expect(store.get("donex.displayTz")).toBe(NY);

    // The next page load, before /api/auth/me has answered.
    vi.resetModules();
    const next = await import("@/lib/format");
    expect(next.getDisplayTimeZone()).toBe(NY);
    expect(next.dueLabel(allDay("2026-10-27"), true)).toBe("Today");

    next.setDisplayTimeZone(null);
    expect(store.has("donex.displayTz")).toBe(false);
  });

  it("works without storage", async () => {
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
        removeItem: () => {
          throw new Error("blocked");
        },
      },
    };
    vi.resetModules();
    const mod = await import("@/lib/format");
    expect(mod.getDisplayTimeZone()).toBeNull();
    mod.setDisplayTimeZone(NY);
    expect(mod.getDisplayTimeZone()).toBe(NY);
  });

  it("never touches storage on the server", async () => {
    vi.resetModules();
    const mod = await import("@/lib/format");
    mod.setDisplayTimeZone(NY);
    expect(mod.getDisplayTimeZone()).toBe(NY);
    expect(store.size).toBe(0);
    mod.setDisplayTimeZone(null);
  });
});
