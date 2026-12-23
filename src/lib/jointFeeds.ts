/**
 * Resolving each person's calendar for the joint view.
 *
 * Three ways in, in priority order per person:
 *   1. a pasted ICS feed (iCloud public link, or a Google *secret* address)
 *   2. a Google calendar shared with the owner's connected account — read
 *      through that connection, so nothing is published anywhere
 *   3. (owner only) the owner's own Google calendar
 *
 * Both the joint calendar route and the Settings "Test" button go through
 * here. The test asks the calendar host itself; the calendar may show the last
 * good copy while a host isn't answering.
 */
import "server-only";
import { explainFeedFailure } from "@/lib/calendarLinks";
import { settingsRepo } from "@/lib/db/repos";
import { GoogleCalendarError, listEventsRange } from "@/lib/google/calendar";
import { IcsFetchError, icsEventsBetween } from "@/lib/ics";
import { googleExpired, isGoogleConnected } from "@/lib/google/oauth";
import { detectTrips, type Trip } from "@/lib/trips";
import type { AppSettings, CalendarEvent, JointSettings } from "@/lib/types";
import { addDaysToDateKey, isoFromLocal, localDateKey } from "@/lib/utils";

export type FeedSource = "ics" | "google-shared" | "google-own" | "none";

export interface FeedResult {
  events: CalendarEvent[];
  source: FeedSource;
  /** null when the feed loaded cleanly */
  warning: string | null;
}

interface Window {
  fromIso: string;
  toIso: string;
  /** the account's zone, which bounds all-day events; read from settings when omitted */
  tz?: string;
  /** ask the calendar host itself, not the kept copy (Settings' Test button) */
  fresh?: boolean;
}

const EMPTY: FeedResult = { events: [], source: "none", warning: null };

async function fromIcs(url: string, who: string, { fromIso, toIso, tz, fresh }: Window): Promise<FeedResult> {
  try {
    const events = await icsEventsBetween({
      url,
      from: new Date(fromIso),
      to: new Date(toIso),
      tz: tz ?? settingsRepo.getApp().tz,
      fresh,
    });
    return { events, source: "ics", warning: null };
  } catch (err) {
    const status = err instanceof IcsFetchError ? err.status : 0;
    return {
      events: [],
      source: "ics",
      warning: `${who} calendar link didn't work. ${explainFeedFailure(url, status)}`,
    };
  }
}

async function fromSharedGoogle(
  calendarId: string,
  who: string,
  { fromIso, toIso }: Window,
): Promise<FeedResult> {
  if (!isGoogleConnected()) {
    return {
      events: [],
      source: "google-shared",
      warning: `${who} calendar is read through the owner's Google account, which isn't connected (Settings → Google).`,
    };
  }
  try {
    const events = await listEventsRange(fromIso, toIso, calendarId);
    return { events, source: "google-shared", warning: null };
  } catch (err) {
    // This may be the very call that found the connection ended: say that instead.
    if (!isGoogleConnected()) return fromSharedGoogle(calendarId, who, { fromIso, toIso });
    const status = err instanceof GoogleCalendarError ? err.status : 0;
    const warning =
      status === 404
        ? `Google doesn't see a calendar at ${calendarId} for your account — check the address, and that it was shared with you.`
        : status === 403
          ? `Your Google account isn't allowed to read ${calendarId} yet — they need to share their calendar with you (“See all event details”).`
          : `Couldn't read ${calendarId} from Google${status ? ` (HTTP ${status})` : ""}.`;
    return { events: [], source: "google-shared", warning };
  }
}

/** The owner's own calendar: pasted feed if there is one, else their Google. */
export async function ownerEvents(joint: JointSettings, window: Window): Promise<FeedResult> {
  const who = joint.ownerName ? `${joint.ownerName}'s` : "Your";
  if (joint.ownerIcsUrl) return fromIcs(joint.ownerIcsUrl, who, window);
  if (!isGoogleConnected()) {
    if (!googleExpired()) return EMPTY;
    return {
      events: [],
      source: "google-own",
      warning: `${who} Google calendar needs reconnecting (Settings → Google).`,
    };
  }
  try {
    const events = await listEventsRange(window.fromIso, window.toIso);
    return { events, source: "google-own", warning: null };
  } catch {
    if (googleExpired()) return ownerEvents(joint, window);
    return { events: [], source: "google-own", warning: "Google Calendar is unreachable right now." };
  }
}

/** The partner's calendar: pasted feed, else a calendar shared with the owner. */
export async function partnerEvents(joint: JointSettings, window: Window): Promise<FeedResult> {
  const who = joint.partnerName ? `${joint.partnerName}'s` : "Their";
  if (joint.partnerIcsUrl) return fromIcs(joint.partnerIcsUrl, who, window);
  if (joint.partnerGoogleId) return fromSharedGoogle(joint.partnerGoogleId, who, window);
  return EMPTY;
}

/** Far enough back that a long trip still starts at its outbound flight. */
const TRIP_LOOKBACK_DAYS = 30;
const TRIP_LOOKAHEAD_DAYS = 45;

/**
 * The owner's trips over one window and one reading of the calendar. Every
 * reader of the owner's travel should come through here, so the Today card,
 * the partner's banner and the packing list agree on where you are.
 */
export async function ownerTrips(
  settings: AppSettings,
  now: Date = new Date(),
): Promise<{ trips: Trip[]; warning: string | null }> {
  const tz = settings.tz;
  const todayKey = localDateKey(now, tz);
  const { events, warning } = await ownerEvents(settings.joint, {
    fromIso: isoFromLocal(addDaysToDateKey(todayKey, -TRIP_LOOKBACK_DAYS), "00:00", tz),
    toIso: isoFromLocal(addDaysToDateKey(todayKey, TRIP_LOOKAHEAD_DAYS), "00:00", tz),
    tz,
  });
  return { trips: detectTrips(events, { tz, now }), warning };
}
