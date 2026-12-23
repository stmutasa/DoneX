// The compression rule in next.config.mjs replaces the type a route sets, so it
// may only match routes that answer JSON and nothing else.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- Next ships this without types
import { pathToRegexp } from "next/dist/compiled/path-to-regexp";
import config from "../../next.config.mjs";

const API = path.join(__dirname, "../app/api");
const routes = (fs.readdirSync(API, { recursive: true }) as string[])
  .filter((file) => path.basename(file) === "route.ts")
  .map((file) => ({
    url: `/api/${path.dirname(file).replace(/\[(\w+)\]/g, "some-$1")}`,
    code: fs.readFileSync(path.join(API, file), "utf8"),
  }));

describe("compressing the answers", async () => {
  const rule = (await config.headers!()).find((r) => r.headers.some((h) => h.key === "Content-Type"))!;
  const matches = pathToRegexp(rule.source);

  it("covers the lists every screen loads", () => {
    for (const url of ["/api/tasks", "/api/notes", "/api/inbox", "/api/logbook", "/api/projects", "/api/joint/calendar", "/api/stats"]) {
      expect(matches.test(url), url).toBe(true);
      expect(routes.map((r) => r.url)).toContain(url);
    }
  });

  it("leaves alone every route that sends something else", () => {
    const other = routes.filter((r) => /content-type|text\/|new (Next)?Response\(|\.redirect\(/i.test(r.code));
    expect(other.map((r) => r.url)).toEqual(expect.arrayContaining(["/api/chat", "/api/backups", "/api/share/some-token", "/api/google/connect"]));
    expect(other.filter((r) => matches.test(r.url)).map((r) => r.url)).toEqual([]);
  });
});
