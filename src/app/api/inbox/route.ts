import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOwner } from "@/lib/auth";
import { inboxRepo, settingsRepo } from "@/lib/db/repos";
import { liveSuggestion } from "@/lib/inboxNotes";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  content: z.string().min(1),
  source: z.literal("quick").optional(),
});

/** Everything waiting, then the latest of what has been dealt with. */
export async function GET() {
  const gate = await requireOwner();
  if (gate) return gate;

  const { tz } = settingsRepo.getApp();
  const items = inboxRepo.list({ history: true }).map((item) =>
    item.status === "new" ? { ...item, suggestion: liveSuggestion(item, tz) } : item,
  );
  return NextResponse.json({ items });
}

export async function POST(req: NextRequest) {
  const gate = await requireOwner();
  if (gate) return gate;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const item = inboxRepo.create({ source: "quick", content: parsed.data.content });
  return NextResponse.json({ item });
}
