import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";
import {
  briefingsRepo,
  completionsRepo,
  feedbackRepo,
  inboxRepo,
  projectsRepo,
  reviewsRepo,
  settingsRepo,
  statsRepo,
  tasksRepo,
} from "@/lib/db/repos";
import { getDb } from "@/lib/db";
import { citedEvidence } from "@/lib/handled";
import { addDaysToDateKey, clamp, isoFromLocal, localDateKey, localTimeKey, mapLimit, nowIso } from "@/lib/utils";
import { effectivePriority } from "@/lib/deadline";
import { composeInboxNotes } from "@/lib/inboxNotes";
import { weekRange } from "@/lib/reviewWeek";
import { eventsOnDate } from "@/lib/calendarDays";
import { activeTrip, offsetZone, tripZone } from "@/lib/trips";
import {
  normalizeLocalDue,
  readBasis,
  settleDeadline,
  settlePriority,
  type DeadlineBasis,
} from "@/lib/triageDeadline";
import { waitingLines, waitingOn } from "@/lib/nudges";
import {
  digestLines as digestLinesFor,
  fallbackDigest,
  splitForDigest,
} from "@/lib/jointDigest";
import {
  contextLines,
  fallbackWeekAhead,
  unreadLine,
  weekAheadContext,
  worthSending,
  type WeekCalendar,
} from "@/lib/weekAhead";
import type { AiFeature } from "@/lib/ai/usage";
import type {
  Briefing,
  TaskDraft,
  InboxItem,
  InboxSuggestion,
  Priority,
  SessionRole,
  Task,
  TaskPatch,
  TriageFeedback,
  WeeklyReview,
} from "@/lib/types";
import { PRIORITY_META } from "@/lib/types";
import { aiConfigured, callWithFailover } from "@/lib/ai/adapters";
import {
  buildAssistantContext,
  buildCalendarList,
  openTaskTitles,
  safeEventsBetween,
  taskLine,
  type AssistantContext,
} from "@/lib/ai/context";
import { asArray, asNumber, asRecord, asString, asStringArray, extractJsonObject } from "@/lib/ai/json";
import { CALL_TIMEOUT_MS, NOT_JSON, describeCallError, mayCost } from "@/lib/ai/provider";
import { describeDue, instantOf } from "@/lib/ai/tools";
import {
  JSON_SYSTEM,
  breakdownPrompt,
  briefingPrompt,
  jointDigestPrompt,
  weekAheadPrompt,
  reviewPrompt,
  triagePrompt,
} from "@/lib/ai/prompts";

/** One non-streaming JSON call, with a single stricter retry on parse failure. */
export async function jsonCall(
  prompt: string,
  maxTokens = 1400,
  feature: AiFeature = "other",
  /** stable text shared across calls, sent ahead of `prompt` so it can be cached */
  shared?: string[],
  cacheShared?: boolean,
): Promise<Record<string, unknown>> {
  // Wrapped in failover: a dead key, a rate limit or a model that simply
  // cannot produce JSON all hand off to the standby provider.
  return callWithFailover(async (cfg, adapter) => {
    const ask = (text: string) =>
      adapter.complete({
        cfg,
        system: JSON_SYSTEM,
        shared,
        cacheShared,
        prompt: text,
        maxTokens,
        feature,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });

    let raw = "";
    try {
      raw = await ask(prompt);
    } catch (err) {
      throw new Error(describeCallError(err));
    }
    const first = extractJsonObject(raw);
    if (first) return first;

    try {
      raw = await ask(`${prompt}\n\nReturn ONLY valid JSON. No prose, no markdown fences.`);
    } catch (err) {
      throw new Error(describeCallError(err));
    }
    const second = extractJsonObject(raw);
    if (second) return second;
    console.error(
      `[ai] unparseable JSON reply (${raw.length} chars): ${raw.slice(0, 400)}`,
    );
    throw new Error(NOT_JSON);
  });
}

function digestLines(tasks: Task[], tz: string, limit: number): string {
  const projects = new Map(projectsRepo.list(true).map((p) => [p.id, p.name]));
  return tasks
    .slice(0, limit)
    .map((t) => taskLine({ ...t, tags: [] }, tz, projects))
    .join("\n");
}

// ── Briefing ───────────────────────────────────────────────────────────────

/** "Tuesday", for a "YYYY-MM-DD" key. */
const weekdayName = (key: string): string => format(new TZDate(new Date(`${key}T12:00:00Z`), "UTC"), "EEEE");

/** A task as it reads on the clock in `tz`. An all-day one belongs to the
 *  calendar date it was set for at home, so it keeps that date wherever the
 *  user wakes up rather than sliding a day with the offset. */
const onClock = (t: Task, tz: string, homeTz: string): Task =>
  t.allDay && t.dueAt && tz !== homeTz
    ? { ...t, dueAt: isoFromLocal(localDateKey(t.dueAt, homeTz), "00:00", tz) }
    : t;

/**
 * The tasks a briefing for `dateLocal` covers, on the clock it is read on
 * (`tz`): what Today would show that day, overdue first.
 */
export function briefingTasks(
  open: Task[],
  opts: { dateLocal: string; tz: string; homeTz: string; now?: Date },
): { overdue: Task[]; dueToday: Task[] } {
  const { dateLocal, tz, homeTz, now = new Date() } = opts;
  const startOfDay = instantOf(isoFromLocal(dateLocal, "00:00", tz));
  const startOfTomorrow = instantOf(isoFromLocal(addDaysToDateKey(dateLocal, 1), "00:00", tz));
  const startOfDayAfter = instantOf(isoFromLocal(addDaysToDateKey(dateLocal, 2), "00:00", tz));
  const isOverdue = (t: Task): boolean => t.dueAt !== null && instantOf(t.dueAt) < startOfDay;

  // Mirrors what Today actually shows: due by the end of the day, plus live
  // deadlines; project work stays on its own tab unless it lands within a day.
  const today = open
    .map((t) => onClock(t, tz, homeTz))
    .filter((t) => t.status === "open" && !t.parentId && t.dueAt !== null)
    .filter((t) => instantOf(t.dueAt!) < startOfTomorrow || t.dueKind === "by")
    .filter((t) => !t.projectId || instantOf(t.dueAt!) < startOfDayAfter);
  const rank = (t: Task): number => (isOverdue(t) ? 4 : effectivePriority(t, tz, now));
  today.sort(
    (a, b) =>
      rank(b) - rank(a) || instantOf(a.dueAt!) - instantOf(b.dueAt!) || a.sort - b.sort,
  );
  return { overdue: today.filter(isOverdue), dueToday: today.filter((t) => !isOverdue(t)) };
}

interface BriefingOpts {
  force?: boolean;
  /** minutes east of UTC where the user is waking up, while travelling */
  awayOffsetMinutes?: number | null;
}

// One briefing a day at a time: a reload, a second device or the morning job
// shares the one being written. On globalThis so the scheduler and the route
// see the same one.
interface BriefingWork {
  writing: Map<string, Promise<Briefing>>;
  /** the last one that was paid for and didn't work, whoever asked for it */
  failed: { at: number; message: string } | null;
}
const briefingGlobal = globalThis as unknown as { __donexBriefings?: BriefingWork };
const briefings = (briefingGlobal.__donexBriefings ??= { writing: new Map(), failed: null });

/** Today asks for the briefing on every visit: after a try that cost something
 *  and gave nothing, visits leave it alone this long. Refresh always tries. */
const BRIEFING_RETRY_MS = 15 * 60_000;

/** Why the last paid try failed, while it is too soon for a visit to try again. */
export function briefingFailure(): string | null {
  const { failed } = briefings;
  return failed && Date.now() - failed.at < BRIEFING_RETRY_MS ? failed.message : null;
}

export function generateBriefing(dateLocal: string, opts: BriefingOpts = {}): Promise<Briefing> {
  // The saved one first, so a visit never waits for a rewrite under way.
  const saved = opts.force ? null : briefingsRepo.get(dateLocal);
  if (saved) return Promise.resolve(saved);
  const running = briefings.writing.get(dateLocal);
  if (running) return running;
  const job = writeBriefing(dateLocal, opts)
    .then((briefing) => {
      briefings.failed = null;
      return briefing;
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : "";
      if (mayCost(message)) briefings.failed = { at: Date.now(), message };
      throw err;
    })
    .finally(() => briefings.writing.delete(dateLocal));
  briefings.writing.set(dateLocal, job);
  return job;
}

async function writeBriefing(dateLocal: string, opts: BriefingOpts): Promise<Briefing> {
  const home = await buildAssistantContext();
  const homeTz = home.tz;
  // The briefing reads the clock it is sent on: the destination's while
  // travelling, and always the date it is filed under.
  const offset = opts.awayOffsetMinutes;
  const away = typeof offset === "number" && Number.isFinite(offset) && Math.abs(offset) <= 14 * 60;
  const tz = away ? offsetZone(offset) : homeTz;
  const now = new Date();

  const open = tasksRepo.list({});
  const { overdue, dueToday } = briefingTasks(open, { dateLocal, tz, homeTz, now });
  const today = [...overdue, ...dueToday];
  const stats = statsRepo.summary();

  // Off the home clock, everything dated is rebuilt for the briefing's day:
  // the home context describes a different one.
  const ctx: AssistantContext =
    !away && dateLocal === home.todayKey
      ? home
      : {
          ...home,
          tz,
          todayKey: dateLocal,
          weekday: weekdayName(dateLocal),
          dateLabel: format(new TZDate(new Date(`${dateLocal}T12:00:00Z`), "UTC"), "EEEE, d MMMM yyyy"),
          timeLabel: localTimeKey(now, tz),
          calendarList: buildCalendarList(
            eventsOnDate(
              await safeEventsBetween(
                isoFromLocal(dateLocal, "00:00", tz),
                isoFromLocal(addDaysToDateKey(dateLocal, 1), "00:00", tz),
              ),
              dateLocal,
            ),
            tz,
          ),
          // Nothing is done yet on a day that has only just begun here.
          statsLine: `${today.length} on today's list · ${stats.totalOpen} open overall · ${overdue.length} overdue · ${stats.streakDays}-day streak`,
        };
  const yesterdayKey = addDaysToDateKey(dateLocal, -1);
  const doneYesterday = stats.week.find((d) => d.dateLocal === yesterdayKey)?.done ?? 0;

  const payload = await jsonCall(
    briefingPrompt({
      ctx,
      dateLocal,
      overdue: digestLines(overdue, tz, 12),
      dueToday: digestLines(dueToday, tz, 16),
      streak: stats.streakDays,
      doneYesterday,
      // Away, the forecast's day is wherever the last position fix was.
      weather: await safeWeatherLine(away ? "auto" : homeTz),
    }),
    900,
    "briefing",
  );

  const known = new Set(today.map((t) => t.id));
  for (const t of tasksRepo.list({ view: "anytime", excludeProjects: true })) known.add(t.id);
  const focusTaskIds = asStringArray(payload.focusTaskIds)
    .filter((id) => known.has(id))
    .slice(0, 3);

  const briefing: Briefing = {
    dateLocal,
    greeting: (asString(payload.greeting) ?? "Good morning").trim().slice(0, 60),
    narrative: (asString(payload.narrative) ?? "").trim(),
    focusTaskIds,
    generatedAt: nowIso(),
  };
  briefingsRepo.save(briefing);
  return briefing;
}

// ── Weekly review ──────────────────────────────────────────────────────────

/** Personal top-level tasks created in [fromIso, toIso), done or not. Counted
 *  in SQL: a capped task list drops the newest once the history grows. */
function countCreatedBetween(fromIso: string, toIso: string): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) c FROM tasks WHERE parent_id IS NULL AND space='personal' AND created_at >= ? AND created_at < ?",
    )
    .get(fromIso, toIso) as { c: number };
  return row.c;
}

export async function generateWeeklyReview(
  weekKey: string,
  opts: { force?: boolean } = {}
): Promise<WeeklyReview> {
  if (!opts.force) {
    const cached = reviewsRepo.get(weekKey);
    if (cached) return cached;
  }

  const tz = settingsRepo.getApp().tz;
  const range = weekRange(weekKey);
  if (!range) throw new Error(`Not a week: ${weekKey}`);
  const { from, to } = range;
  const completions = completionsRepo.listRange(from, to);
  const byDay = completionsRepo.countsByDay(from, to);
  const stats = statsRepo.summary();
  const counts = tasksRepo.counts();

  const createdCount = countCreatedBetween(
    isoFromLocal(from, "00:00", tz),
    isoFromLocal(addDaysToDateKey(to, 1), "00:00", tz),
  );

  const perDayLines: string[] = [];
  let bestDay: string | null = null;
  let bestCount = 0;
  for (let i = 0; i < 7; i++) {
    const key = addDaysToDateKey(from, i);
    const done = byDay.get(key) ?? 0;
    const label = format(new TZDate(new Date(`${key}T12:00:00Z`), "UTC"), "EEE");
    perDayLines.push(`- ${key} (${label}): ${done}`);
    if (done > bestCount) {
      bestCount = done;
      bestDay = key;
    }
  }

  const completedList = completions
    .slice(-40)
    .map((c) => `- ${c.dateLocal} · ${c.title}`)
    .join("\n");

  const payload = await jsonCall(
    reviewPrompt({
      weekKey,
      range: `${from} → ${to}`,
      completed: completedList,
      perDay: perDayLines.join("\n"),
      completedCount: completions.length,
      createdCount,
      streak: stats.streakDays,
      openNow: counts.open,
      overdueNow: counts.overdue,
    }),
    1000,
    "review",
  );

  const review: WeeklyReview = {
    weekKey,
    completedCount: completions.length,
    createdCount,
    streak: stats.streakDays,
    bestDay,
    narrative: (asString(payload.narrative) ?? "").trim(),
    suggestions: asStringArray(payload.suggestions)
      .map((s) => s.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean)
      .slice(0, 4),
    generatedAt: nowIso(),
  };
  reviewsRepo.save(review);
  return review;
}

// ── Paragraph → tasks (project breakdown) ─────────────────────────────────

export interface BreakdownItem {
  title: string;
  notes: string;
  dueAtLocal: string | null;
  dueKind: "on" | "by";
  priority: Priority;
  tags: string[];
}

/** Pure normalization of the model's breakdown JSON — malformed entries are
 *  dropped rather than guessed at, and everything is clamped to app limits. */
export function parseBreakdown(payload: Record<string, unknown>): BreakdownItem[] {
  const out: BreakdownItem[] = [];
  for (const entry of asArray(payload.tasks)) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const title = (asString(rec.title) ?? "").trim().replace(/[.!,;:]+$/, "").slice(0, 80);
    if (!title) continue;
    const priorityNum = asNumber(rec.priority) ?? 0;
    out.push({
      title,
      notes: (asString(rec.notes) ?? "").trim().slice(0, 200),
      dueAtLocal: asString(rec.dueAtLocal ?? rec.dueAt) ?? null,
      dueKind: asString(rec.dueKind)?.toLowerCase() === "by" ? "by" : "on",
      priority: clamp(Math.round(priorityNum), 0, 3) as Priority,
      tags: (asStringArray(rec.tags) ?? [])
        .map((t) => t.trim().toLowerCase().replace(/^#/, ""))
        .filter(Boolean)
        .slice(0, 2),
    });
    if (out.length === 20) break;
  }
  return out;
}

/**
 * Turn a pasted paragraph into proposed TaskDrafts for one project. Proposes
 * only — nothing is created here; the user picks which drafts to keep and the
 * client files them through the normal task API.
 */
export async function generateTaskBreakdown(
  text: string,
  projectId: string,
): Promise<TaskDraft[]> {
  const settings = settingsRepo.getApp();
  const tz = settings.tz;
  const now = new Date();
  const project = projectsRepo.get(projectId);
  const existing = tasksRepo
    .list({ projectId })
    .slice(0, 30)
    .map((t) => `- ${t.title}`)
    .join("\n");

  const payload = await jsonCall(
    breakdownPrompt({
      text,
      projectName: project?.name ?? "their project",
      todayKey: localDateKey(now, tz),
      weekday: format(new TZDate(now, tz), "EEEE"),
      tz,
      existingTasks: existing,
    }),
    4000,
    "breakdown",
  );

  return parseBreakdown(payload).map((item) => {
    const due = parseLocalDue(item.dueAtLocal, tz);
    return {
      title: item.title,
      notes: item.notes,
      priority: item.priority,
      dueAt: due.dueAt,
      dueKind: due.dueAt ? item.dueKind : "on",
      allDay: due.allDay,
      projectId,
      tags: item.tags,
    };
  });
}

// ── Inbox triage ───────────────────────────────────────────────────────────

export function parseLocalDue(raw: unknown, tz: string): { dueAt: string | null; allDay: boolean } {
  const value = asString(raw)?.trim() ?? "";
  if (!value || /^(null|none)$/i.test(value)) return { dueAt: null, allDay: false };
  // Read the shapes a model drifts into ("5:00 PM", "5pm", "EOD") the same
  // way triage's own deadlines are, so breakdown drafts and updates agree.
  const local = normalizeLocalDue(value);
  if (local) {
    const [date, time] = local.split(" ");
    return time
      ? { dueAt: isoFromLocal(date, time, tz), allDay: false }
      : { dueAt: isoFromLocal(date, "00:00", tz), allDay: true };
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { dueAt: null, allDay: false };
  return { dueAt: parsed.toISOString(), allDay: false };
}

export type TriageDecision = "task" | "note" | "dismiss" | "duplicate" | "update" | "handled";

export interface ParsedTriage {
  decision: TriageDecision;
  reason: string;
  duplicateOf: string;
  /** the line of evidence a "handled" verdict rests on */
  handledBy: string;
  update: {
    taskTitle: string;
    dueAtLocal: string | null;
    priority: Priority | null;
    note: string;
  } | null;
  task: {
    title: string;
    /** what the item was actually asking for — becomes the task's notes */
    summary: string;
    dueAtLocal: string | null;
    dueKind: "on" | "by";
    /** whether the item named the date, or the model worked one out */
    deadlineBasis: DeadlineBasis;
    /** the model's reason for an inferred date */
    deadlineWhy: string;
    priority: Priority;
    projectName: string | null;
    tags: string[];
  } | null;
  note: { title: string; content: string } | null;
}

/** Pure normalization of the model's triage JSON; unknown decisions fall back
 *  to "task" so nothing actionable is ever thrown away by a formatting slip. */
export function parseTriageDecision(
  payload: Record<string, unknown>,
  fallbackTitle: string,
): ParsedTriage {
  const raw = asString(payload.decision ?? payload.action)?.toLowerCase().trim() ?? "";
  const decision: TriageDecision =
    raw === "note" || raw === "dismiss" || raw === "duplicate" || raw === "update" || raw === "handled" || raw === "ignore"
      ? raw === "ignore"
        ? "dismiss"
        : (raw as TriageDecision)
      : "task";

  const reason = (asString(payload.reason) ?? "").trim().slice(0, 90);
  const duplicateOf = (asString(payload.duplicateOf) ?? "").trim().slice(0, 120);

  const handledBy = (asString(payload.handledBy) ?? "").trim().slice(0, 12);

  let update: ParsedTriage["update"] = null;
  if (decision === "update") {
    const rec = asRecord(payload.update) ?? {};
    const priorityNum = asNumber(rec.priority);
    update = {
      taskTitle: (asString(rec.taskTitle) ?? "").trim().slice(0, 120),
      dueAtLocal: asString(rec.dueAtLocal ?? rec.dueAt) ?? null,
      priority:
        priorityNum === null ? null : (clamp(Math.round(priorityNum), 0, 3) as Priority),
      note: (asString(rec.note) ?? "").trim().slice(0, 200),
    };
  }

  let task: ParsedTriage["task"] = null;
  if (decision === "task") {
    const rec = asRecord(payload.task) ?? {};
    const title = (asString(rec.title) ?? "").trim().slice(0, 80) || fallbackTitle.slice(0, 80);
    const priorityNum = asNumber(rec.priority) ?? 0;
    const tags = (asStringArray(rec.tags) ?? [])
      .map((t) => t.trim().toLowerCase().replace(/^#/, ""))
      .filter(Boolean)
      .slice(0, 3);
    task = {
      title,
      summary: (asString(rec.summary ?? rec.notes) ?? "").trim().slice(0, 400),
      dueAtLocal: asString(rec.dueAtLocal ?? rec.dueAt) ?? null,
      dueKind: asString(rec.dueKind)?.toLowerCase() === "by" ? "by" : "on",
      deadlineBasis: readBasis(rec.deadlineBasis),
      deadlineWhy: (asString(rec.deadlineWhy) ?? "").trim().slice(0, 100),
      // A task always carries a real priority — "none" isn't an answer for
      // something that has to be done.
      priority: settlePriority(rec.priority ?? priorityNum),
      projectName: (asString(rec.projectName) ?? "").trim() || null,
      tags,
    };
  }

  let note: ParsedTriage["note"] = null;
  if (decision === "note") {
    const rec = asRecord(payload.note) ?? {};
    note = {
      title: (asString(rec.title) ?? "Captured note").trim().slice(0, 80) || "Captured note",
      content: (asString(rec.content) ?? "").trim(),
    };
  }

  return { decision, reason, duplicateOf, handledBy, update, task, note };
}

/** Weather for the briefing, keyed off the last client-reported position
 *  (< 24h old). Imported lazily: the weather module is server-only. */
async function safeWeatherLine(tz: string): Promise<string> {
  try {
    const last = settingsRepo.getApp().lastLocation;
    if (!last) return "";
    const age = Date.now() - Date.parse(last.at);
    if (!Number.isFinite(age) || age > 24 * 60 * 60 * 1000) return "";
    const { todayWeatherLine } = await import("@/lib/weather");
    return await todayWeatherLine(last.lat, last.lng, tz);
  } catch {
    return "";
  }
}

/** How many of the newest lessons of each kind triage is told, with every item
 *  it sorts. "Keep" ones get more room: missing one of those is what loses something. */
const LESSONS = { keep: 12, dismiss: 8 };

/**
 * The user's corrections, formatted for the triage prompt. Pure so it can be
 * unit-tested; newest lessons first, capped per side so that many of one kind
 * never push out the other.
 */
export function buildFeedbackDigest(entries: TriageFeedback[], caps = LESSONS): string {
  const line = (f: TriageFeedback) =>
    `- "${f.reason}" (about: "${f.content.slice(0, 70)}"${f.fromLabel ? ` from ${f.fromLabel}` : ""})`;
  const kept = entries.filter((f) => f.kind === "should_have_kept").slice(0, caps.keep);
  const dismissed = entries.filter((f) => f.kind === "dismiss_because").slice(0, caps.dismiss);
  if (kept.length === 0 && dismissed.length === 0) return "";
  const parts: string[] = [];
  if (kept.length) {
    parts.push(
      `Wrongly dismissed in the past — the user said these should have been KEPT. Lean keep for anything similar:\n${kept.map(line).join("\n")}`
    );
  }
  if (dismissed.length) {
    parts.push(
      `The user personally dismissed these, in their own words. Lean dismiss for anything similar:\n${dismissed.map(line).join("\n")}`
    );
  }
  return parts.join("\n\n");
}

/** The user's notes are kept whole; only the new stamp is capped. */
export function appendUpdateNote(existing: string, addition: string, todayKey: string): string {
  const stamp = `Update (${todayKey}): ${addition.trim()}`.slice(0, 300);
  return existing.trim() ? `${existing.trimEnd()}\n\n${stamp}` : stamp;
}

/** "Tue, Jan 5, 2027 at 2:30 PM": a date as it will still read next month. */
function exactDue(iso: string, allDay: boolean, tz: string): string {
  return format(new TZDate(new Date(iso), tz), allDay ? "EEE, MMM d, yyyy" : "EEE, MMM d, yyyy 'at' h:mm a");
}

/** Titles as a model echoes them back: case, spacing, quotes and a trailing
 *  full stop are not what makes two tasks different. */
function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[“”"‘’'`]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.!,;:]+$/, "")
    .trim();
}

/** The open task an update verdict names, looked up across every list the
 *  triage prompt showed: personal first, then the joint list. */
export function findUpdateTarget(title: string, tasks: Task[]): Task | null {
  const wanted = title.trim().toLowerCase();
  if (!wanted) return null;
  const exact = tasks.find((t) => t.title.trim().toLowerCase() === wanted);
  if (exact) return exact;
  const key = titleKey(title);
  return key ? (tasks.find((t) => titleKey(t.title) === key) ?? null) : null;
}

/** Nothing but triage may have touched the item while the model thought it
 *  over: still new, with the suggestion it had when triage read it. */
export function untouchedSince(before: InboxItem, now: InboxItem | null): now is InboxItem {
  return (
    now !== null &&
    now.status === "new" &&
    JSON.stringify(now.suggestion ?? null) === JSON.stringify(before.suggestion ?? null)
  );
}

/**
 * Who is who, seen from `role`. A blank name falls back by viewpoint: the
 * other person is always "your partner", never "You".
 */
export function viewpointNames(
  joint: { ownerName: string; partnerName: string },
  role: SessionRole,
): { personName: string; partnerName: string } {
  const own = (role === "owner" ? joint.ownerName : joint.partnerName).trim();
  const other = (role === "owner" ? joint.partnerName : joint.ownerName).trim();
  return { personName: own || "You", partnerName: other || "your partner" };
}

/**
 * The morning digest of the shared list for one person. Only what they should
 * hear about reaches the model — the other person's tasks never leave the
 * filter in jointDigest.ts.
 */
export async function generateJointDigest(
  role: SessionRole,
  /** the day it is sent for and the zone it is read in; home's, now, when omitted */
  on: { dateLocal?: string; tz?: string } = {},
): Promise<string> {
  const settings = settingsRepo.getApp();
  const tz = on.tz ?? settings.tz;
  const now = new Date();
  const todayKey = on.dateLocal ?? localDateKey(now, tz);

  const joint = tasksRepo.list({ space: "joint" });
  const { mine, ours } = splitForDigest(joint.map((t) => onClock(t, tz, settings.tz)), role);
  // Their own asks of the other person, gone past due — theirs to know about,
  // and the reason the other person only ever hears one nudge.
  const waiting = waitingOn(joint, role, now, settings.tz);
  if (mine.length === 0 && ours.length === 0 && waiting.length === 0) return "";

  const { personName, partnerName } = viewpointNames(settings.joint, role);

  const fallback = fallbackDigest({ mine, ours, partnerName, waiting: waiting.length, tz, now });
  if (!aiConfigured()) return fallback;

  try {
    const payload = await jsonCall(
      jointDigestPrompt({
        personName,
        partnerName,
        todayKey,
        weekday: weekdayName(todayKey),
        tz,
        mine: digestLinesFor(mine, tz, now).join("\n"),
        ours: digestLinesFor(ours, tz, now).join("\n"),
        waiting: waitingLines(waiting, partnerName),
      }),
      400,
      "jointDigest",
    );
    const text = (asString(payload.digest) ?? "").trim();
    return text ? text.slice(0, 240) : fallback;
  } catch (err) {
    console.error("[digest] generation", err);
    return fallback;
  }
}

/**
 * The Sunday week-ahead for one person. Same privacy rule as the daily
 * digest: the other person's tasks never reach the model, only their count.
 */
export async function generateWeekAhead(role: SessionRole, week: WeekCalendar): Promise<string> {
  const settings = settingsRepo.getApp();
  const tz = settings.tz;

  const ctx = weekAheadContext({
    tasks: tasksRepo.list({ space: "joint" }),
    events: week.events,
    unread: week.unread,
    role,
    tz,
  });
  if (!worthSending(ctx)) return "";

  const { personName, partnerName } = viewpointNames(settings.joint, role);

  const fallback = fallbackWeekAhead(ctx, partnerName);
  if (!aiConfigured()) return fallback;

  try {
    const lines = contextLines(ctx, partnerName);
    const payload = await jsonCall(
      weekAheadPrompt({
        personName,
        partnerName,
        weekOf: week.weekOf,
        tz,
        ...lines,
        unread: unreadLine(week.unread, role, partnerName),
        theirCount: ctx.theirCount,
      }),
      500,
      "weekAhead",
    );
    const text = (asString(payload.digest) ?? "").trim();
    return text ? text.slice(0, 300) : fallback;
  } catch (err) {
    console.error("[weekAhead] generation", err);
    return fallback;
  }
}

// One triage per item at a time: a second caller for the same item shares the
// first one's answer instead of paying for another model call. On globalThis
// so the scheduler and the routes see one map, and a dev reload keeps it.
const triageGlobal = globalThis as unknown as { __donexTriageInFlight?: Map<string, Promise<InboxItem>> };
const triageInFlight = (triageGlobal.__donexTriageInFlight ??= new Map<string, Promise<InboxItem>>());

/**
 * Triage a batch. The first item goes alone: what it puts in the provider's
 * cache can be read only once its reply has begun, so two sent together both
 * pay to write the same rules. An item on its own shares with nobody, so it
 * isn't marked for caching at all.
 */
export async function triageItems(ids: string[]): Promise<PromiseSettledResult<InboxItem>[]> {
  const shares = ids.length > 1;
  const first = await mapLimit(ids.slice(0, 1), 1, (id) => triageInboxItem(id, shares));
  const rest = await mapLimit(ids.slice(1), 2, (id) => triageInboxItem(id, shares));
  return [...first, ...rest];
}

export function triageInboxItem(id: string, cacheShared = true): Promise<InboxItem> {
  const running = triageInFlight.get(id);
  if (running) return running;
  const job = triageOnce(id, cacheShared).finally(() => triageInFlight.delete(id));
  triageInFlight.set(id, job);
  return job;
}

/** On a trip by then, going by the calendar, at a place where the clock isn't
 *  home's: nobody can tell which of the two an hour in a message is on. */
async function onAnotherClock(then: Date): Promise<boolean> {
  const settings = settingsRepo.getApp();
  // Loaded when it is needed: the reader of calendar files comes with it.
  const { ownerTrips } = await import("@/lib/jointFeeds");
  const { trips } = await ownerTrips(settings).catch(() => ({ trips: [] }));
  const there = tripZone(activeTrip(trips, then));
  return !!there && localTimeKey(then, there) !== localTimeKey(then, settings.tz);
}

/**
 * Triage decides AND acts: clearly-irrelevant or already-tracked GMAIL items
 * are dismissed on the spot; items carrying NEW info about an open task update
 * that task directly; anything the evidence shows was taken care of since it
 * arrived goes too, wherever it came from. The verdict is stored first, so History always shows
 * why. Items the user captured themselves (sms/quick) are never auto-closed
 * without an action being taken — a dismiss verdict just becomes an "ignore"
 * suggestion they can act on.
 */
async function triageOnce(id: string, cacheShared: boolean): Promise<InboxItem> {
  const item = inboxRepo.get(id);
  if (!item) throw new Error("Inbox item not found");
  // Only untriaged items are worth a model call. A run that lags behind
  // another, or a request for an item the user already settled, gets the
  // item as it stands.
  if (item.status !== "new" || item.suggestion !== null) return item;

  const tz = settingsRepo.getApp().tz;
  const now = new Date();
  const todayKey = localDateKey(now, tz);
  const projects = projectsRepo.list();

  // Loaded when needed: it reads mail and calendar, which are server-only.
  const { asHandled, evidenceFor } = await import("@/lib/ai/handled");
  const evidence = await evidenceFor(item, tz, now);

  const parts = triagePrompt({
    content: item.content,
    fromLabel: item.fromLabel,
    source: item.source,
    receivedAt: item.receivedAt,
    todayKey,
    weekday: format(new TZDate(now, tz), "EEEE"),
    tz,
    openTasks: openTaskTitles(tz),
    projectNames: projects.map((p) => p.name),
    tags: tasksRepo.allTags().slice(0, 20),
    sentLines: evidence.sentLines,
    doneLines: evidence.doneLines,
    itemLines: evidence.itemLines,
    broughtBack: !!item.settledAt,
    feedbackDigest: buildFeedbackDigest(feedbackRepo.list()),
  });
  // The rules and the user's context are shared by every item in a run, so
  // they ride ahead of the item where the provider can serve them from cache.
  const payload = await jsonCall(parts.item, 900, "triage", [parts.instructions, parts.context], cacheShared);

  const parsed = parseTriageDecision(payload, item.content);
  const newDue = parsed.update && parseLocalDue(parsed.update.dueAtLocal, tz).dueAt;
  const unsureHour = !!newDue && (await onAnotherClock(new Date(newDue)));

  // The call can take a minute. If the user acted on the item meanwhile, or
  // another run got to it first, that outcome stands. Everything from here on
  // is synchronous, so nothing can slip in between this check and the writes.
  const current = inboxRepo.get(id);
  if (!untouchedSince(item, current)) return current ?? item;

  evidence.judged();
  const suggestion: InboxSuggestion = { action: "ignore", reason: parsed.reason };

  /** Offer the user a task. It always has a deadline: the one the item gave,
   *  or one worked out from what it asks — and if even that failed, a week. */
  const offerTask = (
    summary: string,
    given: Omit<Parameters<typeof settleDeadline>[0], "todayKey">,
    task: Pick<TaskDraft, "title" | "priority" | "projectId" | "tags">,
  ) => {
    const deadline = settleDeadline({ ...given, todayKey });
    const due = parseLocalDue(deadline.dueAtLocal, tz);
    suggestion.action = "task";
    suggestion.task = {
      ...task,
      notes: composeInboxNotes({ ...item, summary, suggestedDeadline: deadline.inferred ? deadline.why : null, tz }),
      dueAt: due.dueAt,
      dueKind: due.dueAt ? deadline.dueKind : "on",
      allDay: due.allDay,
    };
    if (deadline.inferred) {
      suggestion.dueSuggested = true;
      suggestion.dueWhy = deadline.why;
    }
  };

  if (parsed.decision === "task" && parsed.task) {
    const { task } = parsed;
    const project = projects.find((p) => p.name.toLowerCase() === task.projectName?.toLowerCase());
    offerTask(
      task.summary,
      { dueAtLocal: task.dueAtLocal, basis: task.deadlineBasis, why: task.deadlineWhy, dueKind: task.dueKind },
      { title: task.title, priority: task.priority, projectId: project?.id ?? null, tags: task.tags },
    );
  } else if (parsed.decision === "note" && parsed.note) {
    suggestion.action = "note";
    suggestion.note = { ...parsed.note, content: parsed.note.content || item.content };
  } else if (parsed.decision === "update" && parsed.update) {
    // The same lists the prompt showed the model: personal and joint.
    const target = findUpdateTarget(parsed.update.taskTitle, [
      ...tasksRepo.list({ view: "all" }),
      ...tasksRepo.list({ space: "joint" }),
    ]);

    if (target) {
      const changes: string[] = [];
      /** what the task said before, for its notes: nobody is asked first */
      const was: string[] = [];
      const patch: TaskPatch = {};
      if (parsed.update.dueAtLocal) {
        const due = parseLocalDue(parsed.update.dueAtLocal, tz);
        // The day alone says nothing new about a task already timed that day.
        const sameDay =
          due.dueAt && target.dueAt && localDateKey(due.dueAt, tz) === localDateKey(target.dueAt, tz);
        if (due.dueAt && due.dueAt !== target.dueAt && !(due.allDay && sameDay)) {
          patch.dueAt = due.dueAt;
          patch.allDay = due.allDay;
          changes.push(`due ${describeDue(due.dueAt, due.allDay, tz)}`);
          if (target.dueAt) was.push(`due ${exactDue(target.dueAt, target.allDay, tz)}`);
        }
      }
      if (parsed.update.priority !== null && parsed.update.priority !== target.priority) {
        patch.priority = parsed.update.priority;
        changes.push(`priority ${PRIORITY_META[parsed.update.priority].short}`);
        was.push(target.priority ? `priority ${PRIORITY_META[target.priority].short}` : "no priority");
      }

      if (target.space === "joint" || (unsureHour && patch.dueAt && !patch.allDay)) {
        // The partner reads the shared list too, so news from the owner's own
        // mail or texts never lands there unseen: nothing is applied and no
        // summary is copied. The card names the task and the change instead.
        suggestion.action = "task";
        suggestion.reason =
          `News for ${target.space === "joint" ? "the shared task " : ""}“${target.title.slice(0, 40)}”${changes.length ? ` — ${changes.join(", ")}` : ""}`.slice(0, 90);
      } else {
        if (was.length || parsed.update.note) {
          const said = [was.length ? `was ${was.join(", ")}.` : "", parsed.update.note].filter(Boolean).join(" ");
          patch.notes = appendUpdateNote(target.notes, said, todayKey);
          if (changes.length === 0) changes.push("added a note");
        }
        if (Object.keys(patch).length > 0) tasksRepo.update(target.id, patch);

        suggestion.updatedTaskTitle = target.title;
        suggestion.reason = `Updated “${target.title}”${changes.length ? ` — ${changes.join(", ")}` : ""}`.slice(0, 90);
        inboxRepo.setSuggestion(id, suggestion);
        inboxRepo.resolve(id, "resolved", target.id);
        return inboxRepo.get(id) ?? { ...item, suggestion };
      }
    } else {
      // Couldn't match the task the model named. Keep the item in front of the
      // user as a task to add: a "nothing to do" verdict would lose news about
      // something they are tracking.
      suggestion.reason = parsed.update.taskTitle
        ? `Mentions “${parsed.update.taskTitle.slice(0, 50)}” but no open task matches`
        : "News about a task, but no open task matches";
      offerTask(
        parsed.update.note,
        {
          dueAtLocal: parsed.update.dueAtLocal,
          basis: parsed.update.dueAtLocal ? "stated" : "inferred",
          why: "",
          dueKind: "on",
        },
        {
          title: (parsed.update.taskTitle || item.content).slice(0, 80),
          priority: settlePriority(parsed.update.priority),
          projectId: null,
          tags: [],
        },
      );
    }
  } else if (parsed.decision === "handled") {
    // Without a line that shows it, or once the user has brought the item
    // back, it stays in front of them with the reason on its card.
    const proof = item.settledAt ? null : citedEvidence(parsed.handledBy, evidence.shown, item.receivedAt);
    if (proof) Object.assign(suggestion, asHandled(parsed.reason, proof));
  } else {
    // dismiss / duplicate
    if (parsed.decision === "duplicate" && parsed.duplicateOf) {
      suggestion.duplicateOfTitle = parsed.duplicateOf;
      if (!suggestion.reason) suggestion.reason = `Already tracked: ${parsed.duplicateOf}`;
    }
    // Mail goes to History by itself, except what the user brought back from
    // there: that waits for them, with the reason on its card.
    if (item.source === "gmail" && !item.settledAt) suggestion.autoDismissed = true;
  }

  inboxRepo.setSuggestion(id, suggestion);
  if (suggestion.autoDismissed) inboxRepo.resolve(id, "dismissed");
  return inboxRepo.get(id) ?? { ...item, suggestion };
}

/** How long an item may wait in the inbox before it is cleared away. */
export const INBOX_EXPIRY_DAYS = 7;

/**
 * Clears inbox items that have waited a week without being acted on. They
 * move to History, marked as expired, where Restore brings them back for
 * another week. Nothing is learned from this: it says nothing about whether
 * triage was right. Returns how many it cleared.
 */
export function expireStaleInbox(now: Date = new Date(), days = INBOX_EXPIRY_DAYS): number {
  const stale = inboxRepo.waitingSince(new Date(now.getTime() - days * 86_400_000).toISOString());
  for (const item of stale) {
    inboxRepo.setSuggestion(item.id, {
      ...(item.suggestion ?? { action: "ignore", reason: "" }),
      expired: true,
    });
    inboxRepo.resolve(item.id, "dismissed");
  }
  return stale.length;
}
