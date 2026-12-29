/**
 * What Google knows about the last two weeks, as evidence of what the user has
 * already taken care of: mail they sent, mail they got (read or not), and what
 * was newly put on their calendar. Subjects and previews only. Best-effort: a
 * part that can't be read is left out.
 */
import "server-only";
import { toCalendarEvent, type GoogleEvent } from "@/lib/google/calendar";
import { googleFetch, isGoogleConnected } from "@/lib/google/oauth";
import { snippetText } from "@/lib/google/snippet";
import { settingsRepo } from "@/lib/db/repos";
import type { Evidence } from "@/lib/handled";
import { localDateKey, localTimeKey, mapLimit } from "@/lib/utils";

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
/** An email can be a week old when it is taken in, and then wait a week. */
export const EVIDENCE_DAYS = 14;
const SENT = { q: `in:sent newer_than:${EVIDENCE_DAYS}d`, max: 60 };
const RECEIVED = {
  q: `-in:sent -in:drafts newer_than:${EVIDENCE_DAYS}d -category:promotions -category:social`,
  max: 200,
};
/** One run asks for every item it sorts; only the first of them goes and looks. */
const FRESH_MS = 2 * 60_000;

interface GmailMessage {
  id?: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: { headers?: { name?: string; value?: string }[] };
}

// A message never changes, so each is fetched once. On globalThis, so the
// scheduler and the routes share it.
interface Kept {
  mail: Map<string, Evidence>;
  recent: { at: number; ids: string[] } | null;
  events: { at: number; list: Evidence[] } | null;
  reading: Promise<Evidence[]> | null;
}
const kept = ((globalThis as unknown as { __donexRecent?: Kept }).__donexRecent ??= {
  mail: new Map(),
  recent: null,
  events: null,
  reading: null,
});

/** A new connection: another account's mail says nothing about this one's. */
export function forgetRecent(): void {
  kept.mail.clear();
  kept.recent = kept.events = kept.reading = null;
}

const addresses = (header: string): string[] =>
  (header.match(/[^\s<>,;:"()]+@[^\s<>,;:"()]+/g) ?? []).map((a) => a.toLowerCase());

const names = (header: string): string => header.replace(/<[^>]*>/g, "").replace(/["]/g, "").trim();

export function mailEvidence(message: GmailMessage): Evidence | null {
  const ms = Number(message.internalDate);
  if (!message.id || !(ms > 0)) return null;
  const header = (name: string) =>
    (message.payload?.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? "").trim();
  const sent = !!message.labelIds?.includes("SENT");
  const other = sent ? [header("to"), header("cc")].filter(Boolean).join(", ") : header("from");
  const who = addresses(other);
  const name = (names(other) || who[0] || "someone").slice(0, 80);
  const said = [`"${header("subject") || "(no subject)"}"`, snippetText(message.snippet)].filter(Boolean).join(" — ");
  return {
    id: `gmail:${message.id}`,
    at: new Date(ms).toISOString(),
    kind: sent ? "sent" : "mail",
    text: `${sent ? `the user wrote to ${name}` : `${name} wrote`}: ${said}`.slice(0, 320),
    threadId: message.threadId,
    who,
  };
}

/** One message, by Gmail's id. null when it can't be read (deleted, say). */
export async function mailById(id: string): Promise<Evidence | null> {
  const known = kept.mail.get(id);
  if (known) return known;
  const fields = ["From", "To", "Cc", "Subject"].map((h) => `&metadataHeaders=${h}`).join("");
  const res = await googleFetch(`${GMAIL_BASE}/messages/${encodeURIComponent(id)}?format=metadata${fields}`);
  if (!res.ok) return null;
  const mail = mailEvidence((await res.json()) as GmailMessage);
  if (mail) kept.mail.set(id, mail);
  return mail;
}

async function listIds({ q, max }: { q: string; max: number }): Promise<string[]> {
  const res = await googleFetch(`${GMAIL_BASE}/messages?${new URLSearchParams({ q, maxResults: String(max) })}`);
  if (!res.ok) throw new Error(`Gmail answered ${res.status}`);
  const list = (await res.json()) as { messages?: { id?: string }[] };
  return (list.messages ?? []).map((m) => m.id).filter((id): id is string => !!id);
}

async function recentMail(): Promise<Evidence[]> {
  if (!kept.recent || Date.now() - kept.recent.at > FRESH_MS) {
    // Mail the user got is only looked through when they let DoneX import it.
    const wanted = settingsRepo.getApp().google.gmailScanEnabled ? [SENT, RECEIVED] : [SENT];
    const ids = [...new Set((await Promise.all(wanted.map(listIds))).flat())];
    await mapLimit(ids, 8, mailById);
    // Room for the inbox's own older messages, without growing for ever.
    if (kept.mail.size > 1000) {
      const listed = new Set(ids);
      for (const id of kept.mail.keys()) if (!listed.has(id)) kept.mail.delete(id);
    }
    kept.recent = { at: Date.now(), ids };
  }
  return kept.recent.ids.map((id) => kept.mail.get(id)).filter((m): m is Evidence => !!m);
}

async function newEvents(): Promise<Evidence[]> {
  if (!kept.events || Date.now() - kept.events.at > FRESH_MS) {
    const since = new Date(Date.now() - EVIDENCE_DAYS * 86_400_000).toISOString();
    const res = await googleFetch(`${CALENDAR}?${new URLSearchParams({ updatedMin: since, maxResults: "250" })}`);
    if (!res.ok) throw new Error(`Google Calendar answered ${res.status}`);
    const { tz } = settingsRepo.getApp();
    const list: Evidence[] = [];
    for (const item of ((await res.json()) as { items?: (GoogleEvent & { created?: string })[] }).items ?? []) {
      const event = toCalendarEvent(item);
      const made = Date.parse(item.created ?? "");
      if (!event || !(made >= Date.parse(since))) continue;
      const start = new Date(event.start);
      const when = event.allDay ? event.start : `${localDateKey(start, tz)} ${localTimeKey(start, tz)}`;
      list.push({
        id: `event:${item.id}`,
        at: new Date(made).toISOString(),
        kind: "event",
        text: `new on the user's calendar: "${event.title.slice(0, 120)}", on ${when}`,
      });
    }
    kept.events = { at: Date.now(), list };
  }
  return kept.events.list;
}

export function recentFromGoogle(): Promise<Evidence[]> {
  if (!isGoogleConnected()) return Promise.resolve([]);
  const read = async (part: () => Promise<Evidence[]>): Promise<Evidence[]> => {
    try {
      return await part();
    } catch (err) {
      console.warn("[handled]", err instanceof Error ? err.message : err);
      return [];
    }
  };
  kept.reading ??= Promise.all([read(recentMail), read(newEvents)])
    .then((parts) => parts.flat())
    .finally(() => (kept.reading = null));
  return kept.reading;
}
