import { clsx, type ClassValue } from "clsx";
import { TZDate } from "@date-fns/tz";
import { getISOWeek, getISOWeekYear } from "date-fns";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

export function newId(): string {
  return crypto.randomUUID();
}

/** Names a change to a task, so the server knows one that is sent again (once.ts). */
export const OP_HEADER = "x-donex-op";

export function nowIso(): string {
  return new Date().toISOString();
}

/** One per zone: building a formatter costs far more than using it. */
const clocks = new Map<string, Intl.DateTimeFormat>();

/** What the calendar and the wall clock in tz read at a moment. */
function wallClock(date: Date | string, tz: string): Record<string, string> {
  let clock = clocks.get(tz);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    clocks.set(tz, clock);
  }
  const read: Record<string, string> = {};
  for (const { type, value } of clock.formatToParts(
    typeof date === "string" ? new Date(date) : date,
  )) {
    read[type] = value;
  }
  return read;
}

/** "YYYY-MM-DD" for a moment, in the given IANA timezone */
export function localDateKey(date: Date | string, tz: string): string {
  const { year, month, day } = wallClock(date, tz);
  return `${year.padStart(4, "0")}-${month}-${day}`;
}

/** "HH:mm" local wall time in tz */
export function localTimeKey(date: Date | string, tz: string): string {
  const { hour, minute } = wallClock(date, tz);
  return `${hour}:${minute}`;
}

/** ISO week key "2026-W32" in tz */
export function isoWeekKey(date: Date | string, tz: string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const t = new TZDate(d, tz);
  return `${getISOWeekYear(t)}-W${String(getISOWeek(t)).padStart(2, "0")}`;
}

/** Build a UTC (Z-form) ISO instant for a local wall-clock date+time in tz */
export function isoFromLocal(dateLocal: string, time: string, tz: string): string {
  const [y, m, d] = dateLocal.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(new TZDate(y, m - 1, d, hh, mm, 0, tz).getTime()).toISOString();
}

/** The same instant, however each was written; two missing ones match too. */
export function sameMoment(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isNaN(ta) || Number.isNaN(tb) ? a === b : ta === tb;
}

/** Weekday (0 = Sunday) of a "YYYY-MM-DD" key. */
export function weekdayOfKey(dateLocal: string): number {
  return new Date(`${dateLocal}T00:00:00Z`).getUTCDay();
}

/** The day `day` of a month (1 to 12, or beyond: 13 is next January), held to the month's length. */
export function dayOfMonthKey(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
}

export function addDaysToDateKey(dateLocal: string, days: number): string {
  const [y, m, d] = dateLocal.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * Is local wall-time `t` ("HH:mm") inside the [start, end) window?
 * Handles windows that wrap past midnight; start === end means never.
 */
export function isQuietTime(t: string, start: string, end: string): boolean {
  const pad = (v: string) => {
    const [hh = "0", mm = "0"] = v.trim().split(":");
    return `${hh.padStart(2, "0")}:${mm.padStart(2, "0")}`;
  };
  const now = pad(t);
  const from = pad(start);
  const to = pad(end);
  if (from === to) return false;
  if (from < to) return now >= from && now < to;
  return now >= from || now < to;
}

/** Great-circle distance in km between two coordinates. */
export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** "0.3 mi" / "1.2 mi" — the US-facing label used across nearby features. */
export function distanceLabel(km: number): string {
  const miles = km * 0.621371;
  if (miles < 0.1) return `${Math.round(miles * 5280)} ft`;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
}

/** Map with bounded concurrency; every result settles (never throws). */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = { status: "fulfilled", value: await fn(items[index]) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}
