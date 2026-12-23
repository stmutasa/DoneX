import { describe, expect, it } from "vitest";
import { MAX_LEAVING, withLeaving } from "./presence";

const rows = (keys: string) => keys.split("").map((key) => ({ key }));
const text = (out: { item: { key: string | null }; leaving: boolean }[]) =>
  out.map((o) => (o.leaving ? `(${o.item.key})` : o.item.key)).join("");

describe("withLeaving", () => {
  it("shows the list as it is when nothing left", () => {
    expect(text(withLeaving(rows("abc"), rows("abc")))).toBe("abc");
    expect(text(withLeaving(rows(""), rows("abc")))).toBe("abc");
    expect(text(withLeaving(rows("abc"), rows("cabx")))).toBe("cabx");
  });

  it("keeps a removed child where it was", () => {
    expect(text(withLeaving(rows("abc"), rows("ac")))).toBe("a(b)c");
    expect(text(withLeaving(rows("abc"), rows("bc")))).toBe("(a)bc");
    expect(text(withLeaving(rows("abc"), rows("ab")))).toBe("ab(c)");
  });

  it("keeps neighbours that leave together in order", () => {
    expect(text(withLeaving(rows("abcd"), rows("ad")))).toBe("a(b)(c)d");
    expect(text(withLeaving(rows("abc"), rows("")))).toBe("(a)(b)(c)");
  });

  it("puts a removed child after its old neighbour when others moved or arrived", () => {
    expect(text(withLeaving(rows("abc"), rows("xcya")))).toBe("xcya(b)");
  });

  it("swaps a whole new list without animating every old row away", () => {
    const old = Array.from({ length: MAX_LEAVING + 1 }, (_, i) => ({ key: `old${i}` }));
    expect(text(withLeaving(old, rows("ab")))).toBe("ab");
    expect(withLeaving(old.slice(1), rows("ab"))).toHaveLength(MAX_LEAVING + 2);
  });
});
