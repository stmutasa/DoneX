import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, expect, it } from "vitest";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "donex-health-"));
process.env.DATA_DIR = DIR;
const { GET } = await import("@/app/api/health/route");
const file = path.join(DIR, "donex.db");

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));

it("says no while the database can't be opened, and yes as soon as it can", async () => {
  fs.writeFileSync(file, "not a database ".repeat(20));
  const down = await GET();
  expect([down.status, await down.json()]).toEqual([503, { ok: false }]);

  fs.rmSync(file);
  const up = await GET();
  expect([up.status, (await up.json()).ok]).toEqual([200, true]);
});
