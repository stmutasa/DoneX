import { describe, expect, it } from "vitest";
import {
  daysLate,
  latenessLabel,
  nudgeText,
  nudgesFor,
  waitingLines,
  waitingOn,
} from "@/lib/nudges";
import { isOverdueIn } from "@/lib/tzLabels";
import type { Task } from "@/lib/types";

process.env.TZ = "UTC"; // the zone a call that names none falls back to

const NOW = new Date("2026-09-20T18:00:00Z");

const task = (over: Partial<Task> = {}): Task =>
  ({
    id: Math.random().toString(36).slice(2),
    title: "something",
    notes: "",
    status: "open",
    space: "joint",
    createdBy: "owner",
    assignedTo: "partner",
    priority: 0,
    dueAt: "2026-09-18T14:00:00Z",
    dueKind: "on",
    allDay: false,
    projectId: null,
    tags: [],
    parentId: null,
    recurrence: null,
    location: null,
    sort: 0,
    completedAt: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...over,
  }) as Task;

const never = () => null;
const pastDue = (t: Task, now: Date, tz = "UTC") => isOverdueIn(t.dueAt, t.allDay, tz, now);

describe("pastDue", () => {
  it("is late once the moment has gone", () => {
    expect(pastDue(task({ dueAt: "2026-09-20T17:59:00Z" }), NOW)).toBe(true);
    expect(pastDue(task({ dueAt: "2026-09-20T18:01:00Z" }), NOW)).toBe(false);
  });

  it("gives an all-day task the whole day", () => {
    const today = task({ dueAt: "2026-09-20T00:00:00", allDay: true });
    expect(pastDue(today, NOW)).toBe(false);
    const yesterday = task({ dueAt: "2026-09-19T00:00:00", allDay: true });
    expect(pastDue(yesterday, NOW)).toBe(true);
  });

  it("says no when there is no deadline at all", () => {
    expect(pastDue(task({ dueAt: null }), NOW)).toBe(false);
  });
});

describe("nudgesFor", () => {
  it("raises work the other person asked of you", () => {
    const items = nudgesFor({
      tasks: [task({ title: "renew the permit" })],
      role: "partner",
      now: NOW,
      nudgedDueAt: never,
    });
    expect(items.map((i) => i.title)).toEqual(["renew the permit"]);
    expect(items[0].daysLate).toBe(2);
  });

  it("never nudges the person who did the asking", () => {
    expect(
      nudgesFor({ tasks: [task()], role: "owner", now: NOW, nudgedDueAt: never }),
    ).toEqual([]);
  });

  it("ignores a task you tagged for yourself", () => {
    const own = task({ createdBy: "partner", assignedTo: "partner" });
    expect(
      nudgesFor({ tasks: [own], role: "partner", now: NOW, nudgedDueAt: never }),
    ).toEqual([]);
  });

  it("goes by who did the tagging, not who added the task", () => {
    const claimed = task({ createdBy: "owner", assignedTo: "partner", assignedBy: "partner" });
    const passedBack = task({ createdBy: "partner", assignedTo: "partner", assignedBy: "owner" });
    const tasks = [claimed, passedBack];
    const theirs = nudgesFor({ tasks, role: "partner", now: NOW, nudgedDueAt: never });
    expect(theirs.map((i) => i.id)).toEqual([passedBack.id]);
    expect(waitingOn(tasks, "owner", NOW).map((i) => i.id)).toEqual([passedBack.id]);
  });

  it("leaves unclaimed, finished, undated and personal work alone", () => {
    const skipped = [
      task({ assignedTo: null }),
      task({ status: "done" }),
      task({ dueAt: null }),
      task({ space: "personal" }),
      task({ parentId: "parent-1" }),
      task({ dueAt: "2026-09-25T14:00:00Z" }), // not due yet
    ];
    expect(
      nudgesFor({ tasks: skipped, role: "partner", now: NOW, nudgedDueAt: never }),
    ).toEqual([]);
  });

  it("says a thing once per deadline, not once a day", () => {
    const t = task();
    const already = () => t.dueAt;
    expect(nudgesFor({ tasks: [t], role: "partner", now: NOW, nudgedDueAt: already })).toEqual([]);
  });

  it("speaks up again when the deadline is moved and missed again", () => {
    const t = task({ dueAt: "2026-09-19T14:00:00Z" });
    const nudgedForTheOldOne = () => "2026-09-18T14:00:00Z";
    const items = nudgesFor({
      tasks: [t],
      role: "partner",
      now: NOW,
      nudgedDueAt: nudgedForTheOldOne,
    });
    expect(items.length).toBe(1);
  });

  it("lets go of deadlines that stopped meaning anything", () => {
    const ancient = task({ dueAt: "2026-06-01T14:00:00Z" });
    expect(
      nudgesFor({ tasks: [ancient], role: "partner", now: NOW, nudgedDueAt: never }),
    ).toEqual([]);
  });

  it("puts the latest first", () => {
    const items = nudgesFor({
      tasks: [
        task({ title: "recent", dueAt: "2026-09-19T14:00:00Z" }),
        task({ title: "ancient", dueAt: "2026-09-05T14:00:00Z" }),
      ],
      role: "partner",
      now: NOW,
      nudgedDueAt: never,
    });
    expect(items.map((i) => i.title)).toEqual(["ancient", "recent"]);
  });
});

describe("waitingOn", () => {
  it("shows the asker their own overdue asks", () => {
    const items = waitingOn([task({ title: "renew the permit" })], "owner", NOW);
    expect(items.map((i) => i.title)).toEqual(["renew the permit"]);
  });

  it("is not the other side of the same coin", () => {
    expect(waitingOn([task()], "partner", NOW)).toEqual([]);
  });

  it("does not care whether a nudge already went out", () => {
    // The asker keeps seeing it until it is actually done.
    expect(waitingOn([task()], "owner", NOW).length).toBe(1);
  });

  it("drops what is too old to have been nudged, so the two halves agree", () => {
    const ancient = task({ dueAt: "2026-06-01T14:00:00Z" });
    expect(waitingOn([ancient], "owner", NOW)).toEqual([]);
    expect(
      nudgesFor({ tasks: [ancient], role: "partner", now: NOW, nudgedDueAt: never }),
    ).toEqual([]);
  });
});

describe("nudgeText", () => {
  const items = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      nudgesFor({
        tasks: [task({ title: `job ${i + 1}`, dueAt: "2026-09-19T14:00:00Z" })],
        role: "partner",
        now: NOW,
        nudgedDueAt: never,
      })[0],
    );

  it("names the one thing, and who asked", () => {
    const { title, body } = nudgeText(items(1), "Sam");
    expect(title).toBe("Still open: job 1");
    expect(body).toContain("Sam asked you");
    expect(body).toContain("yesterday");
  });

  it("stays gentle rather than scolding", () => {
    expect(nudgeText(items(1), "Sam").body).toMatch(/no rush/i);
  });

  it("batches several into one, naming a couple", () => {
    const { title, body } = nudgeText(items(4), "Sam");
    expect(title).toBe("4 things Sam asked about");
    expect(body).toContain("“job 1”, “job 2” and 2 more");
  });

  it("has nothing to say about nothing", () => {
    expect(nudgeText([], "Sam")).toEqual({ title: "", body: "" });
  });
});

describe("latenessLabel", () => {
  it("reads like a person wrote it", () => {
    expect(latenessLabel(0)).toBe("earlier today");
    expect(latenessLabel(1)).toBe("yesterday");
    expect(latenessLabel(5)).toBe("5 days ago");
  });
});

describe("daysLate", () => {
  it("counts whole days only", () => {
    expect(daysLate("2026-09-20T06:00:00Z", NOW)).toBe(0);
    expect(daysLate("2026-09-19T06:00:00Z", NOW)).toBe(1);
    expect(daysLate("2026-09-25T06:00:00Z", NOW)).toBe(0);
  });
});

describe("waitingLines", () => {
  it("writes the asker's side for the digest", () => {
    const items = waitingOn([task({ title: "renew the permit" })], "owner", NOW);
    expect(waitingLines(items, "Annette")).toBe(
      "- renew the permit — asked of Annette, due 2 days ago",
    );
  });

  it("is empty when nothing is outstanding", () => {
    expect(waitingLines([], "Annette")).toBe("");
  });
});

describe("in the user's timezone", () => {
  // vitest runs in UTC here, like the server. The user is in New York.
  const TZ = "America/New_York";
  // An all-day task due Tue 2026-10-27, stored as local midnight (EDT).
  const dueTuesday = () =>
    task({ title: "pay the sitter", dueAt: "2026-10-27T04:00:00.000Z", allDay: true });

  it("gives an all-day task the whole local day, past 8 PM when UTC has moved on", () => {
    expect(pastDue(dueTuesday(), new Date("2026-10-27T22:00:00Z"), TZ)).toBe(false); // 6 PM EDT
    expect(pastDue(dueTuesday(), new Date("2026-10-28T00:30:00Z"), TZ)).toBe(false); // 8:30 PM EDT
    expect(pastDue(dueTuesday(), new Date("2026-10-28T04:30:00Z"), TZ)).toBe(true); // 12:30 AM Wed
  });

  it("doesn't nudge at 6 PM on the day itself, and says 'yesterday' the next evening", () => {
    const t = dueTuesday();
    const sameEvening = new Date("2026-10-27T22:00:00Z"); // Tue 6 PM EDT
    const args = { tasks: [t], role: "partner" as const, tz: TZ, nudgedDueAt: never };
    expect(nudgesFor({ ...args, now: sameEvening })).toEqual([]);

    const nextEvening = new Date("2026-10-28T22:00:00Z"); // Wed 6 PM EDT
    const items = nudgesFor({ ...args, now: nextEvening });
    expect(items.map((i) => i.daysLate)).toEqual([1]);
    expect(nudgeText(items, "Sam").body).toContain("it was due yesterday");
  });

  it("keeps the day whole across the end of daylight time", () => {
    // Sunday 2026-11-01 starts at 04:00Z (EDT) and ends at 05:00Z Monday (EST).
    const sunday = task({ dueAt: "2026-11-01T04:00:00.000Z", allDay: true });
    expect(pastDue(sunday, new Date("2026-11-02T04:30:00Z"), TZ)).toBe(false); // 11:30 PM EST Sun
    expect(pastDue(sunday, new Date("2026-11-02T05:30:00Z"), TZ)).toBe(true); // 12:30 AM EST Mon
  });

  it("shows the asker the same local-day answer in the digest", () => {
    expect(waitingOn([dueTuesday()], "owner", new Date("2026-10-28T00:30:00Z"), TZ)).toEqual([]);
    expect(waitingOn([dueTuesday()], "owner", new Date("2026-10-28T11:00:00Z"), TZ).length).toBe(1);
  });
});

describe("daysLate counts calendar days", () => {
  const TZ = "America/New_York";

  it("calls a deadline from yesterday evening yesterday, though it is under 24 hours old", () => {
    // Due Mon 7:00 PM EDT; checked Tue 6:00 PM EDT, 23 hours later.
    expect(daysLate("2026-10-26T23:00:00.000Z", new Date("2026-10-27T22:00:00Z"), TZ)).toBe(1);
    // Due Mon 9:00 PM EDT; read in Tuesday's 7:00 AM digest.
    expect(daysLate("2026-10-27T01:00:00.000Z", new Date("2026-10-27T11:00:00Z"), TZ)).toBe(1);
  });

  it("says earlier today only for today's deadlines", () => {
    expect(daysLate("2026-10-27T13:00:00.000Z", new Date("2026-10-27T22:00:00Z"), TZ)).toBe(0);
  });

  it("counts days, not hours, across the end of daylight time", () => {
    // Sat 2026-10-31 6:00 PM EDT to Mon 2026-11-02 6:00 PM EST is 49 hours and 2 days.
    expect(daysLate("2026-10-31T22:00:00.000Z", new Date("2026-11-02T23:00:00Z"), TZ)).toBe(2);
  });
});
