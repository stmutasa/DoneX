"use client";

import { useEffect } from "react";
import type { ReactNode } from "react";
import { SWRConfig, useSWRConfig } from "swr";
import { ApiError, fetcher, keys } from "@/lib/api";
import type { Me } from "@/lib/types";
import { ToastProvider, useToast } from "@/components/ui/Toast";
import { ConfirmProvider } from "@/components/ui/Confirm";
import { ThemeProvider } from "./ThemeProvider";
import { UpdateBanner } from "./UpdateBanner";
// Capture the install prompt app-wide: browsers fire it once per page load,
// usually long before Settings (where the Install button lives) is opened.
import "@/hooks/useInstallPrompt";

/** Quietly expected statuses that pages handle with their own inline UI.
 *  403 = a partner session touching an owner surface — by design, not news. */
const SILENT = new Set([401, 403, 409]);

function SWRBridge({ me, children }: { me?: Me; children: ReactNode }) {
  const toast = useToast();
  return (
    <SWRConfig
      value={{
        fetcher,
        fallback: me ? { [keys.me()]: me } : {},
        revalidateOnFocus: true,
        shouldRetryOnError: false,
        dedupingInterval: 1500,
        onError: (err: unknown) => {
          if (err instanceof ApiError && SILENT.has(err.status)) return;
          // The offline banner already says it, once.
          if (navigator.onLine === false) return;
          if (err instanceof Error) toast.error(err.message);
        },
      }}
    >
      {children}
    </SWRConfig>
  );
}

function ServiceWorker() {
  const { mutate } = useSWRConfig();
  // On a slow signal the worker answers with a kept copy, and says so here once
  // the real answer is in and differs.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const newer: unknown = e.data?.newer;
      if (typeof newer === "string") void mutate(newer);
      // A tapped alert loads its page afresh, except where that would drop
      // words half typed on that very page: there it only asks for what is new.
      if (typeof e.data?.tapped === "string") {
        const field = document.activeElement;
        const typing =
          window.location.pathname + window.location.search === e.data.tapped &&
          (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
          field.value !== "";
        e.ports[0]?.postMessage(typing);
        if (typing) void mutate(() => true);
      }
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [mutate]);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const t = window.setTimeout(() => {
      navigator.serviceWorker
        // The build id in the URL makes each deploy a distinct script, so the
        // browser installs the new worker instead of keeping the byte-identical
        // old one; updateViaCache stops the HTTP cache short-circuiting that.
        .register(`/sw.js?v=${process.env.NEXT_PUBLIC_BUILD_ID ?? "dev"}`, {
          updateViaCache: "none",
        })
        .catch(() => undefined);
    }, 1200);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}

export function Providers({ me, children }: { me?: Me; children: ReactNode }) {
  return (
    <ThemeProvider>
      <ToastProvider>
        <ConfirmProvider>
          <SWRBridge me={me}>
            <ServiceWorker />
            <UpdateBanner />
            {children}
          </SWRBridge>
        </ConfirmProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
