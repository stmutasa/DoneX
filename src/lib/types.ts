/**
 * DoneX shared domain types & API contracts.
 *
 * This file is the single source of truth for shapes crossing module
 * boundaries (DB ⇄ AI ⇄ scheduler ⇄ UI). Server-only code lives elsewhere;
 * this file must stay importable from client components (no Node imports).
 */

// ── Core domain ────────────────────────────────────────────────────────────

export type Priority = 0 | 1 | 2 | 3; // 0 none · 1 low · 2 medium · 3 high

export type TaskStatus = "open" | "done";

/** Which list a task lives on: yours, or the one shared with your partner. */
export type TaskSpace = "personal" | "joint";

/** Who a signed-in session belongs to. */
export type SessionRole = "owner" | "partner";

export interface RecurrenceRule {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  /** every N units, default 1 */
  interval?: number;
  /** for weekly: 0=Sun … 6=Sat */
  byWeekday?: number[];
  /** for monthly: 1–31 (clamped to month length) */
  byMonthDay?: number;
  /** The day ("YYYY-MM-DD") this occurrence was moved off by hand; only tasksRepo.update sets it. */
  movedFrom?: string;
}

export interface TaskLocation {
  name: string;
  address: string;
  lat: number;
  lng: number;
}

export interface Task {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  space: TaskSpace;
  /** who created it — meaningful on the joint list */
  createdBy: SessionRole;
  /** joint list: whose job this is, or null when it belongs to neither */
  assignedTo: SessionRole | null;
  /** who tagged it; absent on tasks tagged before this was recorded */
  assignedBy?: SessionRole | null;
  priority: Priority;
  /** ISO datetime (UTC) or null. If allDay, time component is 00:00 local encoded at creation. */
  dueAt: string | null;
  /** "on" = happens on that date · "by" = deadline, doable any day before */
  dueKind: "on" | "by";
  allDay: boolean;
  projectId: string | null;
  tags: string[];
  /** parent task id → this is a subtask */
  parentId: string | null;
  recurrence: RecurrenceRule | null;
  location: TaskLocation | null;
  sort: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** populated on list reads */
  subtasks?: Task[];
}

export interface TaskDraft {
  title: string;
  notes?: string;
  space?: TaskSpace;
  assignedTo?: SessionRole | null;
  priority?: Priority;
  dueAt?: string | null;
  dueKind?: "on" | "by";
  allDay?: boolean;
  projectId?: string | null;
  tags?: string[];
  parentId?: string | null;
  recurrence?: RecurrenceRule | null;
  location?: TaskLocation | null;
}

export type TaskPatch = Partial<TaskDraft> & { sort?: number };

export interface TaskListFilter {
  view?: "today" | "upcoming" | "anytime" | "all";
  projectId?: string;
  tag?: string;
  q?: string;
  includeDone?: boolean;
  /** hide anything filed under a project — project work lives on its own tab */
  excludeProjects?: boolean;
  /** which list; repo defaults to "personal" so joint tasks never leak in */
  space?: TaskSpace;
}

export interface Project {
  id: string;
  name: string;
  color: string; // hex
  icon: string; // single emoji
  sort: number;
  archived: boolean;
  createdAt: string;
  /** populated on list reads */
  openCount?: number;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface Note {
  id: string;
  title: string;
  kind: "note" | "checklist";
  /** markdown-ish body for kind=note */
  content: string;
  /** for kind=checklist */
  items: ChecklistItem[];
  color: string | null; // token name: null|"amber"|"coral"|"sage"|"sky"|"violet"|"sand"
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export type InboxSource = "sms" | "gmail" | "quick";
export type InboxStatus = "new" | "resolved" | "dismissed";

export interface InboxSuggestion {
  action: "task" | "note" | "ignore";
  /** short explanation shown to the user */
  reason: string;
  /** open task the AI judged already covers this item */
  duplicateOfTitle?: string;
  /** open task triage updated with new info from this item */
  updatedTaskTitle?: string;
  /** triage resolved this item itself instead of waiting on the user */
  autoDismissed?: boolean;
  /** dropped because something since has taken care of it; `reason` says what */
  handled?: boolean;
  /** cleared because it sat in the inbox for a week without being acted on */
  expired?: boolean;
  task?: TaskDraft;
  /** the task's deadline was worked out, not named by the sender */
  dueSuggested?: boolean;
  /** why that deadline, when it was worked out */
  dueWhy?: string;
  note?: { title: string; content: string };
}

export interface InboxItem {
  id: string;
  source: InboxSource;
  /** e.g. gmail message id or sms sender — used for dedupe */
  externalId: string | null;
  fromLabel: string;
  content: string;
  receivedAt: string;
  status: InboxStatus;
  suggestion: InboxSuggestion | null;
  resolvedTaskId: string | null;
  /** when it last left the inbox; a waiting item that has one was brought back */
  settledAt: string | null;
  createdAt: string;
}

// ── Briefing / review ──────────────────────────────────────────────────────

export interface Briefing {
  dateLocal: string;
  greeting: string;
  /** 2–4 sentence narrative for the morning */
  narrative: string;
  /** ids of the 1–3 tasks the AI suggests focusing on */
  focusTaskIds: string[];
  generatedAt: string;
}

export interface WeeklyReview {
  weekKey: string; // YYYY-Www (ISO week)
  completedCount: number;
  createdCount: number;
  streak: number;
  bestDay: string | null;
  narrative: string;
  suggestions: string[];
  generatedAt: string;
}

export interface StatsSummary {
  today: { done: number; open: number };
  streakDays: number;
  /** last 7 days, oldest first */
  week: { dateLocal: string; done: number }[];
  totalOpen: number;
  overdue: number;
  /** inbox items still waiting, for the badge on the Inbox tab */
  inboxNew: number;
}

// ── Chat / assistant ───────────────────────────────────────────────────────

export type ChatRole = "user" | "assistant";

export interface ToolActivity {
  label: string; // human friendly, e.g. "Added task “Buy milk”"
  ok: boolean;
}

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  role: ChatRole;
  text: string;
  /** tool actions performed while producing an assistant message */
  activity: ToolActivity[];
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** Server-sent events emitted by POST /api/chat */
export type ChatStreamEvent =
  /** first event of a turn: what to send POST /api/chat/stop, and the
   *  conversation the turn is saved in, known before anything can fail */
  | { type: "meta"; turnId: string; conversationId: string }
  | { type: "token"; text: string }
  | { type: "tool"; label: string; status: "start" | "ok" | "error" }
  | {
      type: "done";
      messageId: string;
      conversationId: string;
      /** full final text — clients use this for TTS in voice mode */
      text: string;
      activity: ToolActivity[];
    }
  | {
      type: "error";
      message: string;
      /** the conversation the failed turn was saved in, so a retry joins it */
      conversationId?: string;
    };

// ── Settings ───────────────────────────────────────────────────────────────

export type AIProviderKind = "openai" | "anthropic" | "gemini" | "custom";

export interface AISettings {
  provider: AIProviderKind;
  /** model id for the active provider; empty string = auto-pick newest */
  model: string;
  /** What you last chose on each provider, so switching away and back keeps
   *  your pick instead of silently handing the work to the newest model. */
  openaiModel: string;
  anthropicModel: string;
  geminiModel: string;
  /** OpenAI-compatible endpoint for "custom" (e.g. OpenRouter, local) */
  customBaseUrl: string;
  customModel: string;
  /** provider to use when the active one errors; "" = no failover */
  fallbackProvider: "" | AIProviderKind;
  /** the model failover actually reaches for — resolved, not chosen */
  fallbackModel: string;
  /** the model you picked for the backup; "" = follow that provider's newest */
  fallbackModelPinned: string;
}

/** Recorded whenever a call had to fall back, so it is never silent. */
export interface AiFallbackEvent {
  at: string;
  from: AIProviderKind;
  to: AIProviderKind;
  model: string;
  /** what the primary provider said */
  reason: string;
}

export interface VoiceSettings {
  voiceURI: string; // "" = system default
  rate: number; // 0.5–2, default 1
  autoListen: boolean; // hands-free loop after assistant speaks
}

/**
 * Corners of the app you can switch off. Everything here is a whole surface
 * with its own page — turning one off hides its way in and closes the page,
 * and turning it back on restores it exactly as it was. Nothing is deleted.
 */
export interface FeatureSettings {
  /** the chat page */
  assistant: boolean;
  /** the what's-near-me page */
  nearby: boolean;
  /** the hands-free voice page */
  walkMode: boolean;
}

export interface NotificationSettings {
  remindersEnabled: boolean;
  briefingEnabled: boolean;
  briefingTime: string; // "07:00" local
  weeklyReviewEnabled: boolean;
  weeklyDay: number; // 0=Sun … 6=Sat
  weeklyTime: string; // "18:00"
  /** bedtime window during which Gmail is never checked */
  quietHoursEnabled: boolean;
  quietStart: string; // "22:00" local
  quietEnd: string; // "06:00" local (may wrap past midnight)
}

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  gmailScanEnabled: boolean;
  /** Gmail search override; empty uses the built-in default */
  gmailQuery: string;
  /** Google Maps Platform key (Places API) for task locations */
  mapsApiKey: string;
}

/** Most recent coordinates any signed-in client reported. */
export interface LastLocation {
  lat: number;
  lng: number;
  at: string; // ISO
}

/** The shared list: a second PIN that opens ONLY the joint tab. */
export interface JointSettings {
  /** "" = joint list not set up */
  partnerPinHash: string;
  ownerName: string;
  partnerName: string;
  /** ICS feed for the owner's calendar ("" = use the Google connection) */
  ownerIcsUrl: string;
  /** ICS feed for the partner's calendar */
  partnerIcsUrl: string;
  /** their Google calendar id (usually their address) when it is shared with the
   *  owner's Google account — read through the owner's existing connection */
  partnerGoogleId: string;
  /** each person's color on shared surfaces — a JointColorId (see jointColors.ts) */
  ownerColor: string;
  partnerColor: string;
  /** morning digest of the shared list — each person has their own time */
  ownerDigestEnabled: boolean;
  ownerDigestTime: string; // "07:00" local
  partnerDigestEnabled: boolean;
  partnerDigestTime: string; // "10:00" local
  /** Sunday-evening look at the week to come — again, one time each */
  ownerWeekAheadEnabled: boolean;
  ownerWeekAheadTime: string; // "18:00" local, Sundays
  partnerWeekAheadEnabled: boolean;
  partnerWeekAheadTime: string; // "18:00" local, Sundays
  /** one gentle reminder when work tagged for the other person goes past due */
  nudgeEnabled: boolean;
  nudgeTime: string; // "18:00" local, checked once a day
}

/** GET /api/auth/me: who is signed in, and what the app looks like for them. */
export interface Me {
  role: SessionRole;
  ownerName: string;
  partnerName: string;
  ownerColor: string;
  partnerColor: string;
  /** settings.tz: all-day dates are midnight here */
  tz: string;
  /** what is switched off is hidden, and its page sends you back to Today */
  features: FeatureSettings;
  /** the other person's, so the app promises them an alert only when one can arrive */
  theirAlerts: AlertState;
  /** both PINs are the same: only the owner can fix that, so only they hear of it */
  pinCollision: boolean;
}

/** Whether alerts can reach someone, as far as the server can tell. */
export interface AlertState {
  /** a device is signed up */
  on: boolean;
  /** why the last alert reached none of their devices, "" when one did */
  missed: string;
}

export interface AppSettings {
  pinHash: string; // "" until setup
  tz: string; // IANA, e.g. "America/New_York"
  ai: AISettings;
  voice: VoiceSettings;
  features: FeatureSettings;
  notifications: NotificationSettings;
  google: GoogleSettings;
  joint: JointSettings;
  ingestToken: string;
  /** secret for the read-only task feed ("" = no link exists) */
  shareToken: string;
  /** master switch for the SMS webhook — off rejects every forwarded text */
  smsCaptureEnabled: boolean;
  vapid: { publicKey: string; privateKey: string } | null;
  lastLocation: LastLocation | null;
  onboardedAt: string | null;
}

/** GET /api/settings — secrets replaced by presence markers */
export interface MaskedSettings
  extends Omit<AppSettings, "pinHash" | "ai" | "google" | "vapid" | "joint"> {
  hasPin: boolean;
  joint: Omit<JointSettings, "partnerPinHash" | "ownerIcsUrl" | "partnerIcsUrl"> & {
    partnerPinSet: boolean;
    ownerIcsSet: boolean;
    partnerIcsSet: boolean;
  };
  ai: AISettings & {
    openaiKey: SecretMark;
    anthropicKey: SecretMark;
    geminiKey: SecretMark;
    customKey: SecretMark;
  };
  google: Omit<GoogleSettings, "clientSecret" | "mapsApiKey"> & {
    clientSecret: SecretMark;
    mapsApiKey: SecretMark;
  };
  /** most recent automatic failover, or null if it has never happened */
  aiFallback: AiFallbackEvent | null;
}

export interface SecretMark {
  set: boolean;
  last4: string;
  /** the environment variable an AI key is read from */
  envVar?: string;
}

// ── Google integration ─────────────────────────────────────────────────────

/**
 * One calendar event, the same shape from every feed. Timed events carry UTC
 * (Z-form) instants; all-day events carry bare "YYYY-MM-DD" dates with an
 * exclusive end, which belong to that calendar day wherever they are viewed.
 */
export interface CalendarEvent {
  id: string;
  title: string;
  start: string; // ISO
  end: string; // ISO
  allDay: boolean;
  location: string | null;
  /** IANA zone the event ends in, when the calendar names one (a flight's arrival) */
  endTimeZone?: string;
}

export interface GmailScanState {
  /** ISO timestamp of the last attempt, null if never run */
  at: string | null;
  /** messages the search returned (before dedupe) */
  matched: number;
  created: number;
  /** the search that ran, so a fruitless one is visible */
  query: string;
  /** provider message when the last attempt failed */
  error: string | null;
}

export interface GoogleStatus {
  configured: boolean; // client id+secret present
  connected: boolean;
  /** Google ended the connection, and nobody has reconnected since */
  expired: boolean;
  email: string | null;
  scopes: string[];
  /** so silent background scan failures are visible in Settings */
  gmailScan: GmailScanState;
}

// ── Triage feedback (the self-tuning loop) ─────────────────────────────────

export type TriageFeedbackKind = "dismiss_because" | "should_have_kept";

export interface TriageFeedback {
  id: string;
  kind: TriageFeedbackKind;
  /** the user's own words */
  reason: string;
  /** snippet of the item the lesson was about */
  content: string;
  fromLabel: string;
  source: InboxSource;
  createdAt: string;
}

// ── Places / nearby / logbook ──────────────────────────────────────────────

export interface PlaceResult {
  name: string;
  address: string;
  lat: number;
  lng: number;
}

/** GET /api/nearby response entry */
export interface NearbyTask {
  task: Task;
  distanceKm: number;
}

/** GET /api/logbook response entry */
export interface LogbookDay {
  dateLocal: string;
  /** `id` names the completion itself, so one entry can be taken back out */
  entries: { id: string; taskId: string; title: string; completedAt: string }[];
}

// ── Model registry ─────────────────────────────────────────────────────────

export interface ModelInfo {
  id: string;
  label: string;
}

// ── Misc API shapes ────────────────────────────────────────────────────────

export interface ApiError {
  error: string;
}

export const NOTE_COLORS = ["amber", "coral", "sage", "sky", "violet", "sand"] as const;

export const PRIORITY_META: Record<Priority, { label: string; short: string }> = {
  0: { label: "No priority", short: "—" },
  1: { label: "Low", short: "P3" },
  2: { label: "Medium", short: "P2" },
  3: { label: "High", short: "P1" },
};
