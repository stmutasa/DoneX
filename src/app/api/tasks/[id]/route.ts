import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession, sessionRole } from "@/lib/auth";
import { projectsRepo, tasksRepo } from "@/lib/db/repos";
import { once } from "@/lib/once";
import { alertAssignee } from "@/lib/assignNotify";
import { assignedTo, taskFields } from "@/lib/schemas";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  title: z.string().optional(),
  ...taskFields,
  sort: z.number().optional(),
  assignedTo,
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireSession();
  if (gate) return gate;
  const { id } = await params;
  const role = (await sessionRole()) ?? "owner";
  const before = tasksRepo.get(id);
  if (role === "partner" && before?.space !== "joint") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid patch" }, { status: 400 });
  }
  if (parsed.data.title !== undefined && !parsed.data.title.trim()) {
    return NextResponse.json({ error: "Title is required" }, { status: 400 });
  }
  const patch = parsed.data;
  // Partner sessions never write into projects, as on create.
  if (role === "partner") delete patch.projectId;
  // Nor does anyone move a task into a project deleted since: it would be on no list.
  if (patch.projectId && !projectsRepo.get(patch.projectId)) delete patch.projectId;
  // An empty id means no parent; stored as-is it would hide the task everywhere.
  if (patch.parentId === "") patch.parentId = null;
  if (patch.parentId) {
    if (patch.parentId === id) {
      return NextResponse.json({ error: "A task can't be its own subtask" }, { status: 400 });
    }
    const parent = tasksRepo.get(patch.parentId);
    if (!parent) {
      return NextResponse.json({ error: "The parent task no longer exists" }, { status: 400 });
    }
    // Nor under anything off the joint list, which a partner can't see.
    if (role === "partner" && parent.space !== "joint") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    // Lists show one level of subtasks, so nesting under a subtask, or moving
    // a task that has its own, would make tasks vanish (or loop).
    if (parent.parentId || (before?.subtasks?.length ?? 0) > 0) {
      return NextResponse.json({ error: "Subtasks can't have subtasks" }, { status: 400 });
    }
  }

  const task = once(req, () => tasksRepo.update(id, patch, role)) ?? before;
  if (!task) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if ("assignedTo" in parsed.data) {
    void alertAssignee(task, role, before?.assignedTo ?? null);
  }
  return NextResponse.json({ task });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireSession();
  if (gate) return gate;
  const { id } = await params;
  const role = await sessionRole();
  // Gone already is fine: a delete whose answer got lost is sent a second time.
  const task = tasksRepo.get(id);
  if (role === "partner" && task && task.space !== "joint") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  tasksRepo.remove(id);
  return NextResponse.json({ ok: true });
}
