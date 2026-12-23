"use client";

import { useMemo, useSyncExternalStore } from "react";

/** Looked at more often than it changes, so a minute that has turned shows soon. */
const CHECK_MS = 10_000;

const watching = new Set<() => void>();
const tell = () => watching.forEach((redraw) => redraw());
let timer = 0;

function watch(redraw: () => void) {
  if (!watching.size) {
    timer = window.setInterval(tell, CHECK_MS);
    // A sleeping phone's timers stand still: catch up as it wakes.
    document.addEventListener("visibilitychange", tell);
    window.addEventListener("focus", tell);
  }
  watching.add(redraw);
  return () => {
    watching.delete(redraw);
    if (watching.size) return;
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", tell);
    window.removeEventListener("focus", tell);
  };
}

const minute = () => Math.floor(Date.now() / 60_000);

/**
 * The time, to the minute, redrawing whatever uses it as it passes: "Tomorrow"
 * has to become "Today", and a task that falls due "Overdue", on a screen left
 * open. Null on the server and in the first paint, which has to match it.
 */
export function useNow(): Date | null {
  const at = useSyncExternalStore<number | null>(watch, minute, () => null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one Date per minute
  return useMemo(() => (at === null ? null : new Date()), [at]);
}
