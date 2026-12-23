// Who may call what. Every handler in src/app/api is the owner's alone unless
// it is named below, so a new one that forgets its gate fails here.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/types";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-gates-"));
process.env.DATA_DIR = DIR;

/** One browser's cookie jar, as next/headers' cookies() sees it. */
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.stubGlobal("fetch", async () => {
  throw new Error("no network in tests");
});

const { SESSION_COOKIE } = await import("@/lib/auth");
const { projectsRepo, sessionsRepo, settingsRepo, tasksRepo } = await import("@/lib/db/repos");

/** For anyone: what comes before signing in, and what checks a secret of its own. */
const OPEN = [
  "GET /health",
  "GET /share/[token]",
  "POST /auth/login",
  "POST /auth/logout",
  "POST /auth/setup",
  "POST /ingest/sms",
  "POST /push/forget",
];
/** For both people: the joint list and calendar, and each one's own alerts. */
const SHARED = [
  "GET /auth/me",
  "GET /joint/calendar",
  "GET /joint/digest",
  "PATCH /joint/digest",
  "POST /joint/digest/test",
  "GET /joint/weekahead",
  "PATCH /joint/weekahead",
  "POST /joint/weekahead",
  "GET /push/vapid",
  "POST /push/subscribe",
  "GET /tasks",
  "POST /tasks",
  "PATCH /tasks/[id]",
  "DELETE /tasks/[id]",
  "POST /tasks/[id]/complete",
  "GET /trips",
];

/** Every handler there is, called with a made-up id and an empty body. */
const handlers = new Map<string, () => Promise<Response>>();
const API = path.join(__dirname, "../app/api");
for (const file of fs.readdirSync(API, { recursive: true, encoding: "utf8" })) {
  if (!/^route\.tsx?$/.test(path.basename(file))) continue;
  const route = `/${path.dirname(file)}`;
  const exported = await import(path.join(API, file));
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    if (!exported[method]) continue;
    const body = method === "GET" || method === "HEAD" ? undefined : "{}";
    handlers.set(`${method} ${route}`, () =>
      exported[method](new NextRequest(`http://localhost/api${route}`, { method, body }), {
        params: Promise.resolve({ id: "nope", token: "nope" }),
      }),
    );
  }
}
const ownersOnly = [...handlers.keys()].filter((name) => !OPEN.includes(name) && !SHARED.includes(name));

const signIn = (role: "owner" | "partner") => jar.set(SESSION_COOKIE, sessionsRepo.create("a phone", role));

/** Calls each of them; returns the ones whose status isn't as it should be. */
async function wrong(names: string[], asItShouldBe: (status: number) => boolean): Promise<string[]> {
  const out: string[] = [];
  for (const name of names) {
    const { status } = await handlers.get(name)!();
    if (!asItShouldBe(status)) out.push(`${name} answered ${status}`);
  }
  return out;
}

beforeEach(() => {
  jar.clear();
  settingsRepo.updateApp({ pinHash: "set" });
});

afterAll(() => {
  fs.rmSync(DIR, { recursive: true, force: true });
});

describe("who may call what", () => {
  it("lists only handlers that exist", () => {
    expect([...OPEN, ...SHARED].filter((name) => !handlers.has(name))).toEqual([]);
  });

  it("turns away anyone who isn't signed in", async () => {
    expect(await wrong([...SHARED, ...ownersOnly], (status) => status === 401)).toEqual([]);
  });

  it("lets nobody choose a new PIN once there is one", async () => {
    const { POST } = await import("@/app/api/auth/setup/route");
    const body = JSON.stringify({ pin: "1234", tz: "UTC" });
    const { status } = await POST(new NextRequest("http://localhost/api/auth/setup", { method: "POST", body }));
    expect(status).toBe(409);
    expect(settingsRepo.getApp().pinHash).toBe("set");
    expect(jar.size).toBe(0); // nor does it sign them in
  });

  it("keeps everything that isn't listed from the partner", async () => {
    signIn("partner");
    expect(await wrong(ownersOnly, (status) => status === 403)).toEqual([]);
  });

  it("lets the partner use what is shared", async () => {
    signIn("partner");
    expect(await wrong(SHARED, (status) => status !== 401 && status !== 403)).toEqual([]);
  });

  it("lets the owner use all of it", async () => {
    signIn("owner");
    expect(await wrong([...SHARED, ...ownersOnly], (status) => status !== 401 && status !== 403)).toEqual([]);
  });
});

describe("the owner's own tasks, for the partner", () => {
  // Alike in all the partner could ask for but a project, which no shared task has:
  // only the list they are on tells them apart.
  const dueAt = new Date().toISOString();
  const projectId = projectsRepo.create({ name: "Health" }).id;
  const mine = tasksRepo.create({ title: "Dentist", tags: ["health"], dueAt, projectId });
  const theirs = tasksRepo.create({ title: "Dentist, both of us", tags: ["health"], dueAt, space: "joint" });

  const req = (method: string, query = "", body?: unknown) =>
    new NextRequest(`http://localhost/api/tasks${query}`, { method, body: body ? JSON.stringify(body) : undefined });

  beforeEach(() => {
    signIn("partner");
  });

  it("are left out of the list, whatever the partner asks for", async () => {
    const { GET } = await import("@/app/api/tasks/route");
    const listed = async (query: string) => {
      const { tasks } = (await (await GET(req("GET", query))).json()) as { tasks: Task[] };
      return tasks.map((t) => t.title);
    };
    for (const query of ["", "?space=personal", "?view=today", "?includeDone=1", "?q=dentist", "?tag=health"]) {
      expect(await listed(query), query).toEqual([theirs.title]);
    }
    expect(await listed(`?projectId=${projectId}`)).toEqual([]);
  });

  it("can't be edited, deleted or ticked", async () => {
    const { PATCH, DELETE } = await import("@/app/api/tasks/[id]/route");
    const { POST: tick } = await import("@/app/api/tasks/[id]/complete/route");
    const at = { params: Promise.resolve({ id: mine.id }) };
    expect((await PATCH(req("PATCH", "", { title: "Party" }), at)).status).toBe(404);
    expect((await DELETE(req("DELETE"), at)).status).toBe(404);
    expect((await tick(req("POST", "", { done: true }), at)).status).toBe(404);
    expect(tasksRepo.get(mine.id)).toEqual(mine);
  });

  it("aren't mistaken for a shared one deleted a moment ago, whose delete is sent again when its answer got lost", async () => {
    const { DELETE } = await import("@/app/api/tasks/[id]/route");
    const { id } = tasksRepo.create({ title: "Charcoal", space: "joint" });
    for (const time of ["first", "second"]) {
      expect((await DELETE(req("DELETE"), { params: Promise.resolve({ id }) })).status, time).toBe(200);
    }
  });
});
