"use client";

import { useEffect, useState } from "react";
import { keptAnswer } from "@/lib/offline";

/**
 * `live`, or until it arrives, what the endpoint last answered today. For
 * cards above a list whose data comes from Google: landing a second after the
 * list, they would shove it down mid-tap.
 */
export function useKeptAnswer<T>(url: string, live: T | undefined): T | undefined {
  const [kept, setKept] = useState<T>();
  const waiting = live === undefined;
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    void keptAnswer<T>(url).then((answer) => {
      if (current) setKept(answer);
    });
    return () => {
      current = false;
    };
  }, [url, waiting]);
  return live ?? kept;
}
