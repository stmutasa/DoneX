/**
 * The offline queue against a small stand-in server that keeps real state, so
 * these check what the task ends up as rather than which requests were made.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/types";
import { OP_HEADER } from "@/lib/utils";

type ServerTask = Task & { ticks: number };

/** `loseAnswers` lets that many writes land and then drops the connection. */
const server = { tasks: new Map<string, ServerTask>(), dropWrites: 0, loseAnswers: 0 };
/** What a dropped connection looks like to fetch. */
let failure: () => Error;
let online = true;
let seq = 0;
let api: typeof import("@/lib/api");
let offline: typeof import("@/lib/offline");

function stored(over: Partial<Task> = {}): ServerTask {
  seq += 1;
  const task: ServerTask = {
    id: `s${seq}`,
    title: "T",
    notes: "",
    status: "open",
    space: "personal",
    createdBy: "owner",
    assignedTo: null,
    priority: 0,
    dueAt: null,
    dueKind: "on",
    allDay: false,
    projectId: null,
    tags: [],
    parentId: null,
    recurrence: null,
    location: null,
    sort: 0,
    completedAt: null,
    createdAt: "",
    updatedAt: "",
    subtasks: [],
    ticks: 0,
    ...over,
  };
  server.tasks.set(task.id, task);
  return task;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const down = () => new TypeError("Failed to fetch");
const timedOut = () => new DOMException("signal timed out", "TimeoutError");

async function serve(url: string, init?: RequestInit): Promise<Response> {
  if (!online) throw failure();
  const write = (init?.method ?? "GET") !== "GET";
  if (write && server.dropWrites > 0) {
    server.dropWrites -= 1;
    throw failure();
  }
  const answer = respond(url, init);
  if (write && server.loseAnswers > 0) {
    server.loseAnswers -= 1;
    throw failure();
  }
  return answer;
}

function respond(url: string, init?: RequestInit): Response {
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url === "/api/auth/me") return json({ role: "owner", tz: "America/New_York" });
  if (url === "/api/tasks" && method === "POST") {
    return json({ task: server.tasks.get(body.id) ?? stored({ ...body, title: body.title ?? body.quick }) });
  }
  const match = /^\/api\/tasks\/([^/?]+)(\/complete)?$/.exec(url);
  const task = match && server.tasks.get(match[1]);
  if (!task) return json({ error: "Not found" }, 404);
  if (match[2]) {
    if (body.done && task.recurrence) {
      task.ticks += 1;
      task.dueAt = "NEXT";
    } else {
      task.status = body.done ? "done" : "open";
    }
    return json({ task, recurred: !!task.recurrence, changed: true });
  }
  if (method === "PATCH") {
    Object.assign(task, body);
    return json({ task });
  }
  server.tasks.delete(task.id);
  return json({ ok: true });
}

beforeEach(async () => {
  vi.resetModules();
  server.tasks.clear();
  server.dropWrites = 0;
  server.loseAnswers = 0;
  failure = down;
  online = true;
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  vi.stubGlobal("navigator", {
    get onLine() {
      return online;
    },
  });
  vi.stubGlobal("fetch", serve);
  offline = await import("@/lib/offline");
  api = await import("@/lib/api");
  await api.fetcher("/api/auth/me");
});

afterEach(() => vi.unstubAllGlobals());

const TODAY = "/api/tasks?view=today&includeDone=1";
const UPCOMING = "/api/tasks?view=upcoming&excludeProjects=1";
const ANYTIME = "/api/tasks?view=anytime&excludeProjects=1";
/** What a list shows: the server's answer with the waiting changes laid over it. */
const shown = (key: string, tasks: Task[]): Task[] => offline.applyOutboxOverlay(key, { tasks }).tasks;

describe("a request dropped while the phone counts as online", () => {
  it("lets a new task be ticked at once, and the tick reaches the server", async () => {
    server.dropWrites = 1;
    const { task } = await api.tasksApi.create({ title: "Milk" });
    await api.tasksApi.complete(task.id, true);
    await offline.syncOutbox();
    expect([...server.tasks.values()].map((t) => t.status)).toEqual(["done"]);
  });

  it.each([["cut off", down], ["timed out", timedOut]])("adds a task once when its answer was %s", async (_how, how) => {
    failure = how;
    server.loseAnswers = 1;
    const { task } = await api.tasksApi.create({ title: "Milk" });
    expect(offline.outboxCount()).toBe(1);
    await offline.syncOutbox();
    expect([...server.tasks.keys()]).toEqual([task.id]);
  });

  it("holds a change made while a new version starts", async () => {
    const task = stored();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? new Response("<html>502</html>", { status: 502 }) : serve(url, init));
    await api.tasksApi.update(task.id, { priority: 2 });
    vi.stubGlobal("fetch", serve);
    await offline.syncOutbox();
    expect(server.tasks.get(task.id)?.priority).toBe(2);
  });

  it("says so when it can't wait: a note needs the connection", async () => {
    failure = timedOut;
    server.dropWrites = 2;
    await expect(api.notesApi.create({ content: "gate 4412" })).rejects.toThrow(/timed out/);
    failure = down;
    await expect(api.notesApi.create({ content: "gate 4412" })).rejects.toThrow(/offline/);
  });

  it("never lets the older of two edits win", async () => {
    const task = stored();
    server.dropWrites = 1;
    await api.tasksApi.update(task.id, { priority: 1 });
    await api.tasksApi.update(task.id, { priority: 3 });
    await offline.syncOutbox();
    expect(server.tasks.get(task.id)?.priority).toBe(3);
  });

  it("follows a dropped edit with a delete without a failed sync", async () => {
    const task = stored();
    server.dropWrites = 1;
    await api.tasksApi.update(task.id, { priority: 1 });
    await api.tasksApi.remove(task.id);
    const result = await offline.syncOutbox();
    expect(server.tasks.size).toBe(0);
    expect(result.dropped).toBe(0);
  });

  it("still sends changes to other tasks straight away", async () => {
    const waiting = stored();
    const other = stored();
    server.dropWrites = 1;
    await api.tasksApi.update(waiting.id, { priority: 1 });
    await api.tasksApi.update(other.id, { priority: 2 });
    expect(server.tasks.get(other.id)?.priority).toBe(2);
  });

  it("queues a new edit behind one still waiting under the offline id", async () => {
    online = false;
    const { task } = await api.tasksApi.create({ title: "Milk" });
    await api.tasksApi.update(task.id, { priority: 1 });
    online = true;
    // The connection goes again right after the create gets through.
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") throw down();
      return serve(url, init);
    });
    await offline.syncOutbox();
    vi.stubGlobal("fetch", serve);
    expect(offline.outboxCount()).toBe(1);

    const [id] = server.tasks.keys();
    await api.tasksApi.update(id, { priority: 3 });
    await offline.syncOutbox();
    expect(server.tasks.get(id)?.priority).toBe(3);
  });
});

describe("sending again", () => {
  it("uses the name the change first went out under, so the server knows it", async () => {
    const names: unknown[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") names.push(new Headers(init.headers).get(OP_HEADER));
      return serve(url, init);
    });
    const task = stored();
    server.loseAnswers = 1;
    await api.tasksApi.update(task.id, { priority: 1 });
    await offline.syncOutbox();
    expect(names).toEqual([expect.stringMatching(/^[\w-]{36}$/), names[0]]);
  });

  it("gives up on a server that never answers, and keeps the change for the next try", async () => {
    const task = stored();
    server.dropWrites = 1;
    await api.tasksApi.update(task.id, { priority: 1 });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      init?.method === "PATCH"
        ? new Promise((_, giveUp) => init.signal?.addEventListener("abort", () => giveUp(timedOut())))
        : serve(url, init));
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(), 5);
      return limit.signal;
    });
    expect(await offline.syncOutbox()).toEqual({ synced: 0, dropped: 0, remaining: 1 });
    vi.restoreAllMocks();
  });
});

describe("a quick add made offline", () => {
  it("shows under the date it will get, with the rest of what was typed read", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-26T14:00:00Z") });
    try {
      online = false;
      await api.tasksApi.create({ quick: "Pay rent friday !p1 #Home" });
      await api.tasksApi.create({ quick: "Fix the #blue gate friday", space: "joint" });
      const day = new Date("2026-10-30T04:00:00Z").toISOString();
      expect(shown(UPCOMING, [])).toMatchObject([{ title: "Pay rent", dueAt: day, priority: 3 }]);
      expect(shown("/api/tasks?space=joint&includeDone=1", [])).toMatchObject([
        { title: "Fix the #blue gate", dueAt: day },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("taking a tick back", () => {
  it("offline, leaves a repeating task where it was", async () => {
    const task = stored({ recurrence: { freq: "daily", interval: 1 }, dueAt: "2026-12-22T05:00:00.000Z" });
    online = false;
    await api.tasksApi.complete(task.id, true, task.dueAt);
    await api.tasksApi.complete(task.id, false, task.dueAt);
    online = true;
    await offline.syncOutbox();
    expect(server.tasks.get(task.id)?.ticks).toBe(0);
  });

  it("also reaches the server when only the tick's answer was lost", async () => {
    const task = stored();
    server.dropWrites = 1;
    await api.tasksApi.complete(task.id, true);
    task.status = "done"; // it had landed
    await api.tasksApi.complete(task.id, false);
    await offline.syncOutbox();
    expect(server.tasks.get(task.id)?.status).toBe("open");
  });
});

describe("lists while changes wait", () => {
  it("moves an Anytime task given today's date onto Today", async () => {
    const task = stored();
    shown(ANYTIME, [task]);
    online = false;
    await api.tasksApi.update(task.id, { dueAt: new Date().toISOString() });
    expect(shown(ANYTIME, [task])).toEqual([]);
    expect(shown(TODAY, []).map((t) => t.id)).toEqual([task.id]);
  });

  it("moves a Today task put off a week to Upcoming, after a reload too", async () => {
    const task = stored({ dueAt: new Date().toISOString() });
    shown(TODAY, [task]);
    online = false;
    await api.tasksApi.update(task.id, { dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString() });
    vi.resetModules();
    offline = await import("@/lib/offline");
    expect(shown(UPCOMING, []).map((t) => t.id)).toEqual([task.id]);
  });

  it("puts an Anytime task ticked offline under Done today", async () => {
    const task = stored();
    shown(ANYTIME, [task]);
    online = false;
    await api.tasksApi.complete(task.id, true);
    expect(shown(TODAY, []).map((t) => [t.id, t.status])).toEqual([[task.id, "done"]]);
  });

  it("shows a subtask once when it arrived but nobody said so", async () => {
    const parent = stored();
    server.loseAnswers = 1;
    const { task } = await api.tasksApi.create({ title: "Pack", parentId: parent.id });
    parent.subtasks = [server.tasks.get(task.id)!];
    expect(shown(ANYTIME, [parent])[0].subtasks).toHaveLength(1);
  });

  it("shows subtasks added, ticked and deleted offline in their task", async () => {
    const parent = stored();
    const kid = stored({ title: "one", parentId: parent.id });
    const gone = stored({ title: "two", parentId: parent.id });
    parent.subtasks = [kid, gone];
    online = false;
    await api.tasksApi.create({ title: "three", parentId: parent.id });
    await api.tasksApi.complete(kid.id, true);
    await api.tasksApi.remove(gone.id);
    expect(shown(ANYTIME, [parent])[0].subtasks?.map((s) => [s.title, s.status])).toEqual([
      ["one", "done"],
      ["three", "open"],
    ]);
  });
});
