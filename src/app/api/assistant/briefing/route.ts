import { NextResponse } from "next/server";
import { requireOwner } from "@/lib/auth";
import { aiConfigured, briefingFailure, generateBriefing } from "@/lib/ai";
import { briefingsRepo, settingsRepo } from "@/lib/db/repos";
import { awayOffsetFrom, offsetZone } from "@/lib/trips";
import { localDateKey } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const gate = await requireOwner();
  if (gate) return gate;
  if (!aiConfigured()) return NextResponse.json({ error: "AI not configured" }, { status: 409 });

  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  // Away from home the card is about the phone's day, on its clock, like the
  // push that went out this morning.
  const awayOffsetMinutes = awayOffsetFrom(req.url);
  const tz = awayOffsetMinutes === null ? settingsRepo.getApp().tz : offsetZone(awayOffsetMinutes);
  const dateLocal = localDateKey(new Date(), tz);

  const failed = briefingFailure();
  if (failed && !refresh && !briefingsRepo.get(dateLocal)) {
    return NextResponse.json({ error: failed }, { status: 502 });
  }

  try {
    return NextResponse.json({ briefing: await generateBriefing(dateLocal, { force: refresh, awayOffsetMinutes }) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not generate the briefing";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
