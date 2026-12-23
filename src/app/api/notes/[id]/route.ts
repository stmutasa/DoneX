import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/auth";
import { notesRepo } from "@/lib/db/repos";
import { noteFields } from "@/lib/schemas";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  ...noteFields,
  /** Tick one checklist item and leave the rest of the list as it is. */
  tick: z.object({ id: z.string(), done: z.boolean() }).optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireOwner();
  if (gate) return gate;
  const { id } = await params;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid patch" }, { status: 400 });
  }

  const { tick, ...patch } = parsed.data;
  const note = tick ? notesRepo.tick(id, tick.id, tick.done) : notesRepo.update(id, patch);
  if (!note) {
    return NextResponse.json(
      { error: tick ? "That item is no longer on the list" : "That note no longer exists" },
      { status: 404 }
    );
  }
  return NextResponse.json({ note });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireOwner();
  if (gate) return gate;
  const { id } = await params;

  notesRepo.remove(id);
  return NextResponse.json({ ok: true });
}
