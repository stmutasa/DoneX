"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ApiError, assistantApi, fetcher, keys } from "@/lib/api";
import type { StatsSummary, WeeklyReview } from "@/lib/types";
import { keyToDate, longDateLine, weekRangeLabel } from "@/lib/format";
import { Page } from "@/components/shell/Page";
import { LoadFailed, PageHeader, Skeleton } from "@/components/ui/Misc";
import { useToast } from "@/components/ui/Toast";
import { Button, IconButton } from "@/components/ui/Button";
import { IconRefresh, IconSparkles } from "@/components/ui/icons";
import { AiNudge } from "@/components/today/AiNudge";
import { StreakRing } from "@/components/review/StreakRing";
import { WeekChart } from "@/components/review/WeekChart";

export default function ReviewPage() {
  // The weekly push names the week it was about, which by the time it is
  // tapped may no longer be this one.
  const weekParam = useSearchParams()?.get("week") ?? "";
  const linkedWeek = /^\d{4}-W\d{2}$/.test(weekParam) ? weekParam : null;
  const reviewKey = linkedWeek ? `${keys.review()}?week=${linkedWeek}` : keys.review();

  const {
    data: stats,
    error: statsError,
    mutate: mutateStats,
  } = useSWR<StatsSummary>(keys.stats(), fetcher);
  const {
    data: reviewData,
    error: reviewError,
    isLoading: reviewLoading,
    mutate: mutateReview,
  } = useSWR<{ review: WeeklyReview }>(reviewKey, fetcher, {
    // The page says it itself, once, rather than a toast on every visit.
    onError: () => undefined,
  });
  const toast = useToast();

  const [dismissed, setDismissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const week = stats?.week ?? [];
  const doneLast7 = week.reduce((sum, d) => sum + d.done, 0);
  const review = reviewData?.review;
  const needsAi = reviewError instanceof ApiError && reviewError.status === 409;

  const refresh = async () => {
    setRefreshing(true);
    try {
      const next = linkedWeek
        ? await fetcher<{ review: WeeklyReview }>(`${keys.review(true)}&week=${linkedWeek}`)
        : await assistantApi.review(true);
      await mutateReview(next, { revalidate: false });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not write the review");
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title="Your week"
        subtitle={review ? weekRangeLabel(review.weekKey) : "How things have been going."}
      />

      {statsError && !stats ? (
        <LoadFailed what="your numbers" onRetry={() => void mutateStats()} />
      ) : (
        <>
          <section className="card mb-4 flex flex-col items-center gap-4 p-6 sm:flex-row sm:gap-8">
            {stats ? (
              <StreakRing days={stats.streakDays} />
            ) : (
              <Skeleton className="h-[148px] w-[148px] rounded-full" />
            )}
            <div className="grid w-full flex-1 grid-cols-3 gap-2">
              <StatTile label="Done, last 7 days" value={stats && doneLast7} />
              <StatTile label="Open now" value={stats?.totalOpen} />
              <StatTile label="Overdue now" value={stats?.overdue} tone="warn" />
            </div>
          </section>

          <section className="card mb-4 p-5">
            <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-ink">
              Tasks completed each day
            </h2>
            {stats ? (
              <>
                <p className="mb-3 text-[13px] text-muted">
                  {doneLast7 === 0
                    ? "No completions logged in the last seven days."
                    : `${doneLast7} in the last seven days.`}
                </p>
                <WeekChart week={week} />
              </>
            ) : (
              <>
                <Skeleton className="mb-3 h-[19px] w-40" />
                <Skeleton className="h-[136px] w-full rounded-2xl" />
              </>
            )}
          </section>
        </>
      )}

      {needsAi ? (
        dismissed ? null : (
          <AiNudge onDismiss={() => setDismissed(true)} what="weekly review" />
        )
      ) : reviewLoading && !review ? (
        <div className="card space-y-2.5 p-5">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-5/6" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      ) : review ? (
        <section className="card animate-slide-up p-5">
          <div className="mb-2 flex items-center gap-2">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-accent">
              <IconSparkles className="h-3.5 w-3.5" />
            </span>
            <h2 className="flex-1 text-[13px] font-semibold uppercase tracking-[0.08em] text-faint">
              Reflection
            </h2>
            <IconButton label="Regenerate review" size="sm" onClick={refresh} disabled={refreshing}>
              <IconRefresh className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
            </IconButton>
          </div>

          <p className="text-[15px] leading-relaxed text-ink">{review.narrative}</p>

          {review.bestDay ? (
            <p className="mt-3 text-[13px] text-muted">
              Best day: <span className="font-medium text-ink">{longDateLine(keyToDate(review.bestDay))}</span>
            </p>
          ) : null}

          {review.suggestions?.length ? (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {review.suggestions.map((s, i) => (
                <span
                  key={`${s}-${i}`}
                  className="rounded-full bg-accent-soft px-3 py-1.5 text-[13px] font-medium text-accent"
                >
                  {s}
                </span>
              ))}
            </div>
          ) : null}
        </section>
      ) : reviewError ? (
        // Nothing saved and the write failed; it isn't retried on its own today.
        <section className="card flex items-center gap-3 p-5">
          <div className="min-w-0 flex-1">
            <p className="text-[14px] text-ink">Couldn’t write this week’s review.</p>
            {reviewError instanceof ApiError ? (
              <p className="mt-0.5 break-words text-[13px] text-muted">{reviewError.message}</p>
            ) : null}
          </div>
          <Button size="sm" onClick={refresh} loading={refreshing}>
            Try again
          </Button>
        </section>
      ) : null}
    </Page>
  );
}

function StatTile({
  label,
  value,
  tone = "default",
}: {
  label: string;
  /** Not in yet: a placeholder. */
  value: number | undefined;
  tone?: "default" | "warn";
}) {
  return (
    <div className="rounded-2xl border border-stroke bg-sunken px-3 py-3 text-center">
      {value === undefined ? (
        <Skeleton className="mx-auto h-7 w-10" />
      ) : (
        <div
          className={
            tone === "warn" && value > 0
              ? "text-[26px] font-semibold leading-none text-warn"
              : "text-[26px] font-semibold leading-none text-ink"
          }
        >
          {value}
        </div>
      )}
      <div className="mt-1.5 text-[11.5px] leading-tight text-muted">{label}</div>
    </div>
  );
}
