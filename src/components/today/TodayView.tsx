"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { fetcher, keys } from "@/lib/api";
import type { Project, StatsSummary, Task } from "@/lib/types";
import { atTimeToday, awayOffset, greeting, isOverdue, longDateLine } from "@/lib/format";
import { useDisplayTimeZone } from "@/hooks/useDisplayTimeZone";
import { useNow } from "@/hooks/useNow";
import { isUrgent } from "@/lib/deadline";
import { rotatingSample, rotationSlot } from "@/lib/rotate";
import { Page } from "@/components/shell/Page";
import { Button } from "@/components/ui/Button";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/ui/Misc";
import { IconPlus } from "@/components/ui/icons";
import { TaskEditor } from "@/components/tasks/TaskEditor";
import { TaskGroup, TaskList } from "@/components/tasks/TaskList";
import { QuickAddSheet } from "@/components/tasks/QuickAdd";
import { BriefingCard } from "./BriefingCard";
import { CalendarStrip } from "./CalendarStrip";
import { TripCard } from "./TripCard";

const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** `opening`: the server's word for it, until this device's own clock is read. */
export function TodayView({
  opening,
}: {
  opening: { greeting: string; date: string; morning: boolean };
}) {
  const { data, error, isLoading, mutate } = useSWR<{ tasks: Task[] }>(
    keys.tasks({ view: "today", includeDone: true }),
    fetcher,
  );
  const {
    data: anytimeData,
    error: anytimeError,
    mutate: mutateAnytime,
  } = useSWR<{ tasks: Task[] }>(
    keys.tasks({ view: "anytime", excludeProjects: true }),
    fetcher,
  );
  const { data: projectData, mutate: mutateProjects } = useSWR<{ projects: Project[] }>(keys.projects(), fetcher);
  const { data: stats } = useSWR<StatsSummary>(keys.stats(), fetcher);

  const [editing, setEditing] = useState<Task | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const now = useNow();

  const projects = projectData?.projects ?? [];
  // Project work lives on the Projects tab — except when it's about to bite:
  // overdue, due today, or a deadline landing by tomorrow.
  // All-day dates are read in the app's zone once it is known; re-group then.
  const displayTz = useDisplayTimeZone();
  // Away from home the server's Today still ends at midnight there. What is
  // left of this phone's own day waits at the top of Upcoming: bring it over.
  const away = !!now && !!displayTz && awayOffset(now) !== undefined;
  const { data: later } = useSWR<{ tasks: Task[] }>(away ? keys.tasks({ view: "upcoming" }) : null, fetcher);
  const all = useMemo(
    () =>
      [
        ...(data?.tasks ?? []),
        ...(away ? (later?.tasks ?? []).filter((t) => atTimeToday(t, now) && !data?.tasks.some((o) => o.id === t.id)) : []),
      ].filter(
        (t) =>
          !t.parentId && (!t.projectId || isUrgent(t, displayTz ?? deviceTz, now ?? undefined)),
      ),
    [data, later, away, now, displayTz],
  );

  const { overdue, today, done } = useMemo(() => {
    const o: Task[] = [];
    const t: Task[] = [];
    const d: Task[] = [];
    for (const task of all) {
      if (task.status === "done") d.push(task);
      else if (isOverdue(task.dueAt, task.allDay)) o.push(task);
      else t.push(task);
    }
    return { overdue: o, today: t, done: d };
  }, [all, displayTz]);

  const anytime = useMemo(
    () =>
      (anytimeData?.tasks ?? []).filter((t) => !t.parentId && t.status !== "done"),
    [anytimeData],
  );
  // A different handful every few hours, steady in between.
  const slot = rotationSlot(3, now ?? undefined);
  const anytimeShown = useMemo(() => rotatingSample(anytime, 8, slot), [anytime, slot]);

  const streak = stats?.streakDays ?? 0;
  const empty = !isLoading && overdue.length === 0 && today.length === 0;
  // A failed load is not an empty day. A failed Anytime list alone only
  // matters when it would otherwise read as "Nothing on today".
  const failed =
    (!!error && !data) || (!!anytimeError && !anytimeData && empty && done.length === 0);

  // The top of the page belongs to whatever is useful right now: the briefing
  // leads in the morning, then steps aside for the list itself.
  const leadWith = now ? now.getHours() < 12 : opening.morning;

  return (
    <Page
      header={
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
              {now ? greeting(now) : opening.greeting}
            </h1>
            <p className="mt-1 text-[14px] text-muted">{now ? longDateLine(now) : opening.date}</p>
          </div>
          {streak >= 2 ? (
            <span className="mt-1 shrink-0 rounded-full bg-accent-soft px-3 py-1.5 text-[13px] font-medium text-accent">
              🔥 {streak}
            </span>
          ) : null}
        </header>
      }
      // Always a node: with none, Page is a different tree, and the whole page
      // would mount twice. On a phone it waits for the list it sits under,
      // which would otherwise shove it down the screen on arriving.
      aside={
        <div className={isLoading && !leadWith ? "hidden xl:block" : undefined}>
          <BriefingCard tasks={all} onFocusTask={setEditing} />
        </div>
      }
      asideLeads={leadWith}
    >
      <div className="mb-6 empty:hidden">
        <TripCard />
        <CalendarStrip />
      </div>

      {isLoading ? (
        <SkeletonRows rows={4} />
      ) : failed ? (
        <LoadFailed
          what="your tasks"
          onRetry={() => {
            void mutate();
            void mutateAnytime();
            void mutateProjects();
          }}
        />
      ) : empty && done.length === 0 && anytime.length === 0 ? (
        <EmptyState
          emoji="🌤️"
          title="Nothing on today"
          message="A clear day. Add something small, or just enjoy it."
          action={
            <Button variant="primary" icon={<IconPlus className="h-4 w-4" />} onClick={() => setQuickOpen(true)}>
              Add a task
            </Button>
          }
        />
      ) : (
        <>
          {overdue.length ? (
            <TaskGroup title="Overdue" count={overdue.length} tone="danger">
              <TaskList tasks={overdue} projects={projects} onOpen={setEditing} />
            </TaskGroup>
          ) : null}

          {today.length ? (
            <TaskGroup title="Today" count={today.length}>
              <TaskList tasks={today} projects={projects} onOpen={setEditing} />
            </TaskGroup>
          ) : null}

          {empty && done.length ? (
            <div className="mb-6 rounded-2xl border border-stroke bg-elev px-4 py-6 text-center">
              <p className="text-[15px] font-medium text-ink">All clear for today 🎉</p>
              <p className="mt-1 text-[13px] text-muted">
                {done.length} done. That’s a good day’s work.
              </p>
            </div>
          ) : null}

          {anytime.length ? (
            <TaskGroup
              title={empty ? "Anytime — pick something" : "Anytime"}
              count={anytime.length}
              tone="muted"
            >
              <TaskList tasks={anytimeShown} projects={projects} onOpen={setEditing} />
              {anytime.length > anytimeShown.length ? (
                <div className="mt-2 flex items-center justify-between gap-3 px-1">
                  <span className="text-[12px] text-faint">
                    A different few every few hours
                  </span>
                  <Link href="/upcoming" className="shrink-0 text-[13px] font-medium text-accent">
                    See all {anytime.length}
                  </Link>
                </div>
              ) : null}
            </TaskGroup>
          ) : null}

          {done.length ? (
            <TaskGroup title="Done today" count={done.length} tone="muted" collapsible defaultCollapsed>
              <TaskList tasks={done} projects={projects} onOpen={setEditing} />
            </TaskGroup>
          ) : null}
        </>
      )}

      <TaskEditor open={!!editing} task={editing} onClose={() => setEditing(null)} />
      <QuickAddSheet open={quickOpen} onClose={() => setQuickOpen(false)} />
    </Page>
  );
}
