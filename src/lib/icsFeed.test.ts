// Reading a calendar link: what is kept, for how long, and what a bad answer does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IcsFetchError, icsEventsBetween } from "@/lib/ics";

const feed = (title: string) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:a", "DTSTART:20261223T150000Z", "DTEND:20261223T160000Z", `SUMMARY:${title}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const PAGE = "<!doctype html><title>Sign in</title>";

let answer: () => Response | Promise<Response>;
let downloads: number;
let n = 0;
let url: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T15:00:00Z") });
  vi.spyOn(console, "error").mockImplementation(() => {});
  downloads = 0;
  url = `webcal://calendar.test/${n++}.ics`; // its own kept copy per test
  answer = () => new Response(feed("Dentist"));
  vi.stubGlobal("fetch", async (asked: string) => {
    expect(asked).toMatch(/^https:/);
    downloads++;
    return answer();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const read = (fresh = false) =>
  icsEventsBetween({ url, from: new Date("2026-12-22T05:00:00Z"), to: new Date("2026-12-29T05:00:00Z"), tz: "America/New_York", fresh }).then(
    (events) => events.map((e) => e.title),
    (err: unknown) => (err instanceof IcsFetchError ? err.status : err),
  );

describe("a calendar link", () => {
  it("is downloaded once for ten minutes, and once for screens opening together", async () => {
    expect(await Promise.all([read(), read(), read()])).toEqual([["Dentist"], ["Dentist"], ["Dentist"]]);
    later(9);
    await read();
    expect(downloads).toBe(1);
    later(2);
    await read();
    expect(downloads).toBe(2);
  });

  it("waits four seconds for a slow host when there is a copy, and keeps what it sends in the end", async () => {
    await read();
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: new Date("2026-12-22T15:11:00Z") });
    let send = (_: Response) => {};
    answer = () => new Promise((resolve) => (send = resolve));
    const slow = read();
    let shown = false;
    void slow.then(() => (shown = true));
    await vi.advanceTimersByTimeAsync(3_900);
    expect(shown).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await slow).toEqual(["Dentist"]);
    send(new Response(feed("Optician")));
    await vi.advanceTimersByTimeAsync(10);
    expect(await read()).toEqual(["Optician"]);
    expect(downloads).toBe(2);
  });

  it.each([
    ["a busy host", () => new Response("busy", { status: 503 })],
    ["too many requests", () => new Response("slow down", { status: 429 })],
    ["a sign-in page in its place", () => new Response(PAGE)],
    ["no answer at all", () => Promise.reject(new TypeError("fetch failed"))],
  ])("keeps the last good copy through %s", async (_what, bad) => {
    await read();
    answer = bad;
    later(11);
    expect(await read()).toEqual(["Dentist"]);
    expect(await read()).toEqual(["Dentist"]);
    expect(downloads).toBe(2); // the failure is remembered for a minute
    answer = () => new Response(feed("Dentist, moved"));
    later(2);
    expect(await read()).toEqual(["Dentist, moved"]);
  });

  it("stops standing in after a day", async () => {
    await read();
    answer = () => new Response("busy", { status: 503 });
    later(23 * 60);
    expect(await read()).toEqual(["Dentist"]);
    later(2 * 60);
    expect(await read()).toBe(503);
  });

  it("lets go of the copy when the link is gone", async () => {
    await read();
    answer = () => new Response("gone", { status: 404 });
    later(11);
    expect(await read()).toBe(404);
  });

  it("says what a wrong link opened, and doesn't call it an empty calendar", async () => {
    answer = () => new Response(PAGE);
    expect(await read()).toBe(415);
  });

  it("asks the host itself for Settings' Test button", async () => {
    await read();
    answer = () => new Response(PAGE);
    expect(await read(true)).toBe(415); // the truth, for the person testing
    expect(await read()).toEqual(["Dentist"]); // and no harm to the calendar
  });
});
