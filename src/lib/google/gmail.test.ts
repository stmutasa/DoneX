// The hourly Gmail scan, against a made-up mailbox.
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-gmail-"));
process.env.DATA_DIR = DIR;

/** The mailbox, newest first, and what was asked of it. */
let mail: { id: string; subject: string; snippet: string }[] = [];
let asked: string[] = [];
vi.mock("@/lib/google/oauth", async (original) => ({
  ...(await original<object>()),
  isGoogleConnected: () => true,
  googleFetch: async (url: string) => {
    asked.push(url);
    const at = new URL(url);
    const id = at.pathname.split("/messages/")[1];
    if (!id) {
      const max = Number(at.searchParams.get("maxResults"));
      return Response.json({ messages: mail.slice(0, max).map((m) => ({ id: m.id })) });
    }
    const m = mail.find((x) => x.id === id)!;
    return Response.json({
      id,
      snippet: m.snippet,
      internalDate: String(Date.UTC(2026, 10, 1)),
      payload: { headers: [{ name: "Subject", value: m.subject }, { name: "From", value: "Ana <ana@example.com>" }] },
    });
  },
}));

const { getDb } = await import("@/lib/db");
const { inboxRepo } = await import("@/lib/db/repos");
const { scanGmail } = await import("@/lib/google/gmail");
const { snippetText } = await import("@/lib/google/snippet");

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));
beforeEach(() => {
  asked = [];
  getDb().exec("DELETE FROM inbox_items");
});

describe("scanGmail", () => {
  it("catches up on a backlog over the next scans, newest first, and never twice", async () => {
    mail = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, subject: `Mail ${i}`, snippet: "" }));
    const scan = () => scanGmail({ triage: false });
    expect(await scan()).toBe(25);
    expect(inboxRepo.has("gmail:m0")).toBe(true);
    expect(inboxRepo.has("gmail:m25")).toBe(false);
    // Dealing with them doesn't bring them back.
    for (const item of inboxRepo.list()) inboxRepo.resolve(item.id, "dismissed");
    expect([await scan(), await scan(), await scan()]).toEqual([25, 10, 0]);
    expect(getDb().prepare("SELECT COUNT(*) n FROM inbox_items").get()).toEqual({ n: 60 });
  });

  it("leaves out the mail triage would always dismiss, and keeps Updates", async () => {
    mail = [];
    await scanGmail({ triage: false });
    const q = new URL(asked[0]).searchParams.get("q");
    expect(q).toContain("-category:promotions -category:social");
    expect(q).not.toMatch(/(^|\s)category:/);
  });

  it("stores the preview as people wrote it", async () => {
    mail = [{ id: "a", subject: "Tom & Ana", snippet: "Don&#39;t forget: 5 &lt; 6 &amp; &quot;yes&quot;" }];
    await scanGmail({ triage: false });
    expect(inboxRepo.list()[0].content).toBe(`Tom & Ana — Don't forget: 5 < 6 & "yes"`);
  });
});

describe("snippetText", () => {
  it("unescapes once, and leaves what it doesn't know alone", () => {
    expect(snippetText("&amp;#39; &#x2019; &nbsp;&eacute; &#9999999; AT&T")).toBe("&#39; ’  &eacute; &#9999999; AT&T");
    expect(snippetText(undefined)).toBe("");
  });
});
