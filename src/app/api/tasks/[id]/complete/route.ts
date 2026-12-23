import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession, sessionRole } from "@/lib/auth";
import { tasksRepo } from "@/lib/db/repos";
import { once } from "@/lib/once";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  done: z.boolean(),
  /** The due the client was looking at, so a stale tick can't skip a repeat ahead twice. */
  expectedDueAt: z.string().nullable().optional(),
  /** When it was ticked, for a tick made offline and sent later. */
  at: z.string().datetime().optional(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireSession();
  if (gate) return gate;
  const { id } = await params;
  const role = (await sessionRole()) ?? "owner";
  if (role === "partner" && tasksRepo.get(id)?.space !== "joint") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const { done, expectedDueAt, at } = parsed.data;
  const { task, recurred, changed } = once(req, () =>
    tasksRepo.setDone(id, done, { by: role, expectedDueAt, at }),
  ) ?? { task: tasksRepo.get(id), recurred: false, changed: false };
  if (!task) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ task, recurred, changed });
}
