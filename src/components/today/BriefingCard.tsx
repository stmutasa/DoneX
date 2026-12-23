"use client";

import { useState } from "react";
import useSWR from "swr";
import { ApiError, assistantApi, fetcher, keys } from "@/lib/api";
import { awayOffset } from "@/lib/format";
import type { Briefing, Task } from "@/lib/types";
import { Button, IconButton } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Misc";
import { useToast } from "@/components/ui/Toast";
import { IconRefresh, IconSparkles } from "@/components/ui/icons";
import { AiNudge } from "./AiNudge";

export function BriefingCard({
  tasks,
  onFocusTask,
}: {
  tasks: Task[];
  onFocusTask?: (task: Task) => void;
}) {
  const offset = awayOffset();
  const { data, error, isLoading, mutate } = useSWR<{ briefing: Briefing }>(
    keys.briefing(offset),
    fetcher,
    // The card says it itself, once, rather than a toast on every visit.
    { onError: () => undefined },
  );
  const toast = useToast();
  const [dismissed, setDismissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const notConfigured = error instanceof ApiError && error.status === 409;

  if (notConfigured) {
    return dismissed ? null : <AiNudge onDismiss={() => setDismissed(true)} what="morning briefing" />;
  }

  const refresh = async () => {
    setRefreshing(true);
    try {
      await mutate(await assistantApi.briefing(offset, true), { revalidate: false });
    } catch (err) {
      // What is on the card stays: asking again would be paid for again.
      toast.error(err instanceof Error ? err.message : "Could not write the briefing");
    } finally {
      setRefreshing(false);
    }
  };

  if (error && !data) {
    // No connection is the offline banner's news.
    if (!(error instanceof ApiError)) return null;
    return (
      <section className="card flex items-center gap-3 p-4">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] text-ink">Couldn’t write today’s briefing.</p>
          <p className="mt-0.5 break-words text-[13px] text-muted">{error.message}</p>
        </div>
        <Button size="sm" onClick={refresh} loading={refreshing}>
          Try again
        </Button>
      </section>
    );
  }

  if (isLoading && !data) {
    return (
      // About as tall as a usual briefing, so the list below barely moves.
      <div className="card p-4">
        <Skeleton className="mb-3.5 h-6 w-32" />
        <div className="space-y-2.5">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-3/5" />
        </div>
        <Skeleton className="mt-3.5 h-8 w-40 rounded-full" />
      </div>
    );
  }
  if (!data?.briefing) return null;

  const briefing = data.briefing;
  const focus = briefing.focusTaskIds
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is Task => !!t);

  return (
    <section className="card animate-slide-up overflow-hidden p-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-accent">
          <IconSparkles className="h-3.5 w-3.5" />
        </span>
        <h2 className="flex-1 text-[13px] font-semibold uppercase tracking-[0.08em] text-faint">
          {briefing.greeting || "Your briefing"}
        </h2>
        <IconButton label="Refresh briefing" size="sm" onClick={refresh} disabled={refreshing}>
          <IconRefresh className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
        </IconButton>
      </div>

      <p className="text-[15px] leading-relaxed text-ink">{briefing.narrative}</p>

      {focus.length ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {focus.map((task) => (
            <button
              key={task.id}
              type="button"
              onClick={() => onFocusTask?.(task)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1.5 text-[13px] font-medium text-accent transition-transform active:scale-95"
            >
              <span className="truncate">{task.title}</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
