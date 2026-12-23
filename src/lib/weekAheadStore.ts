/**
 * Server side of the Sunday week-ahead: building one, and keeping the last
 * one so it can be read again after the notification is swiped away.
 *
 * Both the scheduler and the route go through here, so what lands on the
 * phone Sunday evening and what the "send me one now" button produces are
 * built by exactly the same code.
 */
import "server-only";
import { generateWeekAhead, viewpointNames } from "@/lib/ai";
import { settingsRepo } from "@/lib/db/repos";
import { ownerEvents, partnerEvents } from "@/lib/jointFeeds";
import { isoFromLocal } from "@/lib/utils";
import {
  kvLastWeekAhead,
  parseLastWeekAhead,
  unreadLine,
  weekWindow,
  type LastWeekAhead,
  type WeekCalendar,
  type WeekEvent,
} from "@/lib/weekAhead";
import type { AppSettings, CalendarEvent, SessionRole } from "@/lib/types";

export type { LastWeekAhead } from "@/lib/weekAhead";

export function readLastWeekAhead(role: SessionRole): LastWeekAhead | null {
  return parseLastWeekAhead(settingsRepo.getKV(kvLastWeekAhead(role)));
}

export function writeLastWeekAhead(role: SessionRole, entry: LastWeekAhead): void {
  settingsRepo.setKV(kvLastWeekAhead(role), JSON.stringify(entry));
}

/**
 * Both calendars for the coming Monday-to-Sunday. The shared calendar is a
 * surface they both already see, so neither side is hidden from the other —
 * unlike the task lists, which stay per-person.
 */
export async function weekEvents(settings: AppSettings, todayKey: string): Promise<WeekCalendar> {
  const tz = settings.tz;
  const { fromKey, toKey } = weekWindow(todayKey);
  const window = {
    fromIso: isoFromLocal(fromKey, "00:00", tz),
    toIso: isoFromLocal(toKey, "00:00", tz),
  };

  const [mine, theirs] = await Promise.all([
    ownerEvents(settings.joint, window),
    partnerEvents(settings.joint, window),
  ]);
  // One dinner on both calendars is one dinner; anything else needs a name on
  // it, because this is written to one of you about both of you.
  const idOf = (e: CalendarEvent) => JSON.stringify([e.title, e.start, e.end]);
  const events = new Map<string, WeekEvent>(mine.events.map((e) => [idOf(e), { ...e, who: "owner" }]));
  for (const e of theirs.events) {
    // A second copy on the same calendar doesn't take the first person's name off it.
    const known = events.get(idOf(e))?.who ?? "partner";
    events.set(idOf(e), { ...e, who: known === "partner" ? "partner" : "both" });
  }

  const unread: SessionRole[] = [];
  for (const [role, { warning }] of [["owner", mine], ["partner", theirs]] as const) {
    if (!warning) continue;
    unread.push(role);
    console.error("[weekAhead] calendar", warning);
  }
  return { events: [...events.values()], unread, weekOf: fromKey };
}

/** The finished text for one person, or "" when their week is empty.
 *  `missing` says which calendar couldn't be read, if any. */
export async function buildWeekAhead(
  role: SessionRole,
  todayKey: string,
): Promise<{ text: string; missing: string }> {
  const settings = settingsRepo.getApp();
  const week = await weekEvents(settings, todayKey);
  const missing = unreadLine(week.unread, role, viewpointNames(settings.joint, role).partnerName);
  const text = await generateWeekAhead(role, week);
  if (text) writeLastWeekAhead(role, { text, weekOf: week.weekOf, at: new Date().toISOString() });
  return { text, missing };
}
