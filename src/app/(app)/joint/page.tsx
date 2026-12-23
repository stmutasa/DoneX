"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { fetcher, keys, matchKey, tasksApi } from "@/lib/api";
import type { AlertState, SessionRole, Task } from "@/lib/types";
import { phoneZone, whenLabel } from "@/lib/format";
import { loadParser } from "@/lib/offline";
import { useMe } from "@/hooks/useMe";
import { Page } from "@/components/shell/Page";
import { EmptyState, LoadFailed, PageHeader, SkeletonRows } from "@/components/ui/Misc";
import { useToast } from "@/components/ui/Toast";
import { IconClock, IconPlus } from "@/components/ui/icons";
import { TaskEditor } from "@/components/tasks/TaskEditor";
import { TaskGroup, TaskList } from "@/components/tasks/TaskList";
import { Segmented } from "@/components/ui/Segmented";
import { cn } from "@/lib/utils";
import { JointCalendar, type CalendarMode } from "@/components/joint/JointCalendar";
import { DigestRow } from "@/components/joint/DigestRow";
import { WeekAheadRow } from "@/components/joint/WeekAheadRow";
import { AwayBanner } from "@/components/joint/AwayBanner";

const CAL_MODE_KEY = "donex.jointCal.mode";

/** What tagging them brings, going by whether their last alert arrived. */
function tagHint(theirName: string, alerts?: AlertState): string {
  if (alerts && !alerts.on) {
    return `${theirName} has no device signed up for alerts, so they’ll see it when they next open Ours.`;
  }
  if (alerts?.missed) return `The last alert to ${theirName} didn’t get through, so this one may not either.`;
  return `${theirName} gets a notification when you add it.`;
}

/** Its own component, so that typing doesn't draw the whole list and calendar again. */
function AddToOurs({
  myRole,
  theirName,
  theirAlerts,
  onAdded,
}: {
  myRole: SessionRole;
  theirName: string;
  theirAlerts?: AlertState;
  onAdded: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState("");
  // "" = nobody in particular; otherwise the role the new task is for.
  const [assignee, setAssignee] = useState<"" | SessionRole>("");
  const theirRole: SessionRole = myRole === "owner" ? "partner" : "owner";
  const home = useMe()?.tz || phoneZone();
  // What the owner adds from a trip is read by the one at home, so it stays on home time.
  const clock = myRole === "partner" ? phoneZone() : undefined;

  // The date Add would save, so a misread one is seen in time.
  const [parse, setParse] = useState<Awaited<ReturnType<typeof loadParser>> | null>(null);
  const when = useMemo(
    () => (parse && draft.trim() ? whenLabel(parse(draft, home, undefined, false, clock).draft) : ""),
    [parse, draft, home, clock],
  );

  const add = async () => {
    const value = draft.trim();
    if (!value) return;
    // Cleared at once, so the next item can be typed while this one saves.
    setDraft("");
    try {
      const { task } = await tasksApi.create({ quick: value, tz: clock, space: "joint", assignedTo: assignee || null });
      // The list is in date order, so it may land out of sight.
      if (task?.dueAt) toast.success(`Added “${task.title}” · ${whenLabel(task)}`);
      await onAdded();
    } catch (err) {
      setDraft((typed) => typed || value);
      toast.error(`Could not add “${value}”: ${err instanceof Error ? err.message : "try again"}`);
    }
  };

  return (
    <div className="mb-5 rounded-2xl border border-stroke bg-elev">
      <div className="flex items-center gap-2 px-3.5 py-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={() => void loadParser().then((parser) => setParse(() => parser)).catch(() => undefined)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void add();
            }
          }}
          placeholder="Add to our list… (“cake saturday 2pm”)"
          enterKeyHint="done"
          className="min-h-[44px] w-full bg-transparent text-[15px] text-ink outline-none placeholder:text-faint"
        />
        <button
          type="button"
          onClick={() => void add()}
          disabled={!draft.trim()}
          aria-label="Add to the joint list"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-sunrise text-on-accent disabled:opacity-40"
        >
          <IconPlus className="h-5 w-5" strokeWidth={2.2} />
        </button>
      </div>
      {when ? (
        <p className="flex animate-fade-in items-center gap-1 px-3.5 pb-2 text-[12px] font-medium text-accent">
          <IconClock className="h-3 w-3 shrink-0" />
          {when}
        </p>
      ) : null}
      <div className="border-t border-stroke px-3.5 py-2">
        <Segmented
          size="sm"
          ariaLabel="Who is this for"
          value={assignee}
          onChange={setAssignee}
          options={[
            { value: "" as const, label: "Either of us" },
            { value: myRole, label: "Me" },
            { value: theirRole, label: theirName },
          ]}
        />
        {assignee === theirRole ? (
          <p className="mt-1.5 text-[11.5px] text-faint">{tagHint(theirName, theirAlerts)}</p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The shared list. Identical for both people: the owner reaches it as one tab
 * among many; a partner session lives here. Attribution chips show who added
 * what, so "we're out of milk" has a culprit.
 */
export default function JointPage() {
  const { data, isLoading, mutate } = useSWR<{ tasks: Task[] }>(
    keys.tasks({ space: "joint", includeDone: true }),
    fetcher,
    { refreshInterval: 60_000 },
  );
  const me = useMe();

  const [editing, setEditing] = useState<Task | null>(null);
  const [tab, setTab] = useState<"list" | "calendar">("list");
  const [calMode, setCalMode] = useState<CalendarMode>("agenda");

  // Remembered per device, like the tab itself.
  useEffect(() => {
    try {
      const stored = localStorage.getItem(CAL_MODE_KEY);
      if (stored === "week" || stored === "month" || stored === "agenda") setCalMode(stored);
    } catch {
      /* per-device convenience only */
    }
  }, []);

  const pickCalMode = (m: CalendarMode) => {
    setCalMode(m);
    try {
      localStorage.setItem(CAL_MODE_KEY, m);
    } catch {
      /* per-device convenience only */
    }
  };

  // A grid wants the whole window; the agenda is happy beside the list.
  const gridTakesOver = calMode !== "agenda";

  const { mutate: globalMutate } = useSWRConfig();
  // The calendar beside the list shows dated joint tasks too, so any change
  // to the list (an add, a tick, an edit, the other person's changes)
  // refreshes it rather than leaving it stale for minutes.
  const seenList = useRef(false);
  useEffect(() => {
    if (!data) return;
    if (!seenList.current) {
      seenList.current = true;
      return;
    }
    void globalMutate(matchKey("/api/joint/calendar"));
  }, [data, globalMutate]);

  const tasks = useMemo(() => (data?.tasks ?? []).filter((t) => !t.parentId), [data]);
  const open = tasks.filter((t) => t.status !== "done");
  // Most recently finished first, so a mistaken tick is right there to undo.
  const done = tasks
    .filter((t) => t.status === "done")
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
    .slice(0, 20);

  const names = { owner: me?.ownerName || "Me", partner: me?.partnerName || "Partner" };
  const colors = { owner: me?.ownerColor, partner: me?.partnerColor };
  const myRole: SessionRole = me?.role ?? "owner";
  const theirName = myRole === "owner" ? names.partner : names.owner;
  const attribution = { ...names, colors };

  return (
    <Page width="wide">
      <PageHeader
        title="Ours"
        subtitle={`What ${names.owner} and ${names.partner} share.`}
      />

      <AwayBanner />

      <div className="mb-4 xl:hidden">
        <Segmented
          size="sm"
          ariaLabel="Joint view"
          value={tab}
          onChange={setTab}
          options={[
            { value: "list" as const, label: "List" },
            { value: "calendar" as const, label: "Calendar" },
          ]}
        />
      </div>

      <div
        className={cn(
          // One column no wider than the page, however long a title or link is.
          "grid grid-cols-1 gap-6 xl:gap-8",
          !gridTakesOver && "xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]",
        )}
      >
        <section className={cn(tab === "list" ? "block" : "hidden", gridTakesOver ? "xl:hidden" : "xl:block")}>
          <AddToOurs myRole={myRole} theirName={theirName} theirAlerts={me?.theirAlerts} onAdded={() => mutate()} />

          {isLoading ? (
            <SkeletonRows rows={4} />
          ) : !data ? (
            <LoadFailed what="the shared list" onRetry={() => void mutate()} />
          ) : open.length === 0 && done.length === 0 ? (
            <EmptyState
              emoji="💛"
              title="Nothing here yet"
              message="Add the first thing you two need to get done."
            />
          ) : (
            <>
              {open.length ? (
                <TaskGroup title="To do" count={open.length}>
                  <TaskList tasks={open} projects={[]} onOpen={setEditing} showProject={false} attribution={attribution} />
                </TaskGroup>
              ) : (
                <div className="mb-6 rounded-2xl border border-stroke bg-elev px-4 py-6 text-center">
                  <p className="text-[15px] font-medium text-ink">All done 🎉</p>
                  <p className="mt-1 text-[13px] text-muted">The shared list is clear.</p>
                </div>
              )}
              {done.length ? (
                <TaskGroup title="Done" count={done.length} tone="muted" collapsible defaultCollapsed>
                  <TaskList tasks={done} projects={[]} onOpen={setEditing} showProject={false} attribution={attribution} />
                </TaskGroup>
              ) : null}
            </>
          )}

          {/* Below the list, so they wait for it rather than being shoved down. */}
          <div className={isLoading ? "hidden" : undefined}>
            <DigestRow />
            <WeekAheadRow />
          </div>
        </section>

        <section className={cn(tab === "calendar" ? "block" : "hidden", "xl:block")}>
          <JointCalendar names={names} colors={colors} mode={calMode} onModeChange={pickCalMode} />
        </section>
      </div>

      <TaskEditor
        open={!!editing}
        // As the list has it now: the other one may change it while it is open.
        task={editing && (tasks.find((t) => t.id === editing.id) ?? editing)}
        onClose={() => setEditing(null)}
      />
    </Page>
  );
}
