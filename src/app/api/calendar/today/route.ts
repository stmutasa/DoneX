import { NextResponse } from "next/server";
import { requireOwner } from "@/lib/auth";
import { getTodayEvents } from "@/lib/google/calendar";
import { googleExpired, isGoogleConnected } from "@/lib/google/oauth";
import { awayOffsetFrom, offsetZone } from "@/lib/trips";
import type { CalendarEvent } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const gate = await requireOwner();
  if (gate) return gate;

  let events: CalendarEvent[] = [];
  try {
    // Away from home, today is the phone's own.
    const offset = awayOffsetFrom(req.url);
    events = await getTodayEvents(offset === null ? undefined : offsetZone(offset));
  } catch (err) {
    console.error("[calendar] today", err);
  }
  // Read after asking Google: this may be the very call it turned down.
  return NextResponse.json({ events, connected: isGoogleConnected(), expired: googleExpired() });
}
