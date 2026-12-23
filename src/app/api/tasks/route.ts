import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession, sessionRole } from "@/lib/auth";
import { projectsRepo, settingsRepo, tasksRepo } from "@/lib/db/repos";
import { knownZone } from "@/lib/format";
import { once } from "@/lib/once";
import { parseQuickAdd } from "@/lib/quickparse";
import { anchorRule } from "@/lib/recurrence";
import { alertAssignee } from "@/lib/assignNotify";
import { assignedTo, taskFields } from "@/lib/schemas";
import type { TaskDraft, TaskListFilter } from "@/lib/types";

export const dynamic = "force-dynamic";

const VIEWS = ["today", "upcoming", "anytime", "all"] as const;
type ViewParam = (typeof VIEWS)[number];
function isView(v: string): v is ViewParam {
  return (VIEWS as readonly string[]).includes(v);
}

const draftSchema = z.object({
  title: z.string(),
  ...taskFields,
  space: z.enum(["personal", "joint"]).optional(),
  assignedTo,
});

export async function GET(req: NextRequest) {
  const gate = await requireSession();
  if (gate) return gate;
  const role = (await sessionRole()) ?? "owner";

  const { searchParams } = new URL(req.url);
  const filter: TaskListFilter = {};
  const view = searchParams.get("view");
  if (view && isView(view)) filter.view = view;
  const projectId = searchParams.get("projectId");
  if (projectId) filter.projectId = projectId;
  const tag = searchParams.get("tag");
  if (tag) filter.tag = tag;
  const q = searchParams.get("q");
  if (q) filter.q = q;
  if (searchParams.get("includeDone") === "1") filter.includeDone = true;
  if (searchParams.get("excludeProjects") === "1") filter.excludeProjects = true;
  if (searchParams.get("space") === "joint") filter.space = "joint";
  // A partner session sees exactly one list, whatever it asked for.
  if (role === "partner") filter.space = "joint";

  return NextResponse.json({ tasks: tasksRepo.list(filter) });
}

export async function POST(req: NextRequest) {
  const gate = await requireSession();
  if (gate) return gate;
  const role = (await sessionRole()) ?? "owner";

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid task" }, { status: 400 });
  }

  // The app names a new task itself, so that sending one again after a lost
  // answer gives back the task the first try made.
  const id = z.string().uuid().safeParse((body as Record<string, unknown>).id).data;
  const made = id ? tasksRepo.get(id) : null;
  if (made) {
    return role === "partner" && made.space !== "joint"
      ? NextResponse.json({ error: "Not found" }, { status: 404 })
      : NextResponse.json({ task: made });
  }

  let draft: TaskDraft;
  let projectName: string | undefined;
  const { tz } = settingsRepo.getApp();
  // Whether the date was chosen, rather than filled in for a repeat without one.
  let dated = true;
  const quick = (body as Record<string, unknown>).quick;
  if (typeof quick === "string") {
    // Offline quick-adds carry the moment they were typed, so relative dates
    // parse against that instead of the (possibly next-day) sync time.
    const capturedAtRaw = (body as Record<string, unknown>).capturedAt;
    const capturedAt =
      typeof capturedAtRaw === "string" ? new Date(capturedAtRaw) : undefined;
    // Only the owner's personal list files into projects. Anywhere else a
    // "#word" is just part of what was typed, and never creates a project.
    const filesProjects = role === "owner" && (body as Record<string, unknown>).space !== "joint";
    // The clock on the phone it was typed on; an offline add keeps it.
    const typedOn = (body as Record<string, unknown>).tz;
    const phone = (typeof typedOn === "string" && knownZone(typedOn)) || tz;
    const { draft: quickDraft, matchedText } = parseQuickAdd(quick, tz, capturedAt, filesProjects, phone);
    draft = quickDraft;
    dated = !!matchedText.due;
    if ((body as Record<string, unknown>).space === "joint") draft.space = "joint";
    const tagged = (body as Record<string, unknown>).assignedTo;
    if (tagged === "owner" || tagged === "partner") draft.assignedTo = tagged;
    if (filesProjects) {
      // Added on a project's page, it belongs there, whatever "#word" it has.
      const page = (body as Record<string, unknown>).projectId;
      if (typeof page === "string" && projectsRepo.get(page)) draft.projectId = page;
      else projectName = matchedText.project;
    }
  } else {
    const parsed = draftSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid task" }, { status: 400 });
    }
    draft = parsed.data;
    // Filed under a project deleted since, the task would be on no list at all.
    if (draft.projectId && !projectsRepo.get(draft.projectId)) draft.projectId = null;
  }

  if (!draft.title.trim()) {
    return NextResponse.json({ error: "Title is required" }, { status: 400 });
  }
  if (projectName) {
    draft.projectId = (projectsRepo.findByName(projectName) ?? projectsRepo.create({ name: projectName })).id;
  }

  // A subtask needs a real parent, and takes that parent's list. An empty id
  // means no parent; stored as-is it would hide the task from every list.
  if (draft.parentId === "") draft.parentId = null;
  if (draft.parentId) {
    const parent = tasksRepo.get(draft.parentId);
    if (!parent) {
      return NextResponse.json({ error: "The parent task no longer exists" }, { status: 400 });
    }
    // A partner sees only the joint list, so any other parent is not there.
    if (role === "partner" && parent.space !== "joint") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    // Lists show one level of subtasks, so anything deeper would vanish.
    if (parent.parentId) {
      return NextResponse.json({ error: "Subtasks can't have subtasks" }, { status: 400 });
    }
    draft.space = parent.space;
  }
  // Partner sessions write only to the joint list, and never into projects.
  if (role === "partner") {
    draft.space = "joint";
    draft.projectId = null;
  }
  // Only the shared list has someone else to hand a task to.
  if (draft.space !== "joint") draft.assignedTo = null;

  // A monthly repeat keeps the day it starts on, so putting one date off can't
  // move every later one. Without a chosen date it follows whichever it is given.
  if (draft.recurrence && draft.dueAt && dated) {
    draft.recurrence = anchorRule(draft.recurrence, new Date(draft.dueAt), tz);
  }

  // null: an earlier try made it, and it has been deleted since.
  const task = once(req, () => tasksRepo.create(draft, role, id));
  if (task) void alertAssignee(task, role, null);
  return NextResponse.json({ task });
}

