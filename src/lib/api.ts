/**
 * Typed browser client for the DoneX API + SWR key builders.
 * Every failure surfaces as an ApiError carrying the server's {error} message.
 */
import type {
  AISettings,
  Briefing,
  ChatStreamEvent,
  Conversation,
  GoogleSettings,
  InboxItem,
  MaskedSettings,
  NearbyTask,
  PlaceResult,
  Note,
  NotificationSettings,
  Project,
  SessionRole,
  Task,
  TaskSpace,
  TaskDraft,
  TaskListFilter,
  TaskPatch,
  ToolActivity,
  VoiceSettings,
  FeatureSettings,
  WeeklyReview,
} from "@/lib/types";

import {
  FROM_CACHE_HEADER,
  applyOutboxOverlay,
  classifyRequest,
  enqueueFailedRequest,
  forgetSessionRole,
  noteAppZone,
  noteCachedSessionRole,
  noteSessionRole,
  readQuick,
  settleWrite,
} from "@/lib/offline";
import { OP_HEADER, newId } from "@/lib/utils";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "" || v === false) continue;
    sp.set(k, v === true ? "1" : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

const REQUEST_TIMEOUT_MS = 20_000;
/** For endpoints that do real work (Gmail scans, AI triage batches). */
const SLOW_TIMEOUT_MS = 150_000;
/** The model writes these while the page waits, and giving up early would have
 *  "Try again" pay for the answer twice. */
const WRITTEN_BY_AI = "/api/assistant/";

/** Combine a caller signal (if any) with a hard timeout, so a stalled mobile
 *  connection can never leave a request — and the UI waiting on it — hanging
 *  forever. */
function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

type RequestInitEx = RequestInit & { timeoutMs?: number };

const ME_URL = "/api/auth/me";

/** The outbox replays queued changes only under the role that made them, so
 *  it hears what every answer about the session says. A copy the service
 *  worker kept from earlier (`live` false) only tags new offline ops. Resolves
 *  once any purge of the last person's cached reads is done, ~2s at most. */
function noteSessionFrom(data: unknown, live: boolean): Promise<void> {
  const d = data && typeof data === "object" ? (data as { role?: unknown; tz?: unknown }) : {};
  if (typeof d.tz === "string") noteAppZone(d.tz);
  if (d.role !== "owner" && d.role !== "partner") return Promise.resolve();
  if (!live) {
    noteCachedSessionRole(d.role);
    return Promise.resolve();
  }
  return Promise.race([
    noteSessionRole(d.role),
    new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
  ]);
}

async function request<T>(url: string, init?: RequestInitEx): Promise<T> {
  const hasBody = init?.body !== undefined;
  const { timeoutMs, ...rest } = init ?? {};
  const method = (rest.method ?? "GET").toUpperCase();
  let bodyStr = typeof rest.body === "string" ? rest.body : undefined;
  const opId = classifyRequest(method, url) ? newId() : undefined;

  /** The outbox takes task writes; anything else needs the connection now. */
  const queueWrite = async (sent: boolean): Promise<T> => {
    const read = url === "/api/tasks" ? await readQuick(bodyStr) : undefined;
    const queued = enqueueFailedRequest(method, url, bodyStr, { sent, read, opId });
    if (queued !== null) return queued as T;
    throw new ApiError("You’re offline — this change needs a connection", 0);
  };

  if (method !== "GET") {
    const settled = settleWrite(method, url, bodyStr);
    url = settled.url;
    if (settled.body !== bodyStr) rest.body = bodyStr = settled.body;
    // Known-offline mutations don't wait for a doomed fetch — straight to the
    // outbox (tasks) or a clear error (everything else). So does a change that
    // has to wait behind queued ones.
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (offline || settled.wait) return queueWrite(false);
  }

  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      credentials: "same-origin",
      ...rest,
      signal: withTimeout(
        rest.signal ?? undefined,
        timeoutMs ?? (url.startsWith(WRITTEN_BY_AI) ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      ),
      headers: {
        ...(hasBody ? { "content-type": "application/json" } : {}),
        ...(opId ? { [OP_HEADER]: opId } : {}),
        ...(rest.headers ?? {}),
      },
    });
    text = await res.text();
  } catch (err) {
    // No answer. The server may have it all the same, and makes it only once
    // however often the outbox sends it.
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    if (method !== "GET" && (!timedOut || classifyRequest(method, url))) return queueWrite(true);
    if (timedOut) throw new ApiError("Request timed out — check your connection and try again", 0);
    // Not an ApiError: those are the server's own answers.
    throw rest.signal?.aborted ? err : new Error("No connection. Try again in a moment.", { cause: err });
  }

  // The host answers for the app while a new version starts: the write waits.
  if (res.status >= 502 && res.status <= 504 && classifyRequest(method, url)) return queueWrite(true);

  if (!res.ok) {
    let message = `Something went wrong (${res.status})`;
    try {
      const { error } = JSON.parse(text) as { error?: unknown };
      if (typeof error === "string") message = error;
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 401 && (url === ME_URL || !url.startsWith("/api/auth/"))) forgetSessionRole();
    if (res.status === 401 && typeof window !== "undefined" && !url.startsWith("/api/auth/")) {
      const path = window.location.pathname;
      if (path !== "/login" && path !== "/setup") window.location.href = "/login";
    }
    throw new ApiError(message, res.status);
  }

  if (!text) return undefined as T;
  const data = JSON.parse(text) as T;
  if (method === "GET" && url === ME_URL) void noteSessionFrom(data, !res.headers.get(FROM_CACHE_HEADER));
  return data;
}

/** Generic SWR fetcher: `useSWR<{tasks: Task[]}>(keys.tasks(f), fetcher)`.
 *  Queued offline changes are layered onto every read, so lists served from
 *  the service-worker cache still reflect what you did while offline. */
export const fetcher = <T,>(url: string): Promise<T> =>
  request<T>(url).then((data) => applyOutboxOverlay(url, data));

// ── SWR keys ──────────────────────────────────────────────────────────────

export const keys = {
  tasks: (filter: TaskListFilter = {}) =>
    `/api/tasks${query({
      view: filter.view,
      projectId: filter.projectId,
      tag: filter.tag,
      q: filter.q,
      includeDone: filter.includeDone,
      excludeProjects: filter.excludeProjects,
      space: filter.space,
    })}`,
  tags: () => "/api/tags",
  /** Archived ones included, on every screen: one copy serves them all, offline too. */
  projects: () => "/api/projects?includeArchived=1",
  notes: (archived = false) => `/api/notes${query({ archived })}`,
  logbook: (days: number) => `/api/logbook${query({ days })}`,
  inbox: () => "/api/inbox",
  conversations: () => "/api/chat/conversations",
  history: (conversationId?: string | null) =>
    `/api/chat/history${query({ conversationId: conversationId ?? undefined })}`,
  // `offset` is awayOffset's: taken as given, so the sign-in page needs no date code.
  briefing: (offset?: number, refresh?: boolean) => `/api/assistant/briefing${query({ refresh, offset })}`,
  review: (refresh?: boolean) => `/api/assistant/review${query({ refresh })}`,
  stats: () => "/api/stats",
  settings: () => "/api/settings",
  me: () => ME_URL,
  models: (provider: AISettings["provider"]) => `/api/settings/models${query({ provider })}`,
  googleStatus: () => "/api/google/status",
  calendarToday: (offset?: number) => `/api/calendar/today${query({ offset })}`,
  vapid: () => "/api/push/vapid",
} as const;

/** Matcher for `mutate(...)` bulk revalidation. */
export const matchKey =
  (...prefixes: string[]) =>
  (key: unknown): boolean =>
    typeof key === "string" && prefixes.some((p) => key.startsWith(p));

// ── Auth ──────────────────────────────────────────────────────────────────

export const authApi = {
  setup: (pin: string, tz: string) =>
    request<{ ok: true }>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify({ pin, tz }),
    }),
  login: (pin: string) =>
    request<{ ok: true; role: "owner" | "partner" }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ pin }),
    }).then(async (res) => {
      // A different person signing in drops the last one's cached reads;
      // wait for that, as LoginForm navigates away as soon as this resolves.
      await noteSessionFrom(res, true);
      return res;
    }),
  logout: () =>
    request<{ ok: true }>("/api/auth/logout", { method: "POST" }).then((res) => {
      forgetSessionRole();
      return res;
    }),
  changePin: (pin: string) =>
    request<{ ok: true }>("/api/auth/change-pin", {
      method: "POST",
      body: JSON.stringify({ pin }),
    }),
  setPartnerPin: (pin: string | null) =>
    request<{ ok: true; enabled: boolean }>("/api/settings/partner-pin", {
      method: "POST",
      body: JSON.stringify({ pin }),
    }),
};

// ── Tasks ─────────────────────────────────────────────────────────────────

export type TaskCreateInput =
  | TaskDraft
  | {
      quick: string;
      /** the zone a time in `quick` is on; home's when left out */
      tz?: string;
      projectId?: string | null;
      space?: TaskSpace;
      assignedTo?: SessionRole | null;
    };

export const tasksApi = {
  create: (input: TaskCreateInput) =>
    request<{ task: Task }>("/api/tasks", {
      method: "POST",
      // Named here, so that sending it again can't add it twice.
      body: JSON.stringify({ id: newId(), ...input }),
    }),
  update: (id: string, patch: TaskPatch) =>
    request<{ task: Task }>(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  remove: (id: string) => request<{ ok: true }>(`/api/tasks/${id}`, { method: "DELETE" }),
  /** `expectedDueAt` is the due the caller was looking at: a repeat whose
   *  due has moved on since (another device ticked it) is left alone. */
  complete: (id: string, done: boolean, expectedDueAt?: string | null) =>
    request<{ task: Task; recurred: boolean; changed: boolean }>(`/api/tasks/${id}/complete`, {
      method: "POST",
      body: JSON.stringify(expectedDueAt !== undefined ? { done, expectedDueAt } : { done }),
    }),
};

// ── Projects ──────────────────────────────────────────────────────────────

export const projectsApi = {
  create: (input: { name: string; color?: string; icon?: string }) =>
    request<{ project: Project }>("/api/projects", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  update: (id: string, patch: Partial<Pick<Project, "name" | "color" | "icon" | "archived" | "sort">>) =>
    request<{ project: Project }>(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  remove: (id: string) => request<{ ok: true }>(`/api/projects/${id}`, { method: "DELETE" }),
  breakdown: (id: string, text: string) =>
    request<{ drafts: TaskDraft[] }>(`/api/projects/${id}/breakdown`, {
      method: "POST",
      body: JSON.stringify({ text }),
      timeoutMs: SLOW_TIMEOUT_MS,
    }),
};

// ── Notes ─────────────────────────────────────────────────────────────────

export const notesApi = {
  create: (input: Partial<Note>) =>
    request<{ note: Note }>("/api/notes", { method: "POST", body: JSON.stringify(input) }),
  update: (id: string, patch: Partial<Note>) =>
    request<{ note: Note }>(`/api/notes/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  /** One item only, so ticks made in a row can't undo each other. */
  tick: (id: string, item: { id: string; done: boolean }) =>
    request<{ note: Note }>(`/api/notes/${id}`, { method: "PATCH", body: JSON.stringify({ tick: item }) }),
  remove: (id: string) => request<{ ok: true }>(`/api/notes/${id}`, { method: "DELETE" }),
};

// ── Inbox ─────────────────────────────────────────────────────────────────

export interface InboxResolvePayload {
  action: "task" | "note" | "dismiss";
  task?: TaskDraft;
  note?: { title: string; content: string };
  /** dismiss only — recorded as a triage lesson */
  reason?: string;
}

export const inboxApi = {
  capture: (content: string) =>
    request<{ item: InboxItem }>("/api/inbox", {
      method: "POST",
      body: JSON.stringify({ content, source: "quick" }),
    }),
  resolve: (id: string, payload: InboxResolvePayload) =>
    request<{ ok: true; taskId?: string; learned?: boolean }>(`/api/inbox/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  restore: (id: string, reason?: string) =>
    request<{ ok: true; learned: boolean }>(`/api/inbox/${id}/restore`, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  removeLesson: (id: string) =>
    request<{ ok: true }>("/api/inbox/feedback", {
      method: "DELETE",
      body: JSON.stringify({ id }),
    }),
  triage: (id?: string) =>
    request<{
      /** the item, when only one was asked for */
      items?: InboxItem[];
      kept?: number;
      dismissed?: number;
      updated?: number;
      /** taken care of since they arrived */
      handled?: number;
      failed?: number;
      failure?: string;
    }>(
      "/api/inbox/triage",
      {
        method: "POST",
        body: JSON.stringify(id ? { id } : {}),
        timeoutMs: SLOW_TIMEOUT_MS,
      },
    ),
};

// ── Assistant ─────────────────────────────────────────────────────────────

export const assistantApi = {
  briefing: (offset?: number, refresh = false) =>
    request<{ briefing: Briefing }>(keys.briefing(offset, refresh)),
  review: (refresh = false) => request<{ review: WeeklyReview }>(keys.review(refresh)),
};

export const chatApi = {
  newConversation: () =>
    request<{ conversation: Conversation }>("/api/chat/conversations", { method: "POST" }),
  /** The Stop button: end a turn early (closing the stream alone never does). */
  stop: (turnId: string) =>
    request<{ stopped: boolean }>("/api/chat/stop", {
      method: "POST",
      body: JSON.stringify({ turnId }),
    }),
};

// ── Chat streaming (SSE) ──────────────────────────────────────────────────

export interface ChatStreamBody {
  conversationId?: string | null;
  message: string;
  mode: "chat" | "voice";
  location?: { lat: number; lng: number } | null;
}

export interface ChatStreamDone {
  messageId: string;
  conversationId: string;
  text: string;
  activity: ToolActivity[];
}

export interface ChatStreamCallbacks {
  /** first, before any reply: the turn's id (for Stop) and its conversation */
  onMeta?: (meta: { turnId: string; conversationId: string }) => void;
  onToken?: (text: string) => void;
  onTool?: (label: string, status: "start" | "ok" | "error") => void;
  onDone?: (payload: ChatStreamDone) => void;
  onError?: (message: string, conversationId?: string) => void;
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException ? err.name === "AbortError" : false;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Connection lost";
}

/**
 * POST /api/chat and stream ChatStreamEvents.
 * Resolves when the stream ends (or is aborted); never throws.
 */
export async function postChatStream(
  body: ChatStreamBody,
  callbacks: ChatStreamCallbacks = {},
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (!isAbort(err)) callbacks.onError?.(messageOf(err));
    return;
  }

  if (!res.ok || !res.body) {
    let message = `Assistant unavailable (${res.status})`;
    try {
      const data: unknown = await res.json();
      if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
        message = (data as { error: string }).error;
      }
    } catch {
      /* ignore */
    }
    callbacks.onError?.(message);
    return;
  }

  const dispatch = (raw: string) => {
    const payload = raw
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!payload || payload === "[DONE]") return;
    let event: ChatStreamEvent;
    try {
      event = JSON.parse(payload) as ChatStreamEvent;
    } catch {
      return;
    }
    switch (event.type) {
      case "meta":
        callbacks.onMeta?.({ turnId: event.turnId, conversationId: event.conversationId });
        break;
      case "token":
        callbacks.onToken?.(event.text);
        break;
      case "tool":
        callbacks.onTool?.(event.label, event.status);
        break;
      case "done":
        callbacks.onDone?.({
          messageId: event.messageId,
          conversationId: event.conversationId,
          text: event.text,
          activity: event.activity,
        });
        break;
      case "error":
        callbacks.onError?.(event.message, event.conversationId);
        break;
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let idx = buffer.indexOf("\n\n");
      while (idx !== -1) {
        dispatch(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
        idx = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) dispatch(buffer);
  } catch (err) {
    if (!isAbort(err)) callbacks.onError?.(messageOf(err));
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  }
}

// ── Stats / settings / data ───────────────────────────────────────────────

export type SettingsPatch = {
  tz?: string;
  ai?: Partial<AISettings>;
  voice?: Partial<VoiceSettings>;
  features?: Partial<FeatureSettings>;
  notifications?: Partial<NotificationSettings>;
  google?: Partial<GoogleSettings>;
  smsCaptureEnabled?: boolean;
  joint?: {
    ownerName?: string;
    partnerName?: string;
    ownerIcsUrl?: string;
    partnerIcsUrl?: string;
    ownerColor?: string;
    partnerColor?: string;
    partnerGoogleId?: string;
    ownerDigestEnabled?: boolean;
    ownerDigestTime?: string;
    partnerDigestEnabled?: boolean;
    partnerDigestTime?: string;
    ownerWeekAheadEnabled?: boolean;
    ownerWeekAheadTime?: string;
    partnerWeekAheadEnabled?: boolean;
    partnerWeekAheadTime?: string;
    nudgeEnabled?: boolean;
    nudgeTime?: string;
  };
};

export interface CalendarTestResult {
  ok: boolean;
  message: string;
  count: number;
  source: "ics" | "google-shared" | "google-own" | "none";
}

export interface WeekAheadState {
  role: "owner" | "partner";
  enabled: boolean;
  time: string;
  last: { text: string; weekOf: string; at: string } | null;
}

export interface SaveModelsResult {
  saved: {
    provider: string;
    model: string;
    fallbackProvider: string;
    fallbackModel: string;
    fallbackAuto: boolean;
  };
  primary: { ok: boolean; message: string } | null;
  backup: { ok: boolean; message: string } | null;
  note: string | null;
}

export const jointApi = {
  /** Build and push your own digest right now, to check it works. */
  testDigest: () =>
    request<{ ok: true; sent: number; digest: string; message: string }>(
      "/api/joint/digest/test",
      { method: "POST", timeoutMs: 60_000 },
    ),
  /** Your own digest schedule; the server decides whose from the session. */
  setDigest: (patch: { enabled?: boolean; time?: string }) =>
    request<{ role: "owner" | "partner"; enabled: boolean; time: string }>(
      "/api/joint/digest",
      { method: "PATCH", body: JSON.stringify(patch) },
    ),
  /** Your own Sunday week-ahead schedule; the server decides whose. */
  setWeekAhead: (patch: { enabled?: boolean; time?: string }) =>
    request<WeekAheadState>("/api/joint/weekahead", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  /** Build and push your own week-ahead right now, to check it works. */
  testWeekAhead: () =>
    request<{ ok: true; sent: number; text: string; message: string }>(
      "/api/joint/weekahead",
      { method: "POST", timeoutMs: 60_000 },
    ),
  /** Try a person's configured calendar right now and report what happened. */
  testCalendar: (side: "owner" | "partner") =>
    request<CalendarTestResult>("/api/settings/joint-calendar-test", {
      method: "POST",
      body: JSON.stringify({ side }),
      timeoutMs: 30_000,
    }),
};

export const tripsApi = {
  /** `start` names the exact trip the card shows; without it the server picks the same way. */
  packing: (start?: string) =>
    request<{ ok: true; noteId: string; added: number; again?: boolean }>("/api/trips/packing", {
      method: "POST",
      body: JSON.stringify(start ? { start } : {}),
      timeoutMs: 60_000,
    }),
};

interface SavedBackup {
  ok: true;
  snapshot: { name: string; createdAt: string; bytes: number; counts: Record<string, number> };
}

export const backupsApi = {
  create: () => request<SavedBackup>("/api/backups", { method: "POST", timeoutMs: 120_000 }),
  /** Put a downloaded backup back on the list. */
  add: (file: Blob) =>
    request<SavedBackup>("/api/backups", {
      method: "POST",
      body: file,
      headers: { "content-type": "application/octet-stream" },
      timeoutMs: 120_000,
    }),
  restore: (name: string, includeSettings: boolean) =>
    request<{ ok: true; restored: Record<string, number>; safetyCopy: string }>("/api/backups", {
      method: "PUT",
      body: JSON.stringify({ name, includeSettings }),
      timeoutMs: 120_000,
    }),
  remove: (name: string) =>
    request<{ ok: true }>(`/api/backups${query({ name })}`, { method: "DELETE" }),
  downloadUrl: (name: string) => `/api/backups${query({ download: name })}`,
};

export const usageApi = {
  clear: () => request<{ ok: true }>("/api/usage", { method: "DELETE" }),
};

export const settingsApi = {
  patch: (patch: SettingsPatch) =>
    request<MaskedSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),
  test: (provider: AISettings["provider"], model: string) =>
    request<{ ok: boolean; message: string }>("/api/settings/test", {
      method: "POST",
      body: JSON.stringify({ provider, model }),
    }),
  /** Save the model choices, try them, and report what is now in force. */
  saveModels: (body: {
    /** the main provider the choices were made next to */
    expectedProvider?: AISettings["provider"];
    /** the one to use, which `model` belongs to */
    provider?: AISettings["provider"];
    model?: string;
    fallbackProvider?: string;
    fallbackModelPinned?: string;
    test?: boolean;
  }) =>
    request<SaveModelsResult>("/api/settings/ai-models", {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: 90_000,
    }),
  regenerateIngestToken: () =>
    request<{ ingestToken: string }>("/api/settings/ingest-token", { method: "POST" }),
  /** Mint (or rotate) the read-only task-feed link. */
  createShareToken: () =>
    request<{ shareToken: string }>("/api/settings/share-token", { method: "POST" }),
  /** Turn the read-only link off. */
  revokeShareToken: () =>
    request<{ shareToken: string }>("/api/settings/share-token", { method: "DELETE" }),
};

export const dataApi = {
  exportUrl: "/api/data/export",
  import: (payload: string) =>
    request<{ imported: number }>("/api/data/import", { method: "POST", body: payload }),
};

// ── Push ──────────────────────────────────────────────────────────────────

export const pushApi = {
  vapid: () => request<{ publicKey: string }>(keys.vapid()),
  subscribe: (subscription: PushSubscriptionJSON) =>
    request<{ ok: true }>("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({ subscription }),
    }),
  test: () => request<{ ok: true; sent: number }>("/api/push/test", { method: "POST" }),
};

// ── Google ────────────────────────────────────────────────────────────────

export const googleApi = {
  disconnect: () => request<{ ok: true }>("/api/google/disconnect", { method: "POST" }),
  scan: () =>
    request<{ created: number }>("/api/google/scan", {
      method: "POST",
      timeoutMs: SLOW_TIMEOUT_MS,
    }),
};

// ── Places / nearby / location / logbook ──────────────────────────────────

export const placesApi = {
  search: (q: string, near?: { lat: number; lng: number } | null) =>
    request<{ places: PlaceResult[] }>(
      `/api/places/search${query({ q, lat: near?.lat, lng: near?.lng })}`,
    ),
};

export const locationApi = {
  report: (lat: number, lng: number) =>
    request<{ ok: true }>("/api/location", { method: "POST", body: JSON.stringify({ lat, lng }) }),
};

export const nearbyApi = {
  list: (near?: { lat: number; lng: number } | null) =>
    request<{ tasks: NearbyTask[]; located: number }>(
      `/api/nearby${query({ lat: near?.lat, lng: near?.lng })}`,
    ),
};

export const logbookApi = {
  remove: (id: string) =>
    request<{ removed: boolean; task: Task | null; reopened: boolean }>(
      `/api/logbook?id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
};
