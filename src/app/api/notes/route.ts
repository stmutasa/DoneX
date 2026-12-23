import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/auth";
import { notesRepo } from "@/lib/db/repos";
import { noteFields } from "@/lib/schemas";

export const dynamic = "force-dynamic";

const noteSchema = z.object({
  /** The app names a new note itself. */
  id: z.string().uuid().optional(),
  ...noteFields,
});

export async function GET(req: NextRequest) {
  const gate = await requireOwner();
  if (gate) return gate;

  // ?archived=1 lists the archived notes instead, so they can be restored.
  const archived = req.nextUrl.searchParams.get("archived") === "1";
  return NextResponse.json({ notes: notesRepo.list({ archived }) });
}

export async function POST(req: NextRequest) {
  const gate = await requireOwner();
  if (gate) return gate;

  const parsed = noteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid note" }, { status: 400 });
  }

  // Saved again after a lost answer, it lands on the note the first try made.
  const { id, ...fields } = parsed.data;
  const note = (id && notesRepo.update(id, fields)) || notesRepo.create(fields, id);
  return NextResponse.json({ note });
}
