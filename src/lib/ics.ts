/**
 * ICS calendar-feed ingestion for the joint calendar.
 *
 * Feeds are capability URLs the owner pastes in Settings — an iCloud
 * public-calendar link (webcal://…) or a Google "secret address in iCal
 * format". Fetched server-side with a short cache so two phones refreshing
 * don't hammer anyone's calendar host; recurring events are expanded by
 * node-ical, overrides and cancellations included.
 */
import "server-only";
import ical, { type CalendarResponse, type EventInstance, type VEvent } from "node-ical";
import type { CalendarEvent } from "@/lib/types";
import { addDaysToDateKey, isoFromLocal } from "@/lib/utils";

const CACHE_MS = 10 * 60 * 1000;
/** How long the last good copy stands in for a host that isn't answering. */
const STALE_MS = 24 * 60 * 60 * 1000;
/** After a failed try, how long before the host is asked again. */
const RETRY_MS = 60 * 1000;
/** How long a screen waits for a slow host when there is a copy to show. */
const PATIENCE_MS = 4_000;

/** Parsed, not raw: reading a big feed costs far more than expanding it. */
interface Kept {
  /** when `feed` was downloaded */
  at: number;
  until: number;
  feed?: CalendarResponse;
  /** why the last try failed, when there is no copy to show instead */
  err?: unknown;
}
const cache = new Map<string, Kept>();
/** One download per feed at a time, however many screens ask at once. */
const loading = new Map<string, Promise<CalendarResponse>>();

/** Carries the HTTP status so callers can explain *why* a feed failed —
 *  a 404 on a Google "public address" means the calendar simply isn't public. */
export class IcsFetchError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "IcsFetchError";
    this.status = status;
  }
}

function normalizeUrl(raw: string): string {
  const url = raw.trim();
  return url.replace(/^webcal:\/\//i, "https://");
}

async function download(url: string): Promise<CalendarResponse> {
  let res: Response;
  let body: string;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { accept: "text/calendar, text/plain, */*" },
    });
    body = res.ok ? await res.text() : "";
  } catch {
    throw new IcsFetchError("Could not reach the calendar host", 0);
  }
  if (!res.ok) throw new IcsFetchError(`Calendar feed answered HTTP ${res.status}`, res.status);
  // A sign-in or maintenance page answers 200 too, and parses as no events.
  if (!/BEGIN:VCALENDAR/i.test(body)) throw new IcsFetchError("That isn't a calendar feed", 415);
  try {
    return ical.sync.parseICS(body);
  } catch (err) {
    console.error("[ics] unreadable feed", err instanceof Error ? err.message : err);
    throw new IcsFetchError("That calendar feed can't be read", 422);
  }
}

/** A host having a bad moment, not one saying the link is gone (404, 403…). */
const passing = (err: unknown) =>
  err instanceof IcsFetchError && (err.status === 0 || err.status === 415 || err.status === 429 || err.status >= 500);

/** Download a feed into the cache; a passing failure leaves the last good copy there. */
async function refresh(url: string): Promise<CalendarResponse> {
  try {
    const feed = await download(url);
    cache.set(url, { at: Date.now(), until: Date.now() + CACHE_MS, feed });
    return feed;
  } catch (err) {
    const kept = cache.get(url);
    const last = kept?.feed && passing(err) && Date.now() - kept.at < STALE_MS ? kept.feed : undefined;
    cache.set(url, { at: kept?.at ?? 0, until: Date.now() + RETRY_MS, feed: last, err });
    if (last && kept) {
      const why = err instanceof Error ? err.message : err;
      console.error(`[ics] ${why}; showing the copy from ${new Date(kept.at).toISOString()}`);
    }
    throw err;
  } finally {
    loading.delete(url);
  }
}

async function loadFeed(url: string, fresh = false): Promise<CalendarResponse> {
  const kept = cache.get(url);
  if (!fresh && kept && Date.now() < kept.until) {
    if (kept.feed) return kept.feed;
    throw kept.err;
  }
  let job = loading.get(url);
  if (!job) {
    job = refresh(url);
    loading.set(url, job);
  }
  const copy = kept && Date.now() - kept.at < STALE_MS ? kept.feed : undefined;
  if (fresh || !copy) return job;

  // There is a copy: don't hold the screen up for a host that takes its time.
  // The download carries on, for the next one to ask.
  const patience = new Promise<CalendarResponse>((resolve) => {
    setTimeout(() => resolve(copy), PATIENCE_MS);
  });
  try {
    return await Promise.race([job, patience]);
  } catch (err) {
    if (cache.get(url)?.feed) return copy;
    throw err;
  }
}

interface IcsWindowArgs {
  url: string;
  from: Date;
  to: Date;
  /** IANA zone whose midnights bound an all-day event; the server's when omitted */
  tz?: string;
  /** skip the kept copy: what Settings' Test button is asking about */
  fresh?: boolean;
}

type EventWindow = Omit<IcsWindowArgs, "url" | "fresh">;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Plenty for a 45-day window; stops a runaway rule from flooding the view. */
const MAX_PER_EVENT = 200;

// node-ical models text fields as string | {val, params}
const text = (v: unknown): string =>
  typeof v === "string" ? v : v && typeof v === "object" && "val" in v ? String((v as { val: unknown }).val) : "";

/** node-ical builds a date-only value at the server's local midnight, so its
 *  local fields are the calendar date. */
function dateKeyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The zone a time was written in. node-ical reports a plain Z time as
 *  "Etc/UTC", which says nothing about where the event is. */
function zoneOf(d: Date): string | undefined {
  const tz = (d as Date & { tz?: unknown }).tz;
  return typeof tz === "string" && tz && !/^(Etc\/)?(UTC|GMT)$/i.test(tz) ? tz : undefined;
}

/**
 * The events of a parsed feed that overlap [from, to): recurrences expanded,
 * moved and retitled occurrences (RECURRENCE-ID) applied, cancelled events
 * and occurrences dropped. Timed events come back as UTC instants; all-day
 * events as bare "YYYY-MM-DD" dates with an exclusive end, the way Google
 * sends them.
 */
export function eventsFromIcs(body: string, window: EventWindow): CalendarEvent[] {
  return eventsFromFeed(ical.sync.parseICS(body), window);
}

/** An invitation to a few dates of someone else's series arrives as those
 *  dates alone, sharing a UID, with no series to hang them on. node-ical keeps
 *  each under two keys of the first one's `recurrences`. */
function occurrencesOf(ev: VEvent): VEvent[] {
  const { rrule, recurrenceid, recurrences } = ev as VEvent & {
    recurrenceid?: Date;
    recurrences?: Record<string, VEvent & { recurrenceid?: Date }>;
  };
  if (rrule || !recurrenceid || !recurrences) return [ev];
  const byDate = new Map(Object.values(recurrences).map((o) => [Number(o.recurrenceid), o]));
  return [...byDate.values()].map((o) => ({ ...o, recurrences: undefined }) as VEvent);
}

function eventsFromFeed(parsed: CalendarResponse, { from, to, tz }: EventWindow): CalendarEvent[] {
  const zone = tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fromMs = from.getTime();
  const toMs = to.getTime();
  // An all-day event runs from local midnight to local midnight where you live.
  const midnight = (key: string) => Date.parse(isoFromLocal(key, "00:00", zone));
  const out: { at: number; event: CalendarEvent }[] = [];
  const found = Object.entries(parsed).flatMap(([key, item]) =>
    item?.type === "VEVENT" ? occurrencesOf(item as VEvent).map((ev) => [key, ev] as const) : [],
  );

  for (const [key, ev] of found) {
    if (ev.status === "CANCELLED" || !ev.start) continue;

    let instances: EventInstance[];
    try {
      // A day wider than the window so events straddling the edges land; the
      // exact overlap is decided below.
      instances = ical.expandRecurringEvent(ev, {
        from: new Date(fromMs - DAY_MS),
        to: new Date(toMs + DAY_MS),
        expandOngoing: true,
      });
    } catch {
      continue;
    }

    const uid = text(ev.uid) || key;
    for (const inst of instances.slice(0, MAX_PER_EVENT)) {
      // One occurrence can be called off by an override of its own.
      if (inst.event.status === "CANCELLED") continue;
      const base = {
        id: `${uid}:${inst.start.toISOString()}`,
        title: text(inst.summary) || "(untitled)",
        location: text(inst.event.location ?? ev.location) || null,
      };

      if (inst.isFullDay) {
        const start = dateKeyOf(inst.start);
        const endKey = dateKeyOf(inst.end);
        const end = endKey > start ? endKey : addDaysToDateKey(start, 1);
        const at = midnight(start);
        if (at >= toMs || midnight(end) <= fromMs) continue;
        out.push({ at, event: { ...base, start, end, allDay: true } });
        continue;
      }

      const startMs = inst.start.getTime();
      const endMs = Math.max(startMs, inst.end.getTime());
      // Half-open overlap, like Google's timeMin/timeMax.
      if (startMs >= toMs || (endMs <= fromMs && startMs < fromMs)) continue;
      const endTimeZone = zoneOf(inst.end) ?? zoneOf(inst.start);
      out.push({
        at: startMs,
        event: {
          ...base,
          start: new Date(startMs).toISOString(),
          end: new Date(endMs).toISOString(),
          allDay: false,
          ...(endTimeZone ? { endTimeZone } : {}),
        },
      });
    }
  }

  return out.sort((a, b) => a.at - b.at).map((o) => o.event);
}

/** Events (recurrences expanded) between from/to. Throws on unreachable feeds. */
export async function icsEventsBetween({ url, fresh, ...window }: IcsWindowArgs): Promise<CalendarEvent[]> {
  return eventsFromFeed(await loadFeed(normalizeUrl(url), fresh), window);
}
