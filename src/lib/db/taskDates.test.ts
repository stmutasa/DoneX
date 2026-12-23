// Dates that change by hand, by a tick or by moving house.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecurrenceRule } from "@/lib/types";

vi.mock("@/lib/auth", () => ({
  requireSession: async () => null,
  requireOwner: async () => null,
  sessionRole: async () => "owner",
}));

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-dates-"));
process.env.DATA_DIR = DIR;

const { getDb } = await import("@/lib/db");
const { completionsRepo, importAll, inboxRepo, notesRepo, projectsRepo, settingsRepo, tasksRepo } = await import("@/lib/db/repos");
const { addDaysToDateKey, isoFromLocal, localDateKey, localTimeKey } = await import("@/lib/utils");
const NY = "America/New_York";

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  getDb().exec("DELETE FROM tasks; DELETE FROM completions; DELETE FROM projects");
  settingsRepo.updateApp({ tz: NY });
});
afterEach(() => vi.useRealTimers());

const at = (day: string, time = "00:00", tz = NY) => isoFromLocal(day, time, tz);
const day = (id: string, tz = NY) => localDateKey(tasksRepo.get(id)!.dueAt!, tz);
/** Ticks it at noon on `on` and says when it is due next. */
const tick = (id: string, on: string) => {
  vi.setSystemTime(new Date(at(on, "12:00")));
  tasksRepo.setDone(id, true);
  return day(id);
};
const repeat = (rule: RecurrenceRule, first: string) =>
  tasksRepo.create({ title: "bill", dueAt: at(first), allDay: true, recurrence: rule }).id;

describe("moving one occurrence of a repeat", () => {
  const cases: [string, RecurrenceRule, string, string[], string, string][] = [
    // what, rule, due, moved to, ticked on, next
    ["a monthly one into the next month", { freq: "monthly", byMonthDay: 28 }, "2027-01-28", ["2027-02-04"], "2027-02-04", "2027-02-28"],
    ["a quarterly one into the next month", { freq: "monthly", interval: 3, byMonthDay: 28 }, "2027-01-28", ["2027-02-04"], "2027-02-04", "2027-04-28"],
    ["one on the 1st into the month before", { freq: "monthly", byMonthDay: 1 }, "2027-02-01", ["2027-01-30"], "2027-01-30", "2027-03-01"],
    ["a fortnightly one into the next week", { freq: "weekly", interval: 2, byWeekday: [6] }, "2026-01-10", ["2026-01-11"], "2026-01-11", "2026-01-24"],
    ["a weekly one forward", { freq: "weekly", byWeekday: [5] }, "2026-01-09", ["2026-01-07"], "2026-01-07", "2026-01-16"],
    ["twice before it is done", { freq: "monthly", byMonthDay: 28 }, "2027-01-28", ["2027-02-04", "2027-02-09"], "2027-02-09", "2027-02-28"],
    ["past the one after it", { freq: "monthly", byMonthDay: 28 }, "2027-01-28", ["2027-03-10"], "2027-03-10", "2027-03-28"],
    // A day the rule lands on restarts the count, as picking a new start does.
    ["onto another of its days", { freq: "weekly", interval: 2, byWeekday: [6] }, "2026-01-10", ["2026-01-17"], "2026-01-17", "2026-01-31"],
    ["away and back", { freq: "monthly", byMonthDay: 28 }, "2027-01-28", ["2027-02-04", "2027-01-28"], "2027-01-28", "2027-02-28"],
  ];
  it.each(cases)("%s", (_what, rule, due, moves, on, next) => {
    vi.setSystemTime(new Date(at(due < moves[0] ? due : moves[0], "08:00")));
    const id = repeat(rule, due);
    for (const to of moves) tasksRepo.update(id, { dueAt: at(to), allDay: true });
    expect(tick(id, on)).toBe(next);
    expect(tasksRepo.get(id)!.recurrence).not.toHaveProperty("movedFrom");
  });

  it("keeps the new time of day, and forgets the move when the rule is changed too", () => {
    vi.setSystemTime(new Date(at("2027-01-28", "08:00")));
    const id = repeat({ freq: "monthly", byMonthDay: 28 }, "2027-01-28");
    tasksRepo.update(id, { dueAt: at("2027-02-04", "18:30"), allDay: false });
    tick(id, "2027-02-04");
    expect([day(id), localTimeKey(tasksRepo.get(id)!.dueAt!, NY)]).toEqual(["2027-02-28", "18:30"]);

    tasksRepo.update(id, { dueAt: at("2027-03-05"), recurrence: { freq: "monthly", byMonthDay: 5 } });
    expect(tasksRepo.get(id)!.recurrence).toEqual({ freq: "monthly", byMonthDay: 5 });
  });
});

describe("a monthly repeat typed into quick add", () => {
  const add = async (body: Record<string, unknown>) => {
    vi.setSystemTime(new Date("2026-12-22T17:00:00Z"));
    const { POST } = await import("@/app/api/tasks/route");
    const res = await POST(new NextRequest("http://local/api/tasks", { method: "POST", body: JSON.stringify(body) }));
    return ((await res.json()) as { task: { id: string } }).task.id;
  };

  it("keeps the day it was given when that date is put off", async () => {
    const id = await add({ quick: "pay rent every month jan 28" });
    tasksRepo.update(id, { dueAt: at("2027-02-04"), allDay: true });
    expect(tick(id, "2027-02-04")).toBe("2027-02-28");
  });

  it("follows the first date chosen for it when it named none", async () => {
    const id = await add({ quick: "pay rent every month" });
    expect(day(id)).toBe("2026-12-22");
    tasksRepo.update(id, { dueAt: at("2027-01-01"), allDay: true });
    expect(tick(id, "2027-01-01")).toBe("2027-02-01");
  });

  it("takes the day picked under Details", async () => {
    const id = await add({ title: "pay rent", dueAt: at("2026-12-28"), allDay: true, recurrence: { freq: "monthly", interval: 1 } });
    expect(tasksRepo.get(id)!.recurrence).toMatchObject({ byMonthDay: 28 });
  });
});

describe("a repeat with subtasks", () => {
  it("starts its next round with every step open, keeping what the Logbook says", () => {
    vi.setSystemTime(new Date(at("2026-06-05", "08:00")));
    const id = repeat({ freq: "weekly", byWeekday: [5] }, "2026-06-05");
    const steps = ["Bathroom", "Kitchen"].map((title) => tasksRepo.create({ title, parentId: id }).id);
    tasksRepo.setDone(steps[0], true);
    // A tick made against an old date changes nothing, the steps included.
    tasksRepo.setDone(id, true, { expectedDueAt: at("2026-05-29") });
    expect(tasksRepo.get(steps[0])!.status).toBe("done");

    const { task } = tasksRepo.setDone(id, true);
    expect(task!.subtasks!.map((s) => [s.title, s.status, s.completedAt])).toEqual([["Bathroom", "open", null], ["Kitchen", "open", null]]);
    expect(completionsRepo.logbook("2026-06-05", "2026-06-05")[0].entries.map((e) => e.title).sort()).toEqual(["Bathroom", "bill"]);
  });

  it("leaves the steps of a one-off as they were", () => {
    const id = tasksRepo.create({ title: "pack" }).id;
    const step = tasksRepo.create({ title: "socks", parentId: id }).id;
    tasksRepo.setDone(step, true);
    tasksRepo.setDone(id, true);
    expect(tasksRepo.get(step)!.status).toBe("done");
  });
});

describe("changing the time zone", () => {
  const LA = "America/Los_Angeles";
  const setZone = async (tz: string) => {
    const { PATCH } = await import("@/app/api/settings/route");
    const res = await PATCH(new NextRequest("http://local/api/settings", { method: "PATCH", body: JSON.stringify({ tz }) }));
    expect(res.status).toBe(200);
  };

  it("keeps all-day tasks on their day and timed ones at their moment, there and back", async () => {
    const allDay = tasksRepo.create({ title: "trash", dueAt: at("2026-12-24"), allDay: true, space: "joint" });
    const timed = tasksRepo.create({ title: "call", dueAt: at("2026-12-24", "15:00") });
    const junk = tasksRepo.create({ title: "imported", dueAt: "someday", allDay: true });
    tasksRepo.markNudged(allDay.id, allDay.dueAt!);
    const mail = inboxRepo.create({ source: "sms", content: "rent" })!;
    inboxRepo.setSuggestion(mail.id, { action: "task", reason: "", task: { title: "rent", dueAt: at("2026-12-30"), allDay: true } });

    await setZone(LA);
    expect(day(allDay.id, LA)).toBe("2026-12-24");
    expect(tasksRepo.nudgeState().get(allDay.id)).toBe(tasksRepo.get(allDay.id)!.dueAt);
    expect(localDateKey(inboxRepo.get(mail.id)!.suggestion!.task!.dueAt!, LA)).toBe("2026-12-30");
    for (const t of [timed, junk]) expect(tasksRepo.get(t.id)!.dueAt).toBe(t.dueAt);

    await setZone("Asia/Tokyo");
    await setZone(NY);
    expect(tasksRepo.get(allDay.id)!.dueAt).toBe(allDay.dueAt);
  });
});

describe("shared tasks and projects", () => {
  it("never files a shared task in a personal project, however it is asked to", () => {
    const { id: projectId } = projectsRepo.create({ name: "Garden" });
    const made = tasksRepo.create({ title: "ours", space: "joint", projectId });
    expect(made.projectId).toBeNull();
    expect(tasksRepo.update(made.id, { projectId })!.projectId).toBeNull();
    expect(tasksRepo.update(tasksRepo.create({ title: "mine" }).id, { projectId })!.projectId).toBe(projectId);
    expect(projectsRepo.list().find((p) => p.id === projectId)!.openCount).toBe(1);
    // An older file can still hold one.
    importAll({ version: 1, tasks: [{ id: "old", title: "ours too", space: "joint", project_id: projectId, created_at: "x", updated_at: "x" }] });
    expect(tasksRepo.get("old")!.projectId).toBeNull();
  });
});

describe("the Logbook and the notes list", () => {
  it("leave nothing out, except the steps of project work", () => {
    const { id: projectId } = projectsRepo.create({ name: "Deck" });
    const build = tasksRepo.create({ title: "Build it", projectId });
    const step = tasksRepo.create({ title: "Buy timber", parentId: build.id });
    const plain = tasksRepo.create({ title: "Milk run" });
    const plainStep = tasksRepo.create({ title: "Milk", parentId: plain.id });
    for (const t of [step, build, plainStep]) tasksRepo.setDone(t.id, true);
    const today = localDateKey(new Date(), NY);
    for (let i = 0; i < 600; i++) completionsRepo.log("gone", `old ${i}`, new Date().toISOString(), addDaysToDateKey(today, -(i % 60)));

    const days = completionsRepo.logbook(addDaysToDateKey(today, -60), today);
    expect(days.flatMap((d) => d.entries)).toHaveLength(601);
    expect(days[0].entries.map((e) => e.title)).toContain("Milk");
    expect(days[0].entries.map((e) => e.title)).not.toContain("Buy timber");

    // "Show older" is offered only when there is something older to show.
    completionsRepo.log(build.id, "Build it", new Date().toISOString(), addDaysToDateKey(today, -90));
    expect(completionsRepo.loggedBefore(addDaysToDateKey(today, -59))).toBe(false);
    completionsRepo.log("gone", "in spring", new Date().toISOString(), addDaysToDateKey(today, -200));
    expect(completionsRepo.loggedBefore(addDaysToDateKey(today, -59))).toBe(true);

    for (let i = 0; i < 201; i++) notesRepo.create({ title: `note ${i}` });
    expect(notesRepo.list()).toHaveLength(201);
  });
});
