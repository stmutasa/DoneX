// One packing list per city: unticked for a new trip, untouched for the same one.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { ChecklistItem } from "@/lib/types";
import type { Trip } from "@/lib/trips";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-packing-"));
process.env.DATA_DIR = DIR;

let trips: Trip[] = [];
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), requireOwner: async () => null }));
vi.mock("@/lib/jointFeeds", () => ({ ownerTrips: async () => ({ trips, warning: null }) }));

const { notesRepo } = await import("@/lib/db/repos");
const { POST } = await import("./route");

afterAll(() => {
  vi.useRealTimers();
  fs.rmSync(DIR, { recursive: true, force: true });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const n of notesRepo.list()) notesRepo.remove(n.id);
});

const dallas = (start: string, end: string) =>
  ({ destination: "Dallas", start: `${start}T12:00:00.000Z`, end: `${end}T22:00:00.000Z`, offsetMinutes: null, legs: [] }) as unknown as Trip;
async function pack() {
  const res = await POST(new NextRequest("http://x/api/trips/packing", { method: "POST", body: "{}" }));
  const { noteId, again } = (await res.json()) as { noteId: string; again?: boolean };
  return { noteId, again, items: notesRepo.get(noteId)!.items };
}
const tick = (noteId: string, items: ChecklistItem[]) =>
  notesRepo.update(noteId, { items: items.map((i) => ({ ...i, done: true })) });
const ticked = (items: ChecklistItem[]) => items.filter((i) => i.done).length;

it("starts over for the next trip to the same city, and keeps what you added", async () => {
  vi.setSystemTime(new Date("2026-10-18T15:00:00Z"));
  trips = [dallas("2026-10-20", "2026-10-22")];
  const first = await pack();
  tick(first.noteId, [...first.items, { id: "own", text: "Running shoes", done: false }]);

  // the same trip, asked about twice and then with its flight moved an hour
  const same = await pack();
  expect(ticked(same.items)).toBe(same.items.length);
  trips = [{ ...trips[0], start: "2026-10-20T13:00:00.000Z" }];
  expect(ticked((await pack()).items)).toBe(same.items.length);

  vi.setSystemTime(new Date("2026-11-08T15:00:00Z"));
  trips = [dallas("2026-11-10", "2026-11-15")];
  const next = await pack();
  expect(next).toMatchObject({ noteId: first.noteId, again: true });
  expect(ticked(next.items)).toBe(0);
  expect(next.items.map((i) => i.text)).toContain("Running shoes");
  const clothes = (items: ChecklistItem[]) => items.filter((i) => /^clothes for/i.test(i.text)).map((i) => i.text);
  expect(clothes(next.items)).toHaveLength(1);
  expect(clothes(next.items)).not.toEqual(clothes(first.items));
});

it("keeps the ticks when the trip moves past its old end", async () => {
  const flight = (start: string, end: string) => [{ ...dallas("2026-10-20", "2026-10-20"), start, end }] as Trip[];
  const at = (day: string, hour: string) => `2026-10-${day}T${hour}:00:00.000Z`;
  for (const [askedAt, moved] of [
    [at("19", "15"), flight(at("20", "18"), at("20", "22"))], // later the same day, asked the day before
    [at("20", "17"), flight(at("20", "18"), at("20", "22"))], // … and once the old flight would have landed
    [at("19", "15"), flight(at("22", "12"), at("22", "16"))], // two days later
  ] as const) {
    for (const n of notesRepo.list()) notesRepo.remove(n.id);
    vi.setSystemTime(new Date(at("19", "15")));
    trips = flight(at("20", "12"), at("20", "16"));
    const first = await pack();
    tick(first.noteId, first.items);
    vi.setSystemTime(new Date(askedAt));
    trips = [...moved];
    const again = await pack();
    expect(again.again).toBeFalsy();
    expect(ticked(again.items)).toBe(first.items.length);
  }
});

it("tells an older list for this trip from one left over from an earlier trip", async () => {
  const old = () =>
    notesRepo.create({
      title: "Packing — Dallas",
      kind: "checklist",
      items: [{ id: "own", text: "Running shoes", done: true }],
      pinned: true,
    });
  trips = [dallas("2026-10-20", "2026-10-22")];

  vi.setSystemTime(new Date("2026-10-18T15:00:00Z"));
  old();
  expect(ticked((await pack()).items)).toBe(1);

  for (const n of notesRepo.list()) notesRepo.remove(n.id);
  vi.setSystemTime(new Date("2026-09-10T15:00:00Z"));
  old();
  vi.setSystemTime(new Date("2026-10-18T15:00:00Z"));
  const next = await pack();
  expect(next.again).toBe(true);
  expect(ticked(next.items)).toBe(0);
});
