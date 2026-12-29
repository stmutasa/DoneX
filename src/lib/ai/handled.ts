/**
 * Dropping what has already been taken care of. Two moments ask: triage, about
 * an item nobody has looked at (generate.ts), and the check here, about the
 * ones that have been waiting since. Both need a line of evidence to rest on.
 */
import "server-only";
import { completionsRepo, feedbackRepo, inboxRepo, settingsRepo } from "@/lib/db/repos";
import { buildFeedbackDigest, jsonCall, untouchedSince } from "@/lib/ai/generate";
import { asArray, asRecord, asString } from "@/lib/ai/json";
import { handledPrompt } from "@/lib/ai/prompts";
import { mayCost } from "@/lib/ai/provider";
import { citedEvidence, evidenceLine, evidenceLinker, type Evidence, type Linked, type Waiting } from "@/lib/handled";
import type { InboxItem, InboxSuggestion } from "@/lib/types";
import { localDateKey } from "@/lib/utils";

const DAY_MS = 86_400_000;
/** What is said of every item in a run: enough to know the week, no more. */
const SHARED = { sentDays: 3, sent: 12, doneDays: 7, done: 25 };
/** Items asked about in one call; the rest have their turn in the next. */
const MAX_ASKED = 25;

/** Everything that has happened lately, from DoneX itself and from Google. */
export async function gatherEvidence(now = new Date()): Promise<Evidence[]> {
  // Loaded when needed: the Google modules are server-only.
  const { recentFromGoogle, EVIDENCE_DAYS } = await import("@/lib/google/recent");
  const google = await recentFromGoogle().catch(() => []);
  const since = new Date(now.getTime() - EVIDENCE_DAYS * DAY_MS).toISOString();
  const done = completionsRepo.since(since).map(
    (c): Evidence => ({
      id: `done:${c.id}`,
      at: c.completedAt,
      kind: "done",
      text: `${c.completedBy === "partner" ? "their partner" : "the user"} ticked off "${c.title.slice(0, 120)}"`,
    }),
  );
  const texts = inboxRepo.writtenSince(since).map(
    (i): Evidence => ({
      id: `inbox:${i.id}`,
      at: i.receivedAt,
      kind: "text",
      text: `${i.source === "sms" ? `text from ${i.fromLabel || "someone"}` : "the user noted"}: ${i.content}`.slice(0, 320),
      ...(i.source === "sms" && i.fromLabel ? { who: [i.fromLabel.toLowerCase()] } : {}),
    }),
  );
  return [...google, ...done, ...texts];
}

/** The item as linking sees it: who it is from and which conversation it is in. */
async function asWaiting(item: InboxItem): Promise<Waiting> {
  const text = `${item.fromLabel} ${item.content} ${item.suggestion?.task?.title ?? ""}`;
  const base = { ownId: `inbox:${item.id}`, receivedAt: item.receivedAt, text };
  if (item.source === "sms") return { ...base, who: item.fromLabel ? [item.fromLabel.toLowerCase()] : [] };
  if (item.source !== "gmail" || !item.externalId?.startsWith("gmail:")) return base;
  const { mailById } = await import("@/lib/google/recent");
  const own = await mailById(item.externalId.slice("gmail:".length)).catch(() => null);
  return { ...base, ownId: item.externalId, threadId: own?.threadId, who: own?.who };
}

// ── What each item has been judged on ──────────────────────────────────────

/** Which evidence every waiting item was already judged on, so that the same
 *  question is never paid for twice; and when anything was last asked. */
const KV_STATE = "inbox.handledCheck";
interface CheckState {
  /** when every item with anything new was last asked about */
  fullAt: number;
  seen: Record<string, string[]>;
}

function readState(): CheckState {
  try {
    const raw = JSON.parse(settingsRepo.getKV(KV_STATE) || "{}") as Partial<CheckState>;
    return { fullAt: Number(raw.fullAt) || 0, seen: asRecord(raw.seen) ? (raw.seen as CheckState["seen"]) : {} };
  } catch {
    return { fullAt: 0, seen: {} };
  }
}

/** Notes what items were judged on, and forgets the ones no longer waiting. */
function noteSeen(judged: Map<string, Linked[]>, fullAt?: number): void {
  const state = readState();
  for (const [id, linked] of judged) state.seen[id] = linked.map((e) => e.id);
  const waiting = new Set(inboxRepo.list().map((i) => i.id));
  for (const id of Object.keys(state.seen)) if (!waiting.has(id)) delete state.seen[id];
  settingsRepo.setKV(KV_STATE, JSON.stringify({ fullAt: fullAt ?? state.fullAt, seen: state.seen }));
}

// ── For triage: one item nobody has looked at ──────────────────────────────

export interface ItemEvidence {
  /** the user's last days, the same for every item in a run */
  sentLines: string;
  doneLines: string;
  /** what may be about this item */
  itemLines: string;
  shown: Map<string, Evidence>;
  /** call once the item has its verdict */
  judged: () => void;
}

export async function evidenceFor(item: InboxItem, tz: string, now = new Date()): Promise<ItemEvidence> {
  const pool = await gatherEvidence(now);
  const shown = new Map<string, Evidence>();
  const lines = (prefix: string, list: Evidence[]) =>
    list
      .map((e, i) => {
        shown.set(`${prefix}${i + 1}`, e);
        return evidenceLine(`${prefix}${i + 1}`, e, tz);
      })
      .join("\n");
  const latest = (kind: Evidence["kind"], days: number, max: number) =>
    pool
      .filter((e) => e.kind === kind && Date.parse(e.at) > now.getTime() - days * DAY_MS)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, max);
  const linked = item.settledAt ? [] : evidenceLinker(pool)(await asWaiting(item));
  return {
    sentLines: lines("S", latest("sent", SHARED.sentDays, SHARED.sent)),
    doneLines: lines("D", latest("done", SHARED.doneDays, SHARED.done)),
    itemLines: lines("A", linked),
    shown,
    judged: () => noteSeen(new Map([[item.id, linked]])),
  };
}

// ── For what is waiting ────────────────────────────────────────────────────

const checking = globalThis as unknown as { __donexHandledCheck?: Promise<number> | null };

/**
 * Looks again at the items that were left for the user, and clears the ones
 * something has settled since. They go to History, which says what settled
 * them. Only items with evidence they weren't judged on yet are asked about,
 * all in one call, so when nothing has happened nothing is spent.
 *
 * `full` asks about anything new; without it only the user's own doings and
 * the same conversation count, since a later email that shares a word with an
 * item arrives all day long. Returns how many were cleared.
 */
export function dropHandled(opts: { full: boolean }): Promise<number> {
  return (checking.__donexHandledCheck ??= check(opts.full).finally(() => (checking.__donexHandledCheck = null)));
}

/** When everything with anything new was last asked about, as epoch ms. */
export const lastFullCheck = (): number => readState().fullAt;

async function check(full: boolean): Promise<number> {
  // What the user brought back from History is theirs to settle.
  const waiting = inboxRepo.list().filter((i) => i.suggestion !== null && !i.settledAt);
  if (waiting.length === 0) return 0;

  const now = new Date();
  const { tz } = settingsRepo.getApp();
  const link = evidenceLinker(await gatherEvidence(now));
  const { seen } = readState();
  const asked: { item: InboxItem; label: string; linked: Linked[] }[] = [];
  let left = false;
  for (const item of waiting) {
    const linked = link(await asWaiting(item));
    const known = new Set(seen[item.id] ?? []);
    if (!linked.some((e) => !known.has(e.id) && (full || e.strong))) continue;
    if (asked.length === MAX_ASKED) {
      left = true;
      break;
    }
    asked.push({ item, label: labelOf(asked.length), linked });
  }
  // What didn't fit has its turn at the next check, not at the next full one.
  const fullAt = full && !left ? now.getTime() : undefined;
  const judged = new Map(asked.map((a) => [a.item.id, a.linked]));
  if (asked.length === 0) {
    noteSeen(judged, fullAt);
    return 0;
  }

  const shown = new Map<string, Evidence>();
  const items = asked.map(({ item, label, linked }) => {
    const lines = linked.map((e, i) => {
      shown.set(`${label}${i + 1}`, e);
      return evidenceLine(`${label}${i + 1}`, e, tz);
    });
    return { label, item, lines };
  });

  let payload: Record<string, unknown>;
  try {
    payload = await jsonCall(
      handledPrompt({ items, todayKey: localDateKey(now, tz), tz, feedbackDigest: buildFeedbackDigest(feedbackRepo.list(), { keep: 12, dismiss: 0 }) }),
      1400,
      "triage",
    );
  } catch (err) {
    // An answer that was paid for and no use isn't asked for again until
    // something else happens; one that never came is.
    if (mayCost(err instanceof Error ? err.message : "")) noteSeen(judged, fullAt);
    throw err;
  }

  let dropped = 0;
  for (const raw of asArray(payload.handled) ?? []) {
    const verdict = asRecord(raw);
    const label = asString(verdict?.item)?.trim().toUpperCase();
    const entry = asked.find((a) => a.label === label);
    const line = asString(verdict?.line)?.trim().toUpperCase() ?? "";
    if (!verdict || !entry || line.match(/[A-Z]+/)?.[0] !== entry.label) continue;
    const proof = citedEvidence(line, shown, entry.item.receivedAt);
    const current = inboxRepo.get(entry.item.id);
    // The user may have settled it while the model was thinking.
    if (!proof || !untouchedSince(entry.item, current)) continue;
    inboxRepo.setSuggestion(current.id, {
      ...asHandled(asString(verdict.reason) ?? "", proof),
      task: current.suggestion?.task,
      note: current.suggestion?.note,
    });
    inboxRepo.resolve(current.id, "dismissed");
    dropped += 1;
  }
  noteSeen(judged, fullAt);
  return dropped;
}

/** A, B, C…: MAX_ASKED stays within the alphabet. */
const labelOf = (i: number): string => String.fromCharCode(65 + i);

export function asHandled(reason: string, proof: Evidence): InboxSuggestion {
  return {
    action: "ignore",
    reason: (reason.trim() || proof.text).slice(0, 120),
    handled: true,
    autoDismissed: true,
  };
}
