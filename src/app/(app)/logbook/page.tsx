"use client";

import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { ApiError, fetcher, keys, logbookApi, matchKey } from "@/lib/api";
import type { LogbookDay } from "@/lib/types";
import { dayHeading, onThisClock, timeLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Page } from "@/components/shell/Page";
import { Button } from "@/components/ui/Button";
import { EmptyState, LoadFailed, PageHeader, SkeletonRows } from "@/components/ui/Misc";
import { useToast } from "@/components/ui/Toast";
import { IconCheck } from "@/components/ui/icons";

/** "Show older" goes three times further back each time. */
const FIRST_DAYS = 60;

/** Days off screen are laid out only when scrolled to; this is their height. */
const dayStyle = (rows: number) => ({
  contentVisibility: "auto" as const,
  containIntrinsicSize: `auto ${20 + rows * 56}px`,
});

export default function LogbookPage() {
  const toast = useToast();
  const { mutate: globalMutate } = useSWRConfig();
  const [span, setSpan] = useState(FIRST_DAYS);
  const { data, isLoading, mutate } = useSWR<{ days: LogbookDay[]; more: boolean }>(
    keys.logbook(span),
    fetcher,
    { keepPreviousData: true },
  );
  const [busy, setBusy] = useState<string | null>(null);

  /**
   * Untick a logged completion. Exactly the tapped entry leaves the log; a
   * one-off it left done goes back on the open list, a repeat keeps its date.
   */
  const restore = async ({ id, title }: LogbookDay["entries"][number]) => {
    if (busy) return;
    setBusy(id);
    try {
      const { task, reopened } = await logbookApi.remove(id);
      // The row goes at once. While older days are still loading, `data` is what's on screen.
      void mutate(
        (d = data) =>
          d && {
            ...d,
            days: d.days
              .map((day) => ({ ...day, entries: day.entries.filter((e) => e.id !== id) }))
              .filter((day) => day.entries.length > 0),
          },
      );
      void globalMutate(matchKey("/api/tasks", "/api/stats"));
      toast.success(
        task?.recurrence
          ? `Removed from the log — “${title}” keeps its next date`
          : reopened
            ? `“${title}” is ${task?.parentId ? "open again" : "back on your list"}`
            : "Removed from the log",
      );
    } catch (err) {
      // The task itself may have been deleted since; the log entry outlives it.
      if (err instanceof ApiError && err.status === 404) {
        toast.error("That task no longer exists, so there's nothing to restore");
      } else {
        toast.error(err instanceof Error ? err.message : "Could not restore that");
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <Page>
      <PageHeader
        title="Logbook"
        subtitle="What you’ve finished outside your projects, day by day. Tap a tick to put one back."
      />

      {isLoading && !data ? (
        <SkeletonRows rows={5} />
      ) : !data ? (
        <LoadFailed what="your logbook" onRetry={() => void mutate()} />
      ) : data.days.length === 0 && !data.more ? (
        <EmptyState
          emoji="🌱"
          title="Nothing completed yet"
          message="Finished tasks will build your history here."
        />
      ) : (
        onThisClock(data.days).map((day) => (
          <section key={day.dateLocal} className="mb-6" style={dayStyle(day.entries.length)}>
            <div className="mb-2 flex items-center gap-2 px-1">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-muted">
                {dayHeading(day.dateLocal)}
              </h2>
              <span className="text-[12px] font-medium text-faint">{day.entries.length}</span>
            </div>

            <ul className="space-y-1.5">
              {day.entries.map((entry) => (
                <li
                  key={entry.id}
                  className={cn(
                    "flex min-h-[44px] items-center gap-3 rounded-2xl border border-stroke bg-elev px-3 py-2.5 transition-opacity",
                    busy === entry.id && "opacity-50",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void restore(entry)}
                    disabled={busy !== null}
                    aria-label={`Restore “${entry.title}” to your list`}
                    title="Put this back on your list"
                    className="group -m-2 grid h-11 w-11 shrink-0 place-items-center rounded-full"
                  >
                    <span className="grid h-[22px] w-[22px] place-items-center rounded-full bg-sunrise text-on-accent transition-colors group-hover:bg-transparent group-hover:text-transparent group-hover:ring-2 group-hover:ring-inset group-hover:ring-stroke-strong">
                      <IconCheck className="h-3 w-3" strokeWidth={3} />
                    </span>
                  </button>
                  <span className="min-w-0 flex-1 text-[15px] leading-snug text-ink">
                    {entry.title}
                  </span>
                  <span className="shrink-0 text-[12px] text-faint">
                    {timeLabel(entry.completedAt)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      {data?.more ? (
        <Button block loading={isLoading} onClick={() => setSpan((d) => d * 3)}>
          Show older
        </Button>
      ) : null}
    </Page>
  );
}
