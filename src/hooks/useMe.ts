"use client";

import useSWR from "swr";
import { fetcher, keys } from "@/lib/api";
import type { Me } from "@/lib/types";

/** Who is signed in. The page brings the answer along (Providers) and the
 *  shell keeps it current, so reading it here asks for nothing. */
export function useMe(): Me | undefined {
  return useSWR<Me>(keys.me(), fetcher, { revalidateIfStale: false }).data;
}
