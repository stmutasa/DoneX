// Whose phone each scheduled job reaches, what Bedtime holds back, and that a
// job runs once for its time, not once for every minute that time stays open.
// When each one is due is covered in scheduler.test.ts.
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-jobs-"));
process.env.DATA_DIR = DIR;

/** What went out, and what the scheduler asked for. */
const fake = vi.hoisted(() => ({
  pushes: [] as { title: string; body: string; to?: string[] }[],
  /** how many phones each of them reaches */
  reached: 1,
  scans: 0,
  /** how many new mails each scan finds */
  mail: 0,
  /** the items of each triage run, and whether the model answers for them */
  triaged: [] as string[][],
  answers: true,
  modelChecks: 0,
  backups: 0,
  diskFull: false,
  /** each look at what is waiting: whether it was a full one */
  handledChecks: [] as boolean[],
  fullAt: 0,
}));

vi.mock("@/lib/push", () => ({
  hasPushSubscriptions: () => true,
  sendPushToAll: async ({ title, body }: { title: string; body: string }, to?: string[]) => {
    fake.pushes.push({ title, body, to });
    return fake.reached;
  },
}));
vi.mock("@/lib/ai", () => ({
  dropHandled: async ({ full }: { full: boolean }) => (fake.handledChecks.push(full), full && (fake.fullAt = Date.now()), 0),
  lastFullCheck: () => fake.fullAt,
  aiConfigured: () => true,
  generateBriefing: async () => null,
  generateWeeklyReview: async () => null,
  generateJointDigest: async (role: string) => `The day of the ${role}`,
  refreshFallbackModel: async () => void fake.modelChecks++,
  expireStaleInbox: () => 0,
  triageItems: async (ids: string[]) => {
    fake.triaged.push(ids);
    return ids.map((id) => {
      if (!fake.answers) return { status: "rejected", reason: new Error("The AI provider is overloaded.") };
      inboxRepo.setSuggestion(id, { action: "task", reason: "", task: { title: "Call back" } });
      return { status: "fulfilled", value: null };
    });
  },
}));
vi.mock("@/lib/google/gmail", () => ({
  scanGmail: async () => {
    fake.scans++;
    for (let i = 0; i < fake.mail; i++) {
      inboxRepo.create({ source: "gmail", externalId: `${fake.scans}-${i}`, content: "Your statement is ready" });
    }
    return fake.mail;
  },
}));
vi.mock("@/lib/jointFeeds", () => ({ ownerTrips: async () => ({ trips: [], warning: null }) }));
vi.mock("@/lib/backup", () => ({
  runBackup: () => {
    fake.backups++;
    if (fake.diskFull) throw new Error("no space left on device");
    return { bytes: 4096 };
  },
}));
vi.mock("@/lib/weekAheadStore", () => ({
  buildWeekAhead: async (role: string) => ({ text: `The week of the ${role}`, missing: "" }),
}));

const { getDb } = await import("@/lib/db");
const { googleRepo, inboxRepo, settingsRepo } = await import("@/lib/db/repos");
const { isoFromLocal } = await import("@/lib/utils");
const scheduler = await import("@/lib/scheduler");

const NY = "America/New_York";
const SUNDAY = "2026-10-25";
const TUESDAY = "2026-10-27";
const WEDNESDAY = "2026-10-28";

/** One tick at a time of day in New York. */
async function tickAt(day: string, time: string): Promise<void> {
  vi.setSystemTime(new Date(isoFromLocal(day, time, NY)));
  await scheduler.tick();
}

/** Google connected, with its mail checks on. */
function connectGmail(): void {
  googleRepo.save({ accessToken: "a", refreshToken: "r", expiry: "2030-01-01T00:00:00Z", email: "me@example.com", scopes: [] });
  settingsRepo.updateApp({ google: { gmailScanEnabled: true } });
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterAll(() => {
  vi.useRealTimers();
  fs.rmSync(DIR, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Everything quiet; each test turns on what it is about.
beforeEach(() => {
  Object.assign(fake, { pushes: [], reached: 1, scans: 0, mail: 0, triaged: [], answers: true, modelChecks: 0, backups: 0, diskFull: false, handledChecks: [], fullAt: 0 });
  getDb().exec("DELETE FROM settings; DELETE FROM inbox_items; DELETE FROM google_tokens;");
  settingsRepo.updateApp({
    tz: NY,
    google: { gmailScanEnabled: false },
    notifications: { remindersEnabled: false, briefingEnabled: false, weeklyReviewEnabled: false, quietHoursEnabled: false },
    joint: {
      partnerPinHash: "set",
      ownerDigestEnabled: false,
      partnerDigestEnabled: false,
      ownerWeekAheadEnabled: false,
      partnerWeekAheadEnabled: false,
      nudgeEnabled: false,
    },
  });
});

describe("whose phone it reaches", () => {
  const digests = { ownerDigestEnabled: true, ownerDigestTime: "07:00", partnerDigestEnabled: true, partnerDigestTime: "10:00" };
  const weeksAhead = { ownerWeekAheadEnabled: true, ownerWeekAheadTime: "18:00", partnerWeekAheadEnabled: true, partnerWeekAheadTime: "20:30" };
  const texts = () => fake.pushes.map((p) => [p.body, p.to]);

  it("sends the briefing, the review and the backup to the owner", async () => {
    settingsRepo.updateApp({
      notifications: { briefingEnabled: true, briefingTime: "07:00", weeklyReviewEnabled: true, weeklyDay: 0, weeklyTime: "18:00" },
    });
    for (const time of ["07:01", "18:01", "21:01"]) await tickAt(SUNDAY, time);
    expect(fake.pushes.map((p) => [p.title, p.to])).toEqual([
      ["Good morning ☀️", ["owner"]],
      ["Your week in review", ["owner"]],
      ["Weekly backup ready", ["owner"]],
    ]);
  });

  it("sends each morning digest to the one it is about, at their own hour", async () => {
    settingsRepo.updateApp({ joint: digests });
    await tickAt(TUESDAY, "07:01");
    expect(texts()).toEqual([["The day of the owner", ["owner"]]]);
    await tickAt(TUESDAY, "10:01");
    expect(texts().slice(1)).toEqual([["The day of the partner", ["partner"]]]);
  });

  it("sends each week ahead to the one it is about, at their own hour", async () => {
    settingsRepo.updateApp({ joint: weeksAhead });
    await tickAt(SUNDAY, "18:01");
    expect(texts()).toEqual([["The week of the owner", ["owner"]]]);
    await tickAt(SUNDAY, "20:31");
    expect(texts().slice(1)).toEqual([["The week of the partner", ["partner"]]]);
  });

  it("leaves out whoever turned theirs off", async () => {
    settingsRepo.updateApp({ joint: { ...digests, ...weeksAhead, partnerDigestEnabled: false, ownerWeekAheadEnabled: false } });
    for (const time of ["18:01", "20:31"]) await tickAt(SUNDAY, time);
    for (const time of ["07:01", "10:01"]) await tickAt(TUESDAY, time);
    expect(texts()).toEqual([["The week of the partner", ["partner"]], ["The day of the owner", ["owner"]]]);
  });

  it("sends the partner neither until they have a PIN", async () => {
    settingsRepo.updateApp({ joint: { ...digests, ...weeksAhead, partnerPinHash: "" } });
    await tickAt(SUNDAY, "20:31");
    await tickAt(TUESDAY, "10:01");
    expect(texts()).toEqual([]);
  });
});

describe("new mail", () => {
  beforeEach(() => {
    connectGmail();
    fake.mail = 1;
  });

  // Triage, which first runs at 6, has a mail check of its own.
  it("isn't looked for while that is switched off", async () => {
    settingsRepo.updateApp({ google: { gmailScanEnabled: false } });
    for (const time of ["05:00", "06:01"]) await tickAt(TUESDAY, time);
    expect(fake.scans).toBe(0);
  });

  it("isn't looked for during Bedtime, but as soon as it ends", async () => {
    settingsRepo.updateApp({ notifications: { quietHoursEnabled: true, quietStart: "22:00", quietEnd: "08:30" } });
    for (const time of ["02:30", "06:01", "08:29"]) await tickAt(TUESDAY, time);
    expect([fake.scans, fake.pushes]).toEqual([0, []]);
    await tickAt(TUESDAY, "08:30");
    expect([fake.scans, fake.pushes.length]).toEqual([1, 1]);
  });

  it("is looked for once an hour, at night too when Bedtime is off", async () => {
    for (const time of ["02:00", "02:01", "02:59", "03:00", "03:01"]) await tickAt(TUESDAY, time);
    expect(fake.scans).toBe(2);
  });

  it("is announced to the owner, twice a day at most", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {}); // it notes each alert it holds back
    // All one day to the owner, though from 8 PM it is Wednesday in UTC.
    for (const time of ["17:00", "18:00", "22:30", "23:30"]) await tickAt(TUESDAY, time);
    expect(fake.scans).toBe(4);
    expect(fake.pushes.map((p) => p.to)).toEqual([["owner"], ["owner"]]);
    await tickAt(WEDNESDAY, "09:00");
    expect(fake.pushes).toHaveLength(3);
  });

  it("still has its two alerts when earlier ones reached nobody", async () => {
    fake.reached = 0;
    for (const time of ["09:00", "10:00"]) await tickAt(TUESDAY, time);
    fake.reached = 1;
    for (const time of ["11:00", "12:00"]) await tickAt(TUESDAY, time);
    expect(fake.pushes).toHaveLength(4);
  });
});

describe("scheduled triage", () => {
  const thought = (content: string) => inboxRepo.create({ source: "quick", content })!.id;

  it("runs once at its time, and leaves what comes in after to the next one", async () => {
    const first = thought("Call Mom");
    await tickAt(TUESDAY, "14:00");
    const second = thought("Bring milk");
    for (const time of ["14:01", "14:02", "15:30"]) await tickAt(TUESDAY, time);
    expect(fake.triaged).toEqual([[first]]);
    await tickAt(TUESDAY, "20:00");
    expect(fake.triaged).toEqual([[first], [second]]);
  });

  it("asks again about an item it got no answer for at the next time, not the next minute", async () => {
    fake.answers = false;
    const id = thought("Call Mom");
    for (const time of ["14:00", "14:01", "14:02", "20:00", "20:01"]) await tickAt(TUESDAY, time);
    expect(fake.triaged).toEqual([[id], [id]]);
  });
});

describe("forwarded texts", () => {
  const text = (content: string) => inboxRepo.create({ source: "sms", content })!.id;

  it("are sorted as they come, and those of the next hour together", async () => {
    await tickAt(TUESDAY, "15:00");
    const first = text("Can you pick up milk?");
    for (const time of ["15:01", "15:02"]) await tickAt(TUESDAY, time);
    expect(fake.triaged).toEqual([[first]]);
    const later = [text("And eggs")];
    await tickAt(TUESDAY, "15:40");
    later.push(text("Never mind the eggs"));
    await tickAt(TUESDAY, "16:00");
    expect(fake.triaged).toHaveLength(1);
    for (const time of ["16:01", "16:02"]) await tickAt(TUESDAY, time);
    expect(fake.triaged.slice(1).map((ids) => new Set(ids))).toEqual([new Set(later)]);
  });

  it("go with everything else at a triage time, and aren't sorted twice", async () => {
    await tickAt(TUESDAY, "13:59");
    const id = text("Can you pick up milk?");
    for (const time of ["14:00", "14:01", "15:30"]) await tickAt(TUESDAY, time);
    expect(fake.triaged).toEqual([[id]]);
  });

  it("that got no answer wait for the next triage time, and don't hold up later ones", async () => {
    fake.answers = false;
    await tickAt(TUESDAY, "15:00");
    const first = text("Can you pick up milk?");
    for (const time of ["15:01", "15:02", "16:01", "17:01"]) await tickAt(TUESDAY, time);
    expect(fake.triaged).toEqual([[first]]);
    fake.answers = true;
    const second = text("And eggs");
    await tickAt(TUESDAY, "18:00");
    expect(fake.triaged[1]).toEqual([second]);
    await tickAt(TUESDAY, "20:00");
    expect(fake.triaged[2]).toEqual([first]);
  });

  it("wait for the morning when they come at bedtime", async () => {
    settingsRepo.updateApp({ notifications: { quietHoursEnabled: true, quietStart: "22:00", quietEnd: "07:00" } });
    await tickAt(TUESDAY, "22:30");
    const id = text("Running late tomorrow");
    for (const time of ["00:00", "03:00", "06:00", "06:59"]) await tickAt(WEDNESDAY, time);
    expect(fake.triaged).toEqual([]);
    await tickAt(WEDNESDAY, "07:00");
    expect(fake.triaged).toEqual([[id]]);
  });
});

describe("the backup model", () => {
  it("is looked up once a day", async () => {
    settingsRepo.updateApp({ ai: { provider: "anthropic", fallbackProvider: "openai" } });
    for (const time of ["09:00", "09:01", "23:59"]) await tickAt(TUESDAY, time);
    expect(fake.modelChecks).toBe(1);
    await tickAt(WEDNESDAY, "00:00");
    expect(fake.modelChecks).toBe(2);
  });
});

describe("a weekly backup that fails", () => {
  it("is tried again the same evening, and the owner is told once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fake.diskFull = true;
    for (const time of ["21:00", "21:01", "21:29", "21:30", "21:31"]) await tickAt(SUNDAY, time);
    expect(fake.backups).toBe(2);
    fake.diskFull = false;
    for (const time of ["22:00", "22:01", "22:30"]) await tickAt(SUNDAY, time);
    expect(fake.backups).toBe(3);
    expect(fake.pushes.map((p) => [p.title, p.to])).toEqual([
      ["This week's backup failed", ["owner"]],
      ["Weekly backup ready", ["owner"]],
    ]);
  });
});

describe("what was taken care of", () => {
  it("is looked for once an hour, at everything a few times a day, and not at Bedtime", async () => {
    settingsRepo.updateApp({ notifications: { quietHoursEnabled: true, quietStart: "22:00", quietEnd: "06:00" } });
    for (const time of ["05:00", "09:00", "09:01", "09:30", "10:01", "11:02", "14:59"]) await tickAt(TUESDAY, time);
    expect(fake.handledChecks).toEqual([true, false, false, true]);
  });
});
