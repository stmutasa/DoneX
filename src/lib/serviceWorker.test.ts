// public/sw.js, run with stand-ins for the browser around it: what it keeps,
// and what it answers with while the app can't be reached.
import fs from "fs";
import path from "path";
import vm from "vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATA_CACHE, FROM_CACHE_HEADER } from "@/lib/offline";

const CODE = fs.readFileSync(path.join(__dirname, "../../public/sw.js"), "utf8");
const HOST = "https://donex.test";

type Asked = string | { url: string };
const href = (asked: Asked) => new URL(typeof asked === "string" ? asked : asked.url, HOST).href;

/** The browser's Cache Storage: answers by address, in caches by name. */
let stores: Map<string, Map<string, Response>>;
const caches = {
  keys: async () => [...stores.keys()],
  open: async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      put: async (asked: Asked, response: Response) => {
        store.delete(href(asked)); // a browser puts it last, also when it replaces one
        store.set(href(asked), response);
      },
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (asked: Asked) => store.delete(href(asked)),
    };
  },
  match: async (asked: Asked, { ignoreSearch = false } = {}) => {
    const address = (url: string) => (ignoreSearch ? url.split("?")[0] : url);
    for (const store of stores.values()) {
      for (const [url, response] of store) if (address(url) === address(href(asked))) return response.clone();
    }
    return undefined;
  },
};

/** The browser's MessageChannel, delivering at once. */
class Channel {
  port1: { onmessage?: (event: { data: unknown }) => void } = {};
  port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }) };
}

/** What the network answers to an address, and what it was asked for. */
let network: (address: string) => Response | Promise<Response>;
let requests: string[];

/** The text of every notification it put up. */
let shown: string[];
/** The app's open windows, and where a tapped notification took the person. */
let windows: object[];
let went: string[];

let worker: Record<string, (event: object) => void>;
beforeEach(() => {
  shown = [];
  windows = [];
  went = [];
  stores = new Map();
  requests = [];
  worker = {};
  vm.runInNewContext(CODE, {
    self: {
      location: new URL("/sw.js?v=test", HOST),
      addEventListener: (type: string, listener: (event: object) => void) => (worker[type] = listener),
      registration: { showNotification: async (_title: string, options: { body: string }) => void shown.push(options.body) },
      clients: { claim: async () => undefined, matchAll: async () => windows, openWindow: async (url: string) => void went.push(`opened ${url}`) },
    },
    caches,
    fetch: async (asked: Asked) => {
      requests.push(href(asked));
      return network(href(asked).replace(HOST, ""));
    },
    URL, Headers, Response, MessageChannel: Channel, clearTimeout,
    setTimeout: (run: () => void) => setTimeout(run, 5), // the seconds it waits for an answer
  });
});

/** Hands the worker an event, and waits for all it does about it. */
async function handle(type: string, event: object): Promise<Response> {
  let answer: Promise<Response> | undefined;
  const work: Promise<unknown>[] = [];
  worker[type]({
    ...event,
    respondWith: (response: Promise<Response>) => (answer = response),
    waitUntil: (promise: Promise<unknown>) => work.push(promise),
  });
  await Promise.all([answer, ...work]);
  await new Promise((r) => setTimeout(r, 0)); // copies are put away on their own
  return answer as Promise<Response>;
}
const get = (url: string, mode = "cors", headers = {}, cache = "default") =>
  handle("fetch", { request: { method: "GET", url: HOST + url, mode, cache, headers: new Headers(headers) } });
const open = (page: string) => get(page, "navigate");
/** Goes to a page from inside the app, which asks for its data only. */
const moveTo = (page: string) => get(page, "cors", { RSC: "1" });
const kept = () => [...(stores.get(DATA_CACHE)?.keys() ?? [])].map((url) => url.replace(HOST, ""));

/** Answers, but only once the worker has waited long enough. */
const late = () => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response("Late")), 20));

/** While the app restarts, its host answers for it with one of these three. */
const AWAY: [string, () => Response | Promise<Response>][] = [
  ["the host answers 502", () => new Response("Not now", { status: 502 })],
  ["the host answers 503", () => new Response("Not now", { status: 503 })],
  ["the host answers 504", () => new Response("Not now", { status: 504 })],
  ["there is no network", () => { throw new TypeError("Failed to fetch"); }],
  ["the answer takes too long", late],
];

describe("while the app can't be reached", () => {
  it.each(AWAY)("opens a page as it last was, however it was reached (%s)", async (_why, away) => {
    network = (address) => new Response(`${address}, at breakfast`);
    await open("/today");
    await moveTo("/upcoming");
    network = away;
    for (const page of ["/today", "/upcoming"]) expect(await (await open(page)).text()).toBe(`${page}, at breakfast`);
  });

  it.each(AWAY)("answers with the list it last got, marked as a copy (%s)", async (_why, away) => {
    network = (address) => Response.json({ list: address });
    await get("/api/tasks?view=upcoming");
    expect((await get("/api/tasks?view=today")).headers.has(FROM_CACHE_HEADER)).toBe(false);
    network = away;
    const answer = await get("/api/tasks?view=today");
    expect(await answer.json()).toEqual({ list: "/api/tasks?view=today" });
    expect(answer.headers.get(FROM_CACHE_HEADER)).toBe("1");
  });

  it.each([
    ["a page", () => new Response("<h1>Application failed to respond</h1>", { status: 502 })],
    ["JSON", () => Response.json({ status: "error", code: 502 }, { status: 502 })],
  ])("still shows the briefing it has when the host answers with %s of its own", async (_what, host) => {
    network = () => Response.json({ narrative: "A quiet day." });
    await get("/api/assistant/briefing");
    network = host;
    expect(await (await get("/api/assistant/briefing")).json()).toEqual({ narrative: "A quiet day." });
  });
});

describe("what the app itself answers", () => {
  it.each([404, 500])("is passed on, kept copy or not (%i)", async (status) => {
    network = () => new Response("Fine");
    await open("/today");
    await get("/api/tasks");
    network = () => new Response("Not fine", { status });
    for (const page of ["/today", "/upcoming"]) expect((await open(page)).status, page).toBe(status);
    for (const list of ["/api/tasks", "/api/notes"]) expect((await get(list)).status, list).toBe(status);
  });

  it("is waited for, however long it takes, when there is no copy", async () => {
    network = late;
    expect(await (await open("/today")).text()).toBe("Late");
    expect(await (await get("/api/tasks")).text()).toBe("Late");
  });

  it("is waited for when the copy won't do: who is signed in, asked before changes are sent", async () => {
    network = () => Response.json({ role: "owner" });
    await get("/api/auth/me");
    network = late;
    expect(await (await get("/api/auth/me", "cors", {}, "no-store")).text()).toBe("Late");
  });

  it("is passed on when a briefing couldn't be written, which is a 502 too", async () => {
    network = () => Response.json({ narrative: "A quiet day." });
    await get("/api/assistant/briefing");
    network = () => Response.json({ error: "The AI provider is overloaded." }, { status: 502 });
    const answer = await get("/api/assistant/briefing");
    expect(answer.status).toBe(502);
    expect(await answer.json()).toEqual({ error: "The AI provider is overloaded." });
  });
});

describe("what it keeps", () => {
  beforeEach(() => {
    network = () => new Response("Hello");
  });

  it("gives out a kept file of the app without asking for it again", async () => {
    await get("/_next/static/chunks/app-1a2b.js");
    expect(await (await get("/_next/static/chunks/app-1a2b.js")).text()).toBe("Hello");
    expect(requests).toHaveLength(1);
  });

  it("keeps the lists the pages open with, each at an address that exists", async () => {
    const lists = [
      "tasks", "tags", "projects", "notes", "inbox", "stats", "logbook", "calendar/today", "trips", "settings",
      "assistant/briefing", "assistant/review", "google/status", "auth/me",
    ].map((list) => `/api/${list}`);
    for (const list of lists) {
      expect(fs.existsSync(path.join(__dirname, "../app", list, "route.ts")), list).toBe(true);
      await get(list);
    }
    await get("/api/backups");
    expect(kept()).toEqual(lists);
  });

  it("puts no error in place of a good copy", async () => {
    const visit = async () => [await (await open("/today")).text(), await (await get("/api/tasks")).text()];
    await visit();
    network = () => new Response("Not fine", { status: 500 });
    await visit();
    network = () => new Response("Not now", { status: 502 });
    expect(await visit()).toEqual(["Hello", "Hello"]);
  });

  it("doesn't keep the sign-in and setup pages, however they are reached", async () => {
    for (const page of ["/login", "/setup", "/today"]) await open(page);
    for (const page of ["/login", "/setup"]) await moveTo(page);
    expect(kept()).toEqual(["/today"]);
  });
});

describe("signing out", () => {
  const signOut = (port?: object) => handle("message", { data: { type: "CLEAR_DATA" }, ports: port ? [port] : [] });

  it("drops the lists and pages, and answers once they are gone", async () => {
    network = () => new Response("Hello");
    await get("/api/tasks");
    await open("/today");
    await get("/_next/static/chunks/app-1a2b.js");
    const answers: unknown[] = [];
    await signOut({ postMessage: (answer: object) => answers.push({ ...answer, left: kept() }) });
    expect(answers).toEqual([{ ok: true, left: ["/_next/static/chunks/app-1a2b.js"] }]);
  });

  it("keeps nothing of an answer that was still on its way", async () => {
    const onTheirWay: (() => void)[] = [];
    network = () => new Promise((resolve) => onTheirWay.push(() => resolve(new Response("Hello"))));
    const answers = [get("/api/tasks"), open("/today"), moveTo("/upcoming")];
    await signOut();
    expect(onTheirWay).toHaveLength(3);
    for (const arrive of onTheirWay) arrive();
    await Promise.all(answers);
    expect(kept()).toEqual([]);
  });
});

describe("a page opened with something after its address", () => {
  it("is the same page, so the newest copy of it is what opens", async () => {
    network = () => new Response("Friday");
    await open("/today");
    network = () => new Response("Monday");
    await open("/today?quick=1");
    network = () => { throw new TypeError("Failed to fetch"); };
    for (const page of ["/today", "/today?quick=1"]) expect(await (await open(page)).text()).toBe("Monday");
  });

  it("opens from what an earlier version kept only when there is nothing newer", async () => {
    (await caches.open(DATA_CACHE)).put("/today?quick=1", new Response("In spring"));
    network = late;
    expect(await (await open("/today")).text()).toBe("In spring");
    network = () => new Response("Monday");
    await open("/today");
    network = late;
    expect(await (await open("/today")).text()).toBe("Monday");
  });
});

describe("a pile of files from earlier versions", () => {
  it("is cut down, but not what a kept page runs on, however old", async () => {
    const own = ["/_next/static/css/a.css", "/_next/static/chunks/react-1.js", "/_next/static/chunks/app/(app)/projects/%5Bid%5D/page-2.js"];
    network = () => new Response("//");
    for (const file of own) await get(file);
    // A page names its own files with and without what is before "static".
    network = () => new Response(`<link href="${own[0]}"><script src="${own[1]}"></script><script>f=["${own[2].slice(7)}"]</script>`);
    await open("/projects/7");
    network = () => new Response("//");
    for (let i = 0; i < 405; i++) await get(`/_next/static/chunks/n-${i}.js`);
    await handle("activate", {});
    const left = kept().filter((url) => url.startsWith("/_next"));
    expect(left).toHaveLength(203);
    expect(left).toEqual(expect.arrayContaining(own));
  });
});

describe("a tapped alert", () => {
  const tap = () => handle("notificationclick", { notification: { close: () => {}, data: { url: "/joint" } } });
  /** A window that says whether something is being typed on that page; undefined never answers. */
  const page = (typing?: boolean) => ({
    focus: async () => void went.push("shown"),
    navigate: async (url: string) => void went.push(`loaded ${url}`),
    postMessage: ({ tapped }: { tapped: string }, [port]: { postMessage: (typing: boolean) => void }[]) => {
      expect(tapped).toBe("/joint");
      if (typing !== undefined) port.postMessage(typing);
    },
  });

  it("opens the app, or brings it up on the page the alert is about", async () => {
    await tap();
    windows = [page(false)];
    await tap();
    windows = [page()];
    await tap();
    expect(went).toEqual(["opened /joint", "shown", "loaded /joint", "shown", "loaded /joint"]);
  });

  it("leaves the page alone while something is half typed there", async () => {
    windows = [page(true)];
    await tap();
    expect(went).toEqual(["shown"]);
  });
});

describe("a reminder", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone;
  });

  it("names the time on this phone's own clock, as the row it opens does", async () => {
    const push = (data: object) => handle("push", { data: { json: () => data } });
    process.env.TZ = "America/Los_Angeles";
    await push({ title: "Call", body: "Due at 8:00 PM · Home", dueAt: "2026-12-23T01:00:00.000Z" });
    await push({ title: "Inbox", body: "1 new item to triage" });
    expect(shown).toEqual(["Due at 5:00 PM · Home", "1 new item to triage"]);
  });
});
