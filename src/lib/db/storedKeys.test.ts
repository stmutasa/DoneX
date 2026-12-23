import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-keys-"));
process.env.DATA_DIR = DIR;

const { getDb, dropStoredKeys } = await import("@/lib/db");
const { settingsRepo } = await import("@/lib/db/repos");

afterAll(() => {
  fs.rmSync(DIR, { recursive: true, force: true });
});

describe("dropStoredKeys", () => {
  const stored = () =>
    getDb().prepare("SELECT value FROM settings WHERE key='app'").get() as { value: string };

  it("removes keys an older version stored, and leaves everything else alone", () => {
    settingsRepo.updateApp({
      ai: { openaiKey: "sk-old", anthropicKey: "sk-ant-old", customKey: "ck-old", model: "picked" },
    } as never);
    dropStoredKeys(getDb());
    expect(stored().value).not.toMatch(/-old|openaiKey|anthropicKey|customKey/);
    expect(settingsRepo.getApp().ai.model).toBe("picked");
  });

  it("writes nothing when there is nothing to remove", () => {
    const before = stored();
    // Not even an UPDATE that changes nothing: that waits for whoever is writing.
    const other = new Database(path.join(DIR, "donex.db"));
    other.exec("BEGIN IMMEDIATE");
    getDb().pragma("busy_timeout = 0");
    expect(() => dropStoredKeys(getDb())).not.toThrow();
    other.close();
    expect(stored()).toEqual(before);
  });
});
