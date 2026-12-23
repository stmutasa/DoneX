/**
 * What an inbox item becomes when it is made into a task.
 *
 * A title like "Renew the parking permit" loses the thing that made it
 * actionable — who asked, by when, for how much, which reference number. The
 * task carries a short summary of what the message actually wanted, plus a
 * line saying where it came from, so it still makes sense next Tuesday.
 * Pure and client-safe.
 */
import type { InboxItem, InboxSuggestion } from "@/lib/types";
import { isoFromLocal, localDateKey } from "@/lib/utils";

const MAX_SUMMARY = 400;
const MAX_EXCERPT = 300;
const MAX_TITLE = 120;

export interface InboxNoteSource {
  /** the AI's summary of the sender's intent; empty when it gave none */
  summary?: string | null;
  /** the raw captured text, used only when there is no summary */
  content: string;
  /** sender, e.g. "DMV <noreply@dmv.gov>" */
  fromLabel: string;
  source: string;
  receivedAt: string;
  /** why a deadline was chosen, when the message didn't name one — null when it did */
  suggestedDeadline?: string | null;
  /** the user's zone (settings.tz), so the date is the day they received it */
  tz?: string;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function excerpt(content: string): string {
  const flat = collapse(content);
  if (flat.length <= MAX_EXCERPT) return flat;
  // Prefer a sentence boundary over a hard cut.
  const cut = flat.slice(0, MAX_EXCERPT);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return `${(stop >= MAX_EXCERPT / 2 ? cut.slice(0, stop + 1) : cut).trim()}…`;
}

function whenLabel(receivedAt: string, tz?: string): string {
  const ms = Date.parse(receivedAt);
  if (!Number.isFinite(ms)) return "";
  // This runs on the server, whose clock is UTC: without the user's zone an
  // evening email would be dated the next day.
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  try {
    return new Date(ms).toLocaleDateString("en-US", tz ? { ...opts, timeZone: tz } : opts);
  } catch {
    return new Date(ms).toLocaleDateString("en-US", opts);
  }
}

function sourceLabel(source: string): string {
  if (source === "gmail") return "email";
  if (source === "sms") return "text";
  return source || "capture";
}

/** "From Ana · email · Nov 3" */
function provenance(input: Omit<InboxNoteSource, "summary">): string {
  // A quick thought names no sender, because it is the user's own.
  const who = collapse(input.fromLabel).slice(0, 120) || (input.source === "quick" ? "you" : "an unknown sender");
  return [`From ${who}`, sourceLabel(input.source), whenLabel(input.receivedAt, input.tz)].filter(Boolean).join(" · ");
}

/** What to say where a deadline was worked out. A scan reads only the start of
 *  an email, so that is all it can speak for. */
export const noDateIn = (source: string): string =>
  source === "gmail" ? "No date in the preview" : "No date was given";

/** The notes body for a task created from an inbox item. */
export function composeInboxNotes(input: InboxNoteSource): string {
  const summary = collapse(input.summary ?? "").slice(0, MAX_SUMMARY);
  const body = summary || excerpt(input.content);

  // Said once, in words, so a worked-out date is never mistaken later for one
  // the sender actually gave.
  const why = collapse(input.suggestedDeadline ?? "");
  const said = noDateIn(input.source);
  const deadline = why ? `Suggested deadline — ${said[0].toLowerCase()}${said.slice(1)}: ${why}.` : "";

  return [body, deadline, provenance(input)].filter(Boolean).join("\n\n");
}

/** The task an item makes when nothing was suggested for it: its text is the
 *  title, and goes in the notes in full when the title can't hold it. */
export function plainTask(item: InboxItem, tz?: string): { title: string; notes: string } {
  const text = item.content.trim();
  const flat = collapse(text);
  const cut = flat.length > MAX_TITLE;
  const from = item.source === "quick" ? "" : provenance({ ...item, tz });
  return {
    title: cut ? `${flat.slice(0, MAX_TITLE - 1).trimEnd()}…` : flat,
    notes: [cut || text.includes("\n") ? text : "", from].filter(Boolean).join("\n\n"),
  };
}

/**
 * What is suggested for an item, as it should read today. A deadline that was
 * only worked out moves up to today once it has passed: nobody was late for a
 * guess. A date the sender named stays, because that is the truth.
 */
export function liveSuggestion(item: InboxItem, tz: string, now: Date = new Date()): InboxSuggestion | null {
  const { suggestion } = item;
  const dueAt = suggestion?.task?.dueAt;
  if (!suggestion?.task || !suggestion.dueSuggested || !dueAt) return suggestion;
  const today = localDateKey(now, tz);
  if (localDateKey(dueAt, tz) >= today) return suggestion;
  return { ...suggestion, task: { ...suggestion.task, dueAt: isoFromLocal(today, "00:00", tz) } };
}
