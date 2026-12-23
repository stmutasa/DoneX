import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/auth";
import { feedbackRepo, inboxRepo, notesRepo, projectsRepo, settingsRepo, tasksRepo } from "@/lib/db/repos";
import { liveSuggestion, plainTask } from "@/lib/inboxNotes";
import { taskFields } from "@/lib/schemas";
import type { TaskDraft } from "@/lib/types";
import { newId } from "@/lib/utils";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  action: z.enum(["task", "note", "dismiss"]),
  task: z.object({ title: z.string(), ...taskFields }).optional(),
  note: z.object({ title: z.string().optional(), content: z.string().optional() }).optional(),
  /** dismiss only: the user's "dismiss because…" — becomes a triage lesson */
  reason: z.string().max(240).optional(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireOwner();
  if (gate) return gate;
  const { id } = await params;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const body = parsed.data;

  // Read after the body so nothing awaits between this check and the write.
  const item = inboxRepo.get(id);
  if (!item) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // Already made into a task or note (a second tap, or triage got there
  // first): doing it again would make a duplicate. A dismissed item made
  // nothing, so the user's choice still goes ahead over triage's, and
  // dismissing it again just records the reason as a lesson.
  if (item.status === "resolved") {
    return NextResponse.json({ error: "That item was already handled" }, { status: 409 });
  }

  if (body.action === "task") {
    const { tz } = settingsRepo.getApp();
    const draft: TaskDraft = body.task ?? liveSuggestion(item, tz)?.task ?? plainTask(item, tz);
    if (!draft.title.trim()) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }
    // The project it was meant for may have been deleted while it waited.
    if (draft.projectId && !projectsRepo.get(draft.projectId)) draft.projectId = null;
    const task = tasksRepo.create(draft);
    inboxRepo.resolve(id, "resolved", task.id);
    return NextResponse.json({ ok: true, taskId: task.id });
  }

  if (body.action === "note") {
    const title = body.note?.title ?? item.suggestion?.note?.title ?? "Inbox";
    const content = body.note?.content ?? item.suggestion?.note?.content ?? item.content;
    const existing = notesRepo.findByTitle(title);
    if (existing) {
      if (existing.kind === "checklist") {
        notesRepo.update(existing.id, {
          items: [...existing.items, { id: newId(), text: content, done: false }],
        });
      } else {
        notesRepo.update(existing.id, {
          content: existing.content ? `${existing.content}\n\n${content}` : content,
        });
      }
    } else {
      notesRepo.create({ title, kind: "note", content });
    }
    inboxRepo.resolve(id, "resolved");
    return NextResponse.json({ ok: true });
  }

  const reason = body.reason?.trim();
  if (reason) {
    feedbackRepo.add({
      kind: "dismiss_because",
      reason,
      content: item.content,
      fromLabel: item.fromLabel,
      source: item.source,
    });
  }
  inboxRepo.resolve(id, "dismissed");
  return NextResponse.json({ ok: true, learned: !!reason });
}
