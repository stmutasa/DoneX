// Tailwind drops what it can't make sense of without a word, and the page then
// simply lacks it: see-through bars, placeholders that stand still.
import fs from "fs";
import path from "path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { beforeAll, describe, expect, it } from "vitest";
import config from "../../tailwind.config";

const SRC = path.join(__dirname, "..");
const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx"));
const markup = files.map((f) => fs.readFileSync(path.join(SRC, f), "utf8")).join("\n");

let css = "";
beforeAll(async () => {
  const sheet = path.join(SRC, "app/globals.css");
  const plugin = tailwindcss({ ...config, content: [{ raw: markup, extension: "tsx" }] });
  css = (await postcss([plugin]).process(fs.readFileSync(sheet, "utf8"), { from: sheet })).css;
}, 60_000);

describe("the stylesheet", () => {
  it("has a rule for every faded theme colour in use", () => {
    const colours = Object.keys(config.theme!.extend!.colors as object).join("|");
    const faded = new Set(markup.match(new RegExp(`(?:[a-z-]+:)*(?:bg|text|border|ring|from|via|to)-(?:${colours})/\\d+`, "g")));
    expect(faded.size).toBeGreaterThan(5);
    const missing = [...faded].filter((name) => !css.includes(name.replace(/[:/]/g, "\\$&")));
    expect(missing).toEqual([]);
  });

  it("defines every animation it plays", () => {
    const played = [...css.matchAll(/animation:\s*([\w-]+)/g)].map((m) => m[1]).filter((name) => name !== "none");
    const defined = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
    expect(played).toContain("skeleton");
    expect(played.filter((name) => !defined.has(name))).toEqual([]);
  });
});
