/**
 * Telling that something in the inbox has already been taken care of: what
 * happened after it arrived (a reply sent, a later email, a task ticked off,
 * an event booked) and which of it could be about the item at all. Whether it
 * really settles the item is the model's call; this only decides what the
 * model is shown, and so whether it is asked. Pure.
 */
import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";

export interface Evidence {
  /** the same thing has the same id every time it is gathered */
  id: string;
  at: string;
  kind: "sent" | "mail" | "text" | "done" | "event";
  /** what happened, in words: `the user wrote to Ana: "Re: Form" — attached` */
  text: string;
  threadId?: string;
  /** who it was from, or for sent mail who it went to: addresses, lower case */
  who?: string[];
}

/** An inbox item, as far as linking goes. */
export interface Waiting {
  /** the item's own message, which is no evidence about itself */
  ownId: string;
  receivedAt: string;
  text: string;
  threadId?: string;
  who?: string[];
}

export interface Linked extends Evidence {
  /** the user's own doing, or the same conversation moving on */
  strong: boolean;
}

/** How much one item is shown. */
const MAX_LINKED = 10;

/** Words that say nothing about what a message is about, cut like `wordKey` does. */
const COMMON = new Set(
  `the and for with this that from have has had are was were will can could would should may might been being
  you your yours our ours they them their his her him she who what when where which why how not but all any
  out get got just now new one two also into over than then there here some more most very about after before
  please thank thanks hello dear regards best sincerely email emails mail gmail com www http https org net
  account notice reminder update updated click view open message reply replied sent send subject user wrote
  text texted ticked off calendar their partner noted today tomorrow tonight week month year day days time
  monday tuesday wednesday thursday friday saturday sunday january february march april june july august
  september october november december need needs let know see team service customer information information
  due important action required noreply support info hi hey yes`
    .split(/\s+/)
    .map((w) => w.slice(0, 5)),
);

/** What a text is about, as word beginnings: "renew" and "renewal" are one. */
export function topicWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return new Set(words.map((w) => (/^\d+$/.test(w) ? w : w.slice(0, 5))).filter((w) => !COMMON.has(w)));
}

/** For linking many items to one pool: each text is read once, and words that
 *  turn up all over the pool (the user's own name, say) link nothing. */
export function evidenceLinker(pool: Evidence[]): (item: Waiting) => Linked[] {
  const words = pool.map((e) => topicWords(e.text));
  const seenIn = new Map<string, number>();
  for (const set of words) for (const w of set) seenIn.set(w, (seenIn.get(w) ?? 0) + 1);
  const everywhere = Math.max(6, pool.length * 0.1);

  return (item) => {
    const since = Date.parse(item.receivedAt);
    if (!Number.isFinite(since)) return [];
    const topic = [...topicWords(item.text)].filter((w) => (seenIn.get(w) ?? 0) <= everywhere);
    const linked: Linked[] = [];
    pool.forEach((e, i) => {
      if (e.id === item.ownId || !(Date.parse(e.at) > since)) return;
      const sameThread = !!item.threadId && e.threadId === item.threadId;
      const samePerson = !!e.who?.some((w) => item.who?.includes(w));
      const sameTopic = topic.some((w) => words[i].has(w));
      if (!sameThread && !samePerson && !sameTopic) return;
      const strong = sameThread || e.kind === "done" || e.kind === "event" || (e.kind === "sent" && samePerson);
      linked.push({ ...e, strong });
    });
    return linked
      .sort((a, b) => Number(b.strong) - Number(a.strong) || Date.parse(b.at) - Date.parse(a.at))
      .slice(0, MAX_LINKED);
  };
}

/** One line for the prompt: `[A1] Mon 2026-12-28 14:05: the user wrote to …` */
export function evidenceLine(label: string, e: Evidence, tz: string): string {
  return `[${label}] ${format(new TZDate(new Date(e.at), tz), "EEE yyyy-MM-dd HH:mm")}: ${e.text.replace(/\s+/g, " ").trim()}`;
}

/** The line a verdict rests on. Nothing is dropped on a line that wasn't shown,
 *  or on something from before the item came in. */
export function citedEvidence(
  cited: string,
  shown: Map<string, Evidence>,
  receivedAt: string,
): Evidence | null {
  const label = cited.toUpperCase().match(/[A-Z]{1,2}\d+/)?.[0];
  const e = label ? shown.get(label) : undefined;
  return e && Date.parse(e.at) > Date.parse(receivedAt) ? e : null;
}
