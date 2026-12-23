/* DoneX service worker */
// Registered as /sw.js?v=<build id>, so each deploy gets its own asset cache
// and the activate step below purges every older one — no deploy can leave
// stale JS chunks being served cache-first forever.
const BUILD = new URL(self.location.href).searchParams.get("v") || "v1";
const VERSION = `donex-${BUILD}`;
// Last-known data + visited pages. Deliberately NOT per-build: it is what the
// app runs on when offline, and losing it on every deploy would defeat that.
const DATA_CACHE = "donex-data-v1";
const OFFLINE_URL = "/offline";
const PRECACHE = [
  OFFLINE_URL,
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/badge-96.png",
];

// Read endpoints that make the app browsable offline. Everything else on
// /api (auth, chat streams, health/update checks, exports) stays live-only.
// auth/me is kept so the shell knows whose app it is offline. All of it is
// personal: it goes on sign-out, and as soon as the server says the session
// is gone (see networkFirst).
const CACHEABLE_API = new RegExp(
  "^/api/(tasks|tags|projects|notes|inbox$|inbox\\?|stats|logbook|nearby|calendar/today|trips$|assistant/(briefing|review)|settings$|google/status|auth/me$)",
);
// Set on an API answer served from DATA_CACHE, so the page can tell a stale
// copy from a live one (src/lib/offline.ts reads it).
const FROM_CACHE_HEADER = "x-donex-cache";

// Bumped whenever the personal data goes (sign-out, a 401). A fetch that
// started before the purge must not write its answer back after it.
let dataEpoch = 0;

function putData(request, response, epoch) {
  if (epoch !== dataEpoch) return;
  caches
    .open(DATA_CACHE)
    .then((cache) => {
      if (epoch === dataEpoch) return cache.put(request, response);
    })
    .catch(() => undefined);
}

// Content-hashed bundles and icons hold nothing personal; everything else in
// DATA_CACHE (API answers, visited pages) belongs to whoever was signed in.
function isSharedAsset(pathname) {
  return pathname.startsWith("/_next/static") || pathname.startsWith("/icons");
}

async function clearPersonalData() {
  dataEpoch += 1;
  try {
    const cache = await caches.open(DATA_CACHE);
    const entries = await cache.keys();
    await Promise.all(
      entries
        .filter((r) => !isSharedAsset(new URL(r.url).pathname))
        .map((r) => cache.delete(r)),
    );
  } catch (err) {
    /* best effort; the page purges too */
  }
}

function markFromCache(response) {
  const headers = new Headers(response.headers);
  headers.set(FROM_CACHE_HEADER, "1");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(PRECACHE).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== VERSION && k !== DATA_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(pruneStatic)
      .then(() => self.clients.claim()),
  );
});

// Hashed chunks accumulate across deploys (they must survive them so cached
// pages can hydrate offline). When the pile gets tall the oldest go, except
// what the kept pages run on: a file that every build shares is an old one.
async function pruneStatic() {
  try {
    const cache = await caches.open(DATA_CACHE);
    const entries = await cache.keys();
    const chunks = entries.filter((r) => new URL(r.url).pathname.startsWith("/_next/static"));
    if (chunks.length <= 400) return;
    const pages = entries.filter((r) => !/^\/(_next|icons|api)\//.test(new URL(r.url).pathname));
    const html = (await Promise.all(pages.map(async (r) => (await caches.match(r)).text()))).join();
    const inUse = (r) => html.includes(new URL(r.url).pathname.replace("/_next/", ""));
    await Promise.all(chunks.slice(0, -200).filter((r) => !inUse(r)).map((r) => cache.delete(r)));
  } catch (err) {
    /* pruning is best-effort */
  }
}

// A weak signal can accept a request and never answer it. After this long the
// copy kept from last time beats a blank screen; a late answer still lands in
// the cache.
const PAGE_WAIT_MS = 4000;
const READ_WAIT_MS = 6000;
// Database-only reads. The rest (calendars, trips) can rightly take longer.
const QUICK_READ = /^\/api\/(tasks|tags|projects|notes|inbox|stats|settings$|auth\/me$)/;

// The host answers for the app while it restarts (every deploy): as good as
// no network at all.
const isAway = (response) => response.status >= 502 && response.status <= 504;
/** The app's own errors come with an { error } to show. */
const isOurs = async (response) =>
  typeof (await response.clone().json().catch(() => null))?.error === "string";

function orKeptCopy(network, ms, keptCopy) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => keptCopy().then((c) => c && resolve(c), () => undefined), ms);
    network.then((response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

/** A page was given its kept copy and the real answer came later: if that
 *  says something else, have the page ask again (Providers.tsx listens). */
async function tellIfNewer(request, kept, late) {
  try {
    if (late.status !== 200 || (await late.clone().text()) === (await kept.text())) return;
    const { pathname, search } = new URL(request.url);
    for (const page of await self.clients.matchAll({ type: "window" })) {
      page.postMessage({ newer: pathname + search });
    }
  } catch (err) {
    /* the next refocus refreshes it anyway */
  }
}

/** Network first; successes refresh DATA_CACHE, failures fall back to it. */
function networkFirst(request) {
  const epoch = dataEpoch;
  return fetch(request)
    .then(async (response) => {
      if (isAway(response) && !(await isOurs(response))) {
        const cached = await caches.match(request);
        if (cached) return markFromCache(cached);
      }
      if (response && response.status === 200) {
        putData(request, response.clone(), epoch);
      } else if (response && response.status === 401) {
        // Signed out: nothing cached belongs to anyone signed in any more.
        clearPersonalData();
      } else if (response && response.status === 403) {
        // Not this session's to see: the copy kept for whoever could see it
        // must not keep answering offline.
        caches
          .open(DATA_CACHE)
          .then((cache) => cache.delete(request))
          .catch(() => undefined);
      }
      return response;
    })
    .catch(async () => {
      const cached = await caches.match(request);
      return cached ? markFromCache(cached) : Response.error();
    });
}

// Signed out, there is nothing here to open offline.
const isDoor = (pathname) => pathname === "/login" || pathname === "/setup";

const PAGE_KEEPS_MS = 24 * 60 * 60 * 1000;
/** Keep a page's HTML, about once a day; never the PIN pad or a redirect to it. */
async function keepPage(pathname) {
  if (isDoor(pathname)) return;
  const epoch = dataEpoch;
  const held = await caches.match(pathname);
  if (held && Date.now() - Date.parse(held.headers.get("date")) < PAGE_KEEPS_MS) return;
  const response = await fetch(pathname, { credentials: "same-origin" }).catch(() => null);
  if (response && response.status === 200 && !response.redirected) putData(pathname, response, epoch);
}

/** The copy kept of a page. Earlier versions kept each address of it
 *  (/today?quick=1) on its own: one of those will do when there is no other. */
const keptPage = async (url) =>
  (await caches.match(url.pathname)) || caches.match(url.href, { ignoreSearch: true });

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api")) {
    const key = url.pathname + url.search;
    // Searches stay live-only: every pause in typing would leave a copy behind.
    // So does "write it again", which an old copy must not pass for.
    if (CACHEABLE_API.test(key) && !url.searchParams.has("q") && !url.searchParams.has("refresh")) {
      const network = networkFirst(request);
      event.waitUntil(network);
      event.respondWith(
        QUICK_READ.test(key) && request.cache !== "no-store"
          ? orKeptCopy(network, READ_WAIT_MS, async () => {
              const cached = await caches.match(request);
              if (!cached) return undefined;
              const copy = cached.clone();
              void network.then((late) => tellIfNewer(request, copy, late));
              return markFromCache(cached);
            })
          : network,
      );
    }
    return;
  }

  // Moving between pages inside the app fetches only the page's data (Next's
  // RSC request), never its HTML. Offline that move becomes a full page load,
  // so keep the HTML of every page visited this way too.
  if (request.headers.get("RSC") && !request.headers.get("Next-Router-Prefetch")) {
    event.waitUntil(keepPage(url.pathname));
    return;
  }

  if (request.mode === "navigate") {
    // Visited pages are cached, so the app opens offline to real content;
    // a never-visited page falls back to Today, then the offline screen.
    const epoch = dataEpoch;
    const network = fetch(request)
      .then((response) => {
        if (isAway(response)) throw new Error("server away");
        if (response && response.status === 200 && !isDoor(url.pathname)) {
          putData(url.pathname, response.clone(), epoch);
        }
        return response;
      })
      .catch(async () => {
        const cached =
          (await keptPage(url)) ||
          (await caches.match("/today")) ||
          (await caches.match(OFFLINE_URL));
        return cached ?? Response.error();
      });
    event.waitUntil(network);
    event.respondWith(orKeptCopy(network, PAGE_WAIT_MS, () => keptPage(url)));
    return;
  }

  if (url.pathname.startsWith("/_next/static") || url.pathname.startsWith("/icons")) {
    // Content-hashed, so cache-first is safe — and stored in DATA_CACHE so
    // pages cached before a deploy can still hydrate offline after it.
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached && url.pathname.startsWith("/_next/static")) return cached;
        const network = fetch(request)
          .then((response) => {
            if (response && response.status === 200) {
              const copy = response.clone();
              caches.open(DATA_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached);
        return cached || network;
      }),
    );
  }
});

self.addEventListener("message", (event) => {
  // Sign-out (src/lib/offline.ts): drop the signed-in person's cached data,
  // then answer on the port so the page knows it is gone.
  if (event.data && event.data.type === "CLEAR_DATA") {
    const port = event.ports && event.ports[0];
    event.waitUntil(clearPersonalData().then(() => port && port.postMessage({ ok: true })));
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = { title: "DoneX", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "DoneX";
  // The server knows only the home clock. A reminder's time is written here,
  // on this phone's own, so that it matches the row a tap opens.
  let body = data.body || "";
  if (data.dueAt) {
    const time = new Date(data.dueAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    body = body.replace(/^Due at [\d:]+ [AP]M/, `Due at ${time}`);
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icons/icon-192.png",
      // Monochrome mask — Android renders only its alpha channel in the
      // status bar; a colour icon here shows up as a featureless box.
      badge: "/icons/badge-96.png",
      tag: data.tag,
      // Reminders reuse one tag per task (task-<id>), so a repeat or a
      // rescheduled reminder replaces the one still showing. Without this
      // the replacement arrives silently: no sound, no vibration.
      renotify: !!data.tag,
      data: { url: data.url },
    }),
  );
});

// The browser can rotate a subscription while the app is closed; tell the
// server now rather than on the next app load. Same body as pushApi.subscribe
// (src/app/api/push/subscribe/route.ts).
self.addEventListener("pushsubscriptionchange", (event) => {
  const resubscribe = event.newSubscription
    ? Promise.resolve(event.newSubscription)
    : event.oldSubscription && event.oldSubscription.options
      ? // Some browsers hand over only the old one; subscribe again with its options.
        self.registration.pushManager.subscribe(event.oldSubscription.options)
      : Promise.resolve(null);
  event.waitUntil(
    resubscribe
      .then((subscription) => {
        if (!subscription) return undefined;
        return fetch("/api/push/subscribe", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subscription: subscription.toJSON() }),
        });
      })
      .catch(() => undefined),
  );
});

// Loading a page again drops what is half typed on it, so it is asked first
// (Providers.tsx answers): only the page knows where it is, as a client's url
// stays the one the app was opened at. No answer means go ahead.
function isTyping(client, target) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => resolve(e.data === true);
    client.postMessage({ tapped: target }, [port2]);
    setTimeout(() => resolve(false), 500);
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/today";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          const focused = client.focus();
          return isTyping(client, target)
            .then((typing) => typing || !("navigate" in client) || client.navigate(target).catch(() => undefined))
            .then(() => focused);
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
