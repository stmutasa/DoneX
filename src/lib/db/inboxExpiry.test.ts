import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-expiry-"));
process.env.DATA_DIR = DIR;

const { getDb } = await import("@/lib/db");
const { inboxRepo, feedbackRepo } = await import("@/lib/db/repos");
const { expireStaleInbox } = await import("@/lib/ai/generate");

const DAY = 86_400_000;
const NOW = new Date("2026-12-10T15:00:00Z");
// The repos stamp rows with the clock, so it has to agree with NOW.
vi.useFakeTimers({ toFake: ["Date"], now: NOW });

afterAll(() => {
  vi.useRealTimers();
  fs.rmSync(DIR, { recursive: true, force: true });
});

beforeEach(() => {
  getDb().exec("DELETE FROM inbox_items");
});

/** An inbox item that landed `daysAgo` days before NOW. */
function landed(content: string, daysAgo: number) {
  const item = inboxRepo.create({ source: "sms", content, fromLabel: "Mom" })!;
  const at = new Date(NOW.getTime() - daysAgo * DAY).toISOString();
  getDb().prepare("UPDATE inbox_items SET created_at=? WHERE id=?").run(at, item.id);
  return item;
}

describe("expireStaleInbox", () => {
  it("clears what has waited a week, keeps what hasn't, and remembers why", () => {
    const old = landed("Call about the boiler", 7);
    const older = landed("Return the library book", 12);
    const fresh = landed("Pick up dry cleaning", 6.9);
    inboxRepo.setSuggestion(older.id, { action: "task", reason: "A chore", task: { title: "Return book" } });

    expect(expireStaleInbox(NOW)).toBe(2);
    expect(inboxRepo.get(old.id)?.status).toBe("dismissed");
    expect(inboxRepo.get(old.id)?.suggestion?.expired).toBe(true);
    const kept = inboxRepo.get(older.id)?.suggestion;
    expect(kept?.expired).toBe(true);
    expect(kept?.task?.title).toBe("Return book"); // the suggestion survives for History
    expect(inboxRepo.get(fresh.id)?.status).toBe("new");
    expect(feedbackRepo.list()).toHaveLength(0); // nothing is learned from expiry
  });

  it("gives a restored item a fresh week", () => {
    const item = landed("Book the vet", 9);
    expect(expireStaleInbox(NOW)).toBe(1);
    inboxRepo.restore(item.id);
    expect(inboxRepo.get(item.id)?.status).toBe("new");
    expect(expireStaleInbox(new Date(NOW.getTime() + 6 * DAY))).toBe(0);
    expect(expireStaleInbox(new Date(NOW.getTime() + 7 * DAY))).toBe(1);
  });

  it("clears every stale item, not just the newest hundred", () => {
    for (let i = 0; i < 130; i++) landed(`Old item ${i}`, 8);
    expect(expireStaleInbox(NOW)).toBe(130);
    expect(inboxRepo.newCount()).toBe(0);
  });
});
