// The task routes: a change that is sent twice, and times typed on another clock.
import fs from "fs";
import os from "os";
import path from "path";
import type { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OP_HEADER } from "@/lib/utils";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-task-routes-"));
process.env.DATA_DIR = DIR;
vi.mock("@/lib/auth", () => ({ requireSession: async () => null, sessionRole: async () => "owner" }));
vi.mock("@/lib/assignNotify", () => ({ alertAssignee: async () => undefined }));

const { tasksRepo, settingsRepo } = await import("@/lib/db/repos");
const { POST: add } = await import("@/app/api/tasks/route");
const { PATCH: edit } = await import("@/app/api/tasks/[id]/route");
const { POST: tick } = await import("@/app/api/tasks/[id]/complete/route");

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));

type Route = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
/** Sends a change under a name of its own, and gives back the task it answers with. */
async function send(route: Route, op: string, id: string, body: object) {
  const req = new Request("http://donex.test/api/tasks", {
    method: "POST",
    headers: { [OP_HEADER]: op },
    body: JSON.stringify(body),
  });
  const res = await route(req as NextRequest, { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  return (await res.json()).task;
}
const january = (day: number) => `2027-01-${String(day).padStart(2, "0")}T15:00:00.000Z`;

describe("a change sent again because its answer got lost", () => {
  it("leaves a newer edit alone", async () => {
    const { id } = tasksRepo.create({ title: "Dentist", dueAt: january(4) });
    await send(edit, "edit-1", id, { dueAt: january(6) });
    await send(edit, "edit-2", id, { dueAt: january(9) });
    expect((await send(edit, "edit-1", id, { dueAt: january(6) })).dueAt).toBe(january(9));
    expect(tasksRepo.get(id)?.dueAt).toBe(january(9));
  });

  it("doesn't tick again what was taken back since", async () => {
    const { id } = tasksRepo.create({ title: "Bins" });
    await send(tick, "tick-1", id, { done: true });
    await send(tick, "untick-1", id, { done: false });
    expect((await send(tick, "tick-1", id, { done: true })).status).toBe("open");
  });

  it("moves a repeat on by one day, not two", async () => {
    const { id } = tasksRepo.create({ title: "Plants", dueAt: january(4), recurrence: { freq: "daily", interval: 1 } });
    const at = "2026-12-22T10:00:00.000Z";
    const first = await send(tick, "tick-2", id, { done: true, at });
    expect((await send(tick, "tick-2", id, { done: true, at })).dueAt).toBe(first.dueAt);
  });

  it("doesn't bring back a task that was deleted since", async () => {
    const id = crypto.randomUUID();
    await send(add, "add-1", "", { id, quick: "Milk" });
    tasksRepo.remove(id);
    expect(await send(add, "add-1", "", { id, quick: "Milk" })).toBeNull();
    expect(tasksRepo.get(id)).toBeNull();
  });

  it("is made after all when the first try failed", async () => {
    const { id } = tasksRepo.create({ title: "Boiler" });
    vi.spyOn(tasksRepo, "update").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    await expect(send(edit, "edit-3", id, { title: "Boiler man" })).rejects.toThrow("disk full");
    expect((await send(edit, "edit-3", id, { title: "Boiler man" })).title).toBe("Boiler man");
  });
});

describe("a time typed in a quick add", () => {
  beforeEach(() => {
    settingsRepo.updateApp({ tz: "America/New_York" });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T18:00:00Z") });
  });
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["on the clock of the phone it was typed on", "America/Los_Angeles", "2026-12-23T01:00:00.000Z"],
    ["at home when the phone doesn't say", undefined, "2026-12-22T22:00:00.000Z"],
    ["at home when the phone names a zone nobody knows", "Mars/Olympus", "2026-12-22T22:00:00.000Z"],
  ])("is %s", async (_where, tz, dueAt) => {
    const task = await send(add, crypto.randomUUID(), "", { quick: "call mom 5pm", tz });
    expect(task).toMatchObject({ title: "call mom", dueAt });
  });
});
