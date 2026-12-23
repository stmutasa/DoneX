// A suggestion can wait in the inbox for days. Its project may be gone by then,
// and a deadline the AI worked out for it may have passed.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { InboxItem, TaskDraft } from "@/lib/types";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-inbox-"));
process.env.DATA_DIR = DIR;

vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), requireOwner: async () => null }));

const { inboxRepo, projectsRepo, settingsRepo, tasksRepo } = await import("@/lib/db/repos");
const { isoFromLocal } = await import("@/lib/utils");
const { GET } = await import("@/app/api/inbox/route");
const { POST } = await import("@/app/api/inbox/[id]/resolve/route");

const NY = "America/New_York";
const YESTERDAY = isoFromLocal("2026-10-26", "00:00", NY);
const TODAY = isoFromLocal("2026-10-27", "00:00", NY);

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-27T15:00:00Z"));
  settingsRepo.updateApp({ tz: NY });
});

afterAll(() => {
  vi.useRealTimers();
  fs.rmSync(DIR, { recursive: true, force: true });
});

/** An item with a task suggested for it; any deadline is the AI's guess. */
function suggested(task: TaskDraft): string {
  const { id } = inboxRepo.create({ source: "gmail", content: "A mail" })!;
  inboxRepo.setSuggestion(id, { action: "task", reason: "", dueSuggested: true, task });
  return id;
}

/** The task it becomes when it is accepted, as suggested or as edited. */
async function accept(id: string, task?: TaskDraft) {
  const body = JSON.stringify({ action: "task", task });
  const res = await POST(new NextRequest("http://localhost/api/inbox", { method: "POST", body }), {
    params: Promise.resolve({ id }),
  });
  return tasksRepo.get(((await res.json()) as { taskId: string }).taskId);
}

describe("a suggestion that has waited", () => {
  it("becomes a task of no project when its own was deleted meanwhile", async () => {
    const project = projectsRepo.create({ name: "Garden" });
    const task = { title: "Plant bulbs", projectId: project.id };
    const [asSuggested, edited] = [suggested(task), suggested(task)];
    projectsRepo.remove(project.id);
    expect(await accept(asSuggested)).toMatchObject({ title: "Plant bulbs", projectId: null });
    expect(await accept(edited, { ...task, title: "Plant tulips" })).toMatchObject({ title: "Plant tulips", projectId: null });
  });

  it("becomes a task for today when its guessed deadline has passed", async () => {
    const id = suggested({ title: "Renew the permit", dueAt: YESTERDAY, allDay: true });
    expect(await accept(id)).toMatchObject({ dueAt: TODAY, allDay: true });
  });

  it("is listed with that deadline as today, while the history keeps what it was", async () => {
    const task = { title: "Renew the permit", dueAt: YESTERDAY, allDay: true };
    const [waiting, settled] = [suggested(task), suggested(task)];
    inboxRepo.resolve(settled, "dismissed");
    const { items } = (await (await GET()).json()) as { items: InboxItem[] };
    const due = (id: string) => items.find((item) => item.id === id)?.suggestion?.task?.dueAt;
    expect([due(waiting), due(settled)]).toEqual([TODAY, YESTERDAY]);
  });
});
