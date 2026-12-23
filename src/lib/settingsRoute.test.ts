// Saving settings changes what was sent and nothing else, the AI choice least of all.
import fs from "fs";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// A throwaway data directory per run, so the real one is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-settings-"));
process.env.DATA_DIR = DIR;
Object.assign(process.env, { ANTHROPIC_API_KEY: "test-a", OPENAI_API_KEY: "test-o", CUSTOM_AI_API_KEY: "test-c" });

vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), requireOwner: async () => null }));

/** Both companies have something newer than what is in use. */
const asked: string[] = [];
vi.stubGlobal("fetch", async (url: string | URL) => {
  asked.push(String(url));
  const id = String(url).includes("anthropic") ? "claude-test-2" : "gpt-test-2";
  return Response.json({ data: [{ id, created: 2 }] });
});

const { getDb } = await import("@/lib/db");
const { settingsRepo } = await import("@/lib/db/repos");
const { PATCH } = await import("@/app/api/settings/route");

const save = (body: object) =>
  PATCH(new NextRequest("http://localhost/api/settings", { method: "PATCH", body: JSON.stringify(body) }));

const CHOSEN = {
  provider: "anthropic", model: "claude-test",
  fallbackProvider: "openai", fallbackModel: "gpt-test", fallbackModelPinned: "gpt-test",
} as const;
/** Not picked by hand, so another look at either company's list would move it. */
const AUTO = { ...CHOSEN, model: "", fallbackModelPinned: "" };

beforeEach(() => {
  asked.length = 0;
  getDb().exec("DELETE FROM settings");
});

afterAll(() => {
  fs.rmSync(DIR, { recursive: true, force: true });
});

describe("saving settings", () => {
  it.each([
    ["chosen by hand", CHOSEN],
    ["on Auto", AUTO],
  ])("leaves the AI provider, model and backup alone when something else is saved (%s)", async (_how, ai) => {
    const before = settingsRepo.updateApp({ ai }).ai;
    const others = {
      tz: "America/Chicago",
      features: { nearby: true },
      voice: { rate: 1.2 },
      notifications: { briefingTime: "06:45" },
      google: { gmailScanEnabled: true },
      smsCaptureEnabled: false,
      joint: { ownerDigestTime: "08:00" },
    };
    for (const [part, value] of Object.entries(others)) {
      expect((await save({ [part]: value })).status, part).toBe(200);
      expect(settingsRepo.getApp(), part).toMatchObject({ [part]: value, ai: before });
    }
    expect(asked).toEqual([]);
  });

  it("moves a backup on Custom along with that provider's own two boxes", async () => {
    settingsRepo.updateApp({
      ai: { ...CHOSEN, customBaseUrl: "https://first.test/v1", fallbackProvider: "custom", fallbackModel: "first-model", fallbackModelPinned: "" },
    });
    const backup = async (ai: object) => (await (await save({ ai })).json()).ai.fallbackModel;
    expect(await backup({ customBaseUrl: "https://second.test/v1" })).toBe("gpt-test-2"); // that host's newest
    expect(await backup({ customModel: "typed-model" })).toBe("typed-model");
    settingsRepo.updateApp({ ai: { fallbackModelPinned: "pinned-model", fallbackModel: "pinned-model" } });
    expect(await backup({ customModel: "another-model" })).toBe("pinned-model");
  });

  it("refuses an AI key that is pasted in, and changes nothing for it", async () => {
    const before = settingsRepo.updateApp({ ai: CHOSEN }).ai;
    for (const field of ["openaiKey", "anthropicKey", "geminiKey", "customKey"]) {
      const res = await save({ ai: { [field]: "sk-pasted" } });
      expect(res.status, field).toBe(400);
      expect(await res.text(), field).not.toContain("sk-pasted");
      expect(settingsRepo.getApp().ai, field).toEqual(before);
    }
  });
});
