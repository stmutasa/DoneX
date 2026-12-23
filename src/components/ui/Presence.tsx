"use client";

import { Children, cloneElement, isValidElement, useEffect, useReducer, useRef } from "react";
import type { ReactElement, ReactNode } from "react";
import { withLeaving } from "@/lib/presence";

/** Just over the longest leaving animation in globals.css. */
const LEAVE_MS = 210;
/** And over the arriving one. */
const ARRIVE_MS = 230;

type Child = ReactElement<{ "data-entering"?: string; "data-leaving"?: string }>;

/**
 * Animates its children in and out with CSS alone. A child that turns up later
 * gets `data-entering`; one that is removed stays for a moment, marked
 * `data-leaving`. Children there from the start just appear. Each child must be
 * a keyed DOM element; globals.css has the animations.
 *
 * A timer takes a leaving child away, not its animation's end event, so an
 * interrupted animation can't leave an invisible element swallowing taps.
 */
export function Presence({ children }: { children: ReactNode }) {
  const present = Children.toArray(children).filter((c): c is Child => isValidElement(c));
  const shown = useRef(present);
  const still = useRef(new Set(present.map((c) => c.key)));
  const timers = useRef(new Map<string | null, number>());
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  const all = withLeaving(shown.current, present);

  useEffect(() => {
    shown.current = all.map((c) => c.item);
    for (const { item, leaving } of all) {
      const timer = timers.current.get(item.key);
      if (leaving && timer === undefined) {
        still.current.delete(item.key);
        const done = () => {
          timers.current.delete(item.key);
          shown.current = shown.current.filter((c) => c.key !== item.key);
          refresh();
        };
        timers.current.set(item.key, window.setTimeout(done, LEAVE_MS));
      } else if (!leaving && timer !== undefined) {
        window.clearTimeout(timer);
        timers.current.delete(item.key);
      } else if (!leaving && !still.current.has(item.key)) {
        // Arrived by then. Left on, the mark would play again whenever a
        // re-sort moves the element.
        window.setTimeout(() => still.current.add(item.key), ARRIVE_MS);
      }
    }
  });

  useEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach((t) => window.clearTimeout(t));
      pending.clear();
    };
  }, []);

  return all.map(({ item, leaving }) =>
    leaving
      ? cloneElement(item, { "data-leaving": "" })
      : still.current.has(item.key)
        ? item
        : cloneElement(item, { "data-entering": "" }),
  );
}
