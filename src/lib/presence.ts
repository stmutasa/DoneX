/** Which children to show while some are on their way out (see ui/Presence.tsx). */

type Keyed = { key: string | null };

/** More than this going at once is a new list, not removals: it just swaps. */
export const MAX_LEAVING = 12;

/**
 * The children present now, with each one that has gone since `shown` put back
 * after the neighbour it followed, so it leaves from where it was.
 */
export function withLeaving<T extends Keyed>(
  shown: T[],
  present: T[],
): { item: T; leaving: boolean }[] {
  const here = new Set(present.map((c) => c.key));
  const out = present.map((item) => ({ item, leaving: false }));
  if (shown.filter((c) => !here.has(c.key)).length > MAX_LEAVING) return out;
  shown.forEach((item, i) => {
    if (here.has(item.key)) return;
    let at = 0;
    for (let j = i - 1; j >= 0 && at === 0; j--) {
      at = out.findIndex((o) => o.item.key === shown[j].key) + 1;
    }
    out.splice(at, 0, { item, leaving: true });
  });
  return out;
}
