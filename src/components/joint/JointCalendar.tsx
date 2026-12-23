"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/api";
import type { CalendarEvent, Task } from "@/lib/types";
import { hueSoftVar, hueVar, normalizeJointColor, type JointColorId } from "@/lib/jointColors";
import { dayHeading, timeLabel } from "@/lib/format";
import {
  dateOf,
  dayKeyOf,
  itemsByDay,
  keyOf,
  layoutLanes,
  segmentOn,
  spanOf,
  type DayItems,
  type Segment,
} from "@/lib/calendarDays";
import { addDaysToDateKey, cn } from "@/lib/utils";
import { useDisplayTimeZone } from "@/hooks/useDisplayTimeZone";
import { useNow } from "@/hooks/useNow";
import { useIsWideScreen } from "@/hooks/useMediaQuery";
import { useMe } from "@/hooks/useMe";
import { Segmented } from "@/components/ui/Segmented";
import { Sheet } from "@/components/ui/Sheet";
import { SkeletonRows } from "@/components/ui/Misc";
import { IconChevronLeft, IconChevronRight } from "@/components/ui/icons";

interface Entry extends CalendarEvent {
  who: "owner" | "partner";
}

interface Payload {
  events: Entry[];
  tasks: Task[];
  warnings: string[];
  from: string;
  days?: number;
  /** the local date the window starts on, as asked for */
  fromKey?: string;
}

/** What each day on screen holds, keyed and ordered by date. */
type ByDay = Map<string, DayItems<Entry, Task>>;

/** Each person's resolved color, defaults blue (owner) / pink (partner). */
interface WhoColors {
  owner: JointColorId;
  partner: JointColorId;
}

const dotStyle = (c: JointColorId): CSSProperties => ({ background: hueVar(c) });
const blockColors = (c: JointColorId): CSSProperties => ({
  background: hueSoftVar(c),
  borderColor: hueVar(c),
});

export type CalendarMode = "agenda" | "week" | "month";

// ── Dates ──────────────────────────────────────────────────────────────────
// Local time throughout, keyed YYYY-MM-DD so a range survives the round trip
// to the server (which resolves it against the account's timezone).

function startOfWeek(key: string): string {
  const d = dateOf(key);
  return keyOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()));
}

/** First cell of a month grid: the Sunday on or before the 1st. */
function startOfMonthGrid(key: string): string {
  const d = dateOf(key);
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  return keyOf(new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay()));
}

/** The window a mode shows. */
function rangeFor(mode: CalendarMode, anchor: string): { from: string; days: number } {
  if (mode === "week") return { from: startOfWeek(anchor), days: 7 };
  if (mode === "month") return { from: startOfMonthGrid(anchor), days: 42 };
  return { from: anchor, days: 7 };
}

/** How the arrows step: a month at a time in month view, a week otherwise. */
function stepAnchor(mode: CalendarMode, anchor: string, dir: 1 | -1): string {
  if (mode === "month") {
    const d = dateOf(anchor);
    return keyOf(new Date(d.getFullYear(), d.getMonth() + dir, 1));
  }
  return addDaysToDateKey(anchor, dir * 7);
}

function rangeLabel(mode: CalendarMode, anchor: string): string {
  if (mode === "month") {
    return dateOf(anchor).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  }
  const { from, days } = rangeFor(mode, anchor);
  const start = dateOf(from);
  const end = dateOf(addDaysToDateKey(from, days - 1));
  const sameMonth = start.getMonth() === end.getMonth();
  const startText = start.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const endText = end.toLocaleDateString("en-US", {
    month: sameMonth ? undefined : "short",
    day: "numeric",
  });
  return `${startText} – ${endText}, ${end.getFullYear()}`;
}

/** "9:00 AM – 10:00 AM", with the days named when it runs past midnight. */
function whenOf(e: CalendarEvent): string {
  const { first, last } = spanOf(e);
  if (e.allDay) {
    if (first === last) return "All day";
    const day = (k: string) => dateOf(k).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `${day(first)} – ${day(last)}`;
  }
  if (first === last) return `${timeLabel(e.start)} – ${timeLabel(e.end)}`;
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { weekday: "short" });
  return `${day(e.start)} ${timeLabel(e.start)} – ${day(e.end)} ${timeLabel(e.end)}`;
}

/**
 * The couple calendar: an agenda list, a week grid, or a month grid, over a
 * window you can walk forwards and back. `mode` is owned by the page so a
 * desktop can hand the grid the whole width.
 */
export function JointCalendar({
  names,
  colors,
  mode,
  onModeChange,
}: {
  names: { owner: string; partner: string };
  colors?: { owner?: string; partner?: string };
  mode: CalendarMode;
  onModeChange: (m: CalendarMode) => void;
}) {
  const who: WhoColors = {
    owner: normalizeJointColor(colors?.owner, "blue"),
    partner: normalizeJointColor(colors?.partner, "pink"),
  };

  const now = useNow();
  const today = now && keyOf(now);
  /** Where you have walked to; null follows today, over midnight too. */
  const [walked, setWalked] = useState<string | null>(null);
  const anchor = walked ?? today;
  const goTo = (key: string) => setWalked(key === today ? null : key);
  const [selected, setSelected] = useState<Entry | null>(null);

  const { from, days } = rangeFor(mode, anchor ?? "1970-01-01");
  const { data, error, mutate } = useSWR<Payload>(
    anchor ? `/api/joint/calendar?from=${from}&days=${days}` : null,
    fetcher,
    { refreshInterval: 5 * 60_000, keepPreviousData: true },
  );
  // keepPreviousData leaves the last window on screen while the next loads.
  const stale = !!data && data.fromKey !== undefined && (data.fromKey !== from || data.days !== days);
  const failed = !!error && (!data || stale);

  // The agenda keeps showing the window it has; a grid already draws the new one.
  const start = mode === "agenda" ? (data?.fromKey ?? from) : from;
  const length = mode === "agenda" ? (data?.days ?? days) : days;
  const zone = useDisplayTimeZone();
  const byDay = useMemo(
    () =>
      itemsByDay(
        Array.from({ length }, (_, i) => addDaysToDateKey(start, i)),
        data?.events ?? [],
        data?.tasks ?? [],
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- all-day tasks are read in `zone`
    [data, start, length, zone],
  );

  const whoName = (w: Entry["who"]) => (w === "partner" ? names.partner : names.owner);
  const atToday = !!today && !!anchor && rangeFor(mode, anchor).from === rangeFor(mode, today).from;

  const openDayInWeek = (key: string) => {
    goTo(key);
    onModeChange("week");
  };

  return (
    <div className="space-y-3">
      <Toolbar
        names={names}
        colors={who}
        mode={mode}
        onModeChange={onModeChange}
        label={anchor ? rangeLabel(mode, anchor) : ""}
        atToday={atToday}
        onStep={(dir) => anchor && goTo(stepAnchor(mode, anchor, dir))}
        onToday={() => setWalked(null)}
      />

      {(failed ? [] : (data?.warnings ?? [])).map((w) => (
        <p key={w} className="rounded-2xl border border-stroke bg-sunken px-3.5 py-2.5 text-[13px] text-warn">
          {w}
        </p>
      ))}

      {error && !failed ? (
        <p className="rounded-2xl border border-stroke bg-sunken px-3.5 py-2.5 text-[13px] text-warn">
          Couldn&rsquo;t refresh the calendar, so this is what loaded earlier.
        </p>
      ) : null}

      {failed ? (
        <div className="rounded-2xl border border-stroke bg-elev px-4 py-6 text-center text-[14px] text-muted">
          <p>Couldn&rsquo;t load the calendar for these dates. Check your connection and try again.</p>
          <button
            type="button"
            onClick={() => void mutate()}
            className="mt-3 min-h-[34px] rounded-full border border-stroke px-3 text-[13px] font-medium text-ink transition-colors hover:bg-sunken"
          >
            Try again
          </button>
        </div>
      ) : !data ? (
        <SkeletonRows rows={4} />
      ) : (
        <div className={cn("transition-opacity", stale && "opacity-60")} aria-busy={stale || undefined}>
          {mode === "week" ? (
            <WeekGrid
              byDay={byDay}
              from={from}
              today={today}
              // From all that is loaded, so that the row stays put between weeks.
              hasAllDay={!!data && (data.tasks.length > 0 || data.events.some((e) => e.allDay))}
              onPick={setSelected}
              whoName={whoName}
              colors={who}
            />
          ) : mode === "month" ? (
            <MonthGrid
              byDay={byDay}
              month={dateOf(anchor ?? from).getMonth()}
              today={today}
              onPick={setSelected}
              onOpenDay={openDayInWeek}
              colors={who}
            />
          ) : (
            <Agenda byDay={byDay} colors={who} />
          )}
        </div>
      )}

      <Sheet open={!!selected} onClose={() => setSelected(null)} title={selected?.title ?? ""}>
        {selected ? (
          <div className="space-y-2 pb-2 text-[14px] text-ink">
            <p className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(who[selected.who])} />
              {whoName(selected.who)}
            </p>
            <p className="text-muted">{whenOf(selected)}</p>
            {selected.location ? <p className="text-muted">📍 {selected.location}</p> : null}
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

// ── Toolbar ────────────────────────────────────────────────────────────────

function Toolbar({
  names,
  colors,
  mode,
  onModeChange,
  label,
  atToday,
  onStep,
  onToday,
}: {
  names: { owner: string; partner: string };
  colors: WhoColors;
  mode: CalendarMode;
  onModeChange: (m: CalendarMode) => void;
  label: string;
  atToday: boolean;
  onStep: (dir: 1 | -1) => void;
  onToday: () => void;
}) {
  const step = mode === "month" ? "month" : "week";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <button
        type="button"
        onClick={onToday}
        disabled={atToday}
        className="min-h-[34px] rounded-full border border-stroke px-3 text-[13px] font-medium text-ink transition-colors hover:bg-sunken disabled:opacity-40"
      >
        Today
      </button>
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={() => onStep(-1)}
          aria-label={`Previous ${step}`}
          className="grid h-9 w-9 place-items-center rounded-full text-muted transition-colors hover:bg-sunken hover:text-ink"
        >
          <IconChevronLeft className="h-[18px] w-[18px]" />
        </button>
        <button
          type="button"
          onClick={() => onStep(1)}
          aria-label={`Next ${step}`}
          className="grid h-9 w-9 place-items-center rounded-full text-muted transition-colors hover:bg-sunken hover:text-ink"
        >
          <IconChevronRight className="h-[18px] w-[18px]" />
        </button>
      </div>

      <p className="order-last w-full truncate text-[15px] font-semibold tracking-tight text-ink sm:order-none sm:w-auto sm:flex-auto">
        {label}
      </p>

      <div className="flex items-center gap-3 text-[12px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(colors.owner)} /> {names.owner}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(colors.partner)} /> {names.partner}
        </span>
      </div>

      <Segmented
        size="sm"
        ariaLabel="Calendar style"
        className="!w-auto min-w-[210px] max-w-[280px]"
        value={mode}
        onChange={onModeChange}
        options={[
          { value: "agenda" as const, label: "Agenda" },
          { value: "week" as const, label: "Week" },
          { value: "month" as const, label: "Month" },
        ]}
      />
    </div>
  );
}

// ── Agenda ─────────────────────────────────────────────────────────────────

/** The time column: when it starts on its first day, when it ends on its last. */
function agendaTime(e: Entry, key: string): string {
  if (e.allDay) return "all day";
  const { first, last } = spanOf(e);
  if (key === first) return timeLabel(e.start);
  if (key === last) return `to ${timeLabel(e.end)}`;
  return "all day";
}

function Agenda({ byDay, colors }: { byDay: ByDay; colors: WhoColors }) {
  const owner = useMe()?.role !== "partner";
  const filled = [...byDay].filter(([, day]) => day.events.length + day.tasks.length > 0);

  if (filled.length === 0) {
    return (
      <p className="rounded-2xl border border-stroke bg-elev px-4 py-6 text-center text-[14px] text-muted">
        Nothing on either calendar in this stretch. Use the arrows to look further ahead
        {owner ? ", or add calendars in Settings → Shared list" : ""}.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {filled.map(([key, bucket]) => (
        <section key={key}>
          <p className="mb-1.5 px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">
            {dayHeading(key)}
          </p>
          <div className="overflow-hidden rounded-2xl border border-stroke bg-elev">
            {bucket.events.map((e, i) => (
              <div
                key={e.id}
                className={cn("flex items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-stroke")}
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={dotStyle(colors[e.who])} />
                <span className="w-[74px] shrink-0 text-[12.5px] tabular-nums text-muted">
                  {agendaTime(e, key)}
                </span>
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{e.title}</span>
              </div>
            ))}
            {bucket.tasks.map((t, i) => (
              <div
                key={t.id}
                className={cn(
                  "flex items-center gap-3 px-3.5 py-2.5",
                  (bucket.events.length > 0 || i > 0) && "border-t border-stroke",
                )}
              >
                <span className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border-2 border-stroke-strong" />
                <span className="w-[74px] shrink-0 text-[12.5px] tabular-nums text-muted">
                  {t.allDay ? "task" : timeLabel(t.dueAt!)}
                </span>
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{t.title}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

// ── Week grid ──────────────────────────────────────────────────────────────

// Phone-sized rows look lost in a desktop column; both scales run the same
// maths, chosen once per breakpoint.
const HOUR_PX_PHONE = 44;
const HOUR_PX_WIDE = 58;
const GUTTER_PX_PHONE = 44;
const GUTTER_PX_WIDE = 60;

function WeekGrid({
  byDay,
  from,
  today,
  hasAllDay,
  onPick,
  whoName,
  colors,
}: {
  byDay: ByDay;
  from: string;
  today: string | null;
  hasAllDay: boolean;
  onPick: (e: Entry) => void;
  whoName: (w: Entry["who"]) => string;
  colors: WhoColors;
}) {
  const wide = useIsWideScreen();
  const hourPx = wide ? HOUR_PX_WIDE : HOUR_PX_PHONE;
  const gutterPx = wide ? GUTTER_PX_WIDE : GUTTER_PX_PHONE;
  const scroller = useRef<HTMLDivElement>(null);

  // Each day's share of the timed events: one that runs past midnight is
  // drawn in every column it reaches, cut at the day's edges.
  const segmentsByDay = useMemo(
    () =>
      [...byDay].map(([key, day]) => {
        const segments = day.events
          .filter((e) => !e.allDay)
          .map((e) => segmentOn(e, key))
          .filter((x): x is Segment<Entry> => x !== null);
        return { key, segments, lanes: layoutLanes(segments) };
      }),
    [byDay],
  );

  // The whole day is drawn and the grid scrolls, like every desktop calendar —
  // but it opens where the day actually starts rather than at midnight.
  const firstHour = useMemo(() => {
    let h = 8;
    for (const { segments } of segmentsByDay) {
      for (const seg of segments) if (seg.first) h = Math.min(h, Math.floor(seg.startH));
    }
    return Math.max(0, h - 1);
  }, [segmentsByDay]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // a few pixels of slack so the first hour label clears the sticky header
    const open = () => {
      el.scrollTop = Math.max(0, firstHour * hourPx - 10);
    };
    open();
    if (el.clientHeight > 0) return;
    // Mounted behind the List tab, where nothing can scroll: place it once shown.
    const seen = new ResizeObserver(() => {
      if (el.clientHeight === 0) return;
      open();
      seen.disconnect();
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [firstHour, hourPx, from]);

  const hours = Array.from({ length: 24 }, (_, i) => i);
  const cols = { gridTemplateColumns: `${gutterPx}px repeat(7, minmax(0, 1fr))` };

  return (
    <div
      ref={scroller}
      className="relative h-[68dvh] overflow-y-auto overscroll-contain rounded-2xl border border-stroke bg-elev xl:h-[calc(100dvh-232px)]"
    >
      {/* Day names and the all-day lane ride along while the hours scroll */}
      <div className="sticky top-0 z-20 border-b border-stroke bg-elev">
        <div className="grid" style={cols}>
          <span />
          {[...byDay.keys()].map((key) => {
            const d = dateOf(key);
            return (
              <div key={key} className="flex flex-col items-center gap-0.5 border-l border-stroke py-2">
                <span className="text-[10px] uppercase tracking-wide text-faint">
                  {d.toLocaleDateString("en-US", { weekday: "short" })}
                </span>
                <span
                  className={cn(
                    "grid place-items-center rounded-full font-medium",
                    wide ? "h-8 w-8 text-[15px]" : "h-6 w-6 text-[12.5px]",
                    key === today ? "bg-sunrise text-on-accent" : "text-ink",
                  )}
                >
                  {d.getDate()}
                </span>
              </div>
            );
          })}
        </div>

        {hasAllDay ? (
          <div className="grid border-t border-stroke" style={cols}>
            <span className="py-1 pr-1 text-right text-[9px] uppercase text-faint">all day</span>
            {[...byDay].map(([key, day]) => (
                <div key={key} className="min-h-[24px] space-y-0.5 border-l border-stroke p-0.5">
                  {day.events.filter((e) => e.allDay).map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => onPick(e)}
                      className={cn(
                        "block w-full truncate rounded border-l-2 px-1 py-0.5 text-left leading-tight text-ink",
                        wide ? "text-[11.5px]" : "text-[9.5px]",
                      )}
                      style={blockColors(colors[e.who])}
                    >
                      {e.title}
                    </button>
                  ))}
                  {day.tasks.map((t) => (
                    <span
                      key={t.id}
                      title={t.title}
                      className={cn(
                        "block w-full truncate rounded border-l-2 border-stroke-strong bg-sunken px-1 py-0.5 leading-tight text-muted",
                        wide ? "text-[11.5px]" : "text-[9.5px]",
                      )}
                    >
                      ✓ {t.title}
                    </span>
                  ))}
                </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Timed grid: the full day, scrolled into view */}
      <div className="relative grid" style={{ ...cols, height: 24 * hourPx }}>
        <div className="relative">
          {hours.map((h, i) => (
            <span
              key={h}
              className={cn(
                "absolute right-1.5 -translate-y-1/2 tabular-nums text-faint",
                wide ? "text-[11px]" : "text-[9.5px]",
              )}
              style={{ top: i * hourPx }}
            >
              {i === 0 ? "" : `${h % 12 === 0 ? 12 : h % 12}${h >= 12 ? "p" : "a"}`}
            </span>
          ))}
        </div>
        {segmentsByDay.map(({ key, segments, lanes }) => {
          return (
            <div key={key} className="relative border-l border-stroke">
              {hours.map((h, i) =>
                i > 0 ? (
                  <span
                    key={h}
                    className="absolute inset-x-0 border-t border-stroke opacity-60"
                    style={{ top: i * hourPx }}
                  />
                ) : null,
              )}
              {key === today ? <NowLine hourPx={hourPx} /> : null}
              {segments.map(({ e, startH, endH, first }) => {
                // Sized by the hours it covers on this day, cut at midnight.
                const top = startH * hourPx;
                const height = Math.min(
                  24 * hourPx - top,
                  Math.max(22, (Math.max(endH, startH + 0.4) - startH) * hourPx - 2),
                );
                const slot = lanes.get(e.id) ?? { lane: 0, lanes: 1 };
                const width = 100 / slot.lanes;
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => onPick(e)}
                    className={cn(
                      "absolute overflow-hidden rounded-md border-l-2 px-1.5 py-1 text-left leading-tight text-ink",
                      wide ? "text-[11.5px]" : "text-[9.5px]",
                    )}
                    style={{
                      top,
                      height,
                      left: `calc(${slot.lane * width}% + 2px)`,
                      width: `calc(${width}% - 4px)`,
                      ...blockColors(colors[e.who]),
                    }}
                    title={`${e.title} · ${whoName(e.who)}`}
                  >
                    <span className="line-clamp-3 font-medium">{e.title}</span>
                    {height > 44 && (first || endH < 24) ? (
                      <span className="block truncate opacity-70">
                        {first ? timeLabel(e.start) : `to ${timeLabel(e.end)}`}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function NowLine({ hourPx }: { hourPx: number }) {
  const now = useNow();
  if (!now) return null;
  const h = now.getHours() + now.getMinutes() / 60;
  return (
    <span
      className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-danger"
      style={{ top: h * hourPx }}
    />
  );
}

// ── Month grid ─────────────────────────────────────────────────────────────

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function MonthGrid({
  byDay,
  month,
  today,
  onPick,
  onOpenDay,
  colors,
}: {
  byDay: ByDay;
  month: number;
  today: string | null;
  onPick: (e: Entry) => void;
  onOpenDay: (key: string) => void;
  colors: WhoColors;
}) {
  const wide = useIsWideScreen();
  const perDay = wide ? 4 : 2;

  return (
    <div className="overflow-hidden rounded-2xl border border-stroke bg-elev">
      <div className="grid grid-cols-7 border-b border-stroke">
        {WEEKDAYS.map((d) => (
          <span key={d} className="py-2 text-center text-[10px] uppercase tracking-wide text-faint">
            {wide ? d : d[0]}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {[...byDay].map(([key, { events, tasks }], i) => {
          const d = dateOf(key);
          const items = events.length + tasks.length;
          const outside = d.getMonth() !== month;
          return (
            <div
              key={key}
              className={cn(
                "min-h-[86px] border-stroke p-1 xl:min-h-[112px]",
                i % 7 !== 0 && "border-l",
                i >= 7 && "border-t",
                outside && "bg-sunken/60",
              )}
            >
              <button
                type="button"
                onClick={() => onOpenDay(key)}
                aria-label={`Open the week of ${key}`}
                className={cn(
                  "mb-0.5 grid h-6 w-6 place-items-center rounded-full text-[12px] font-medium transition-colors",
                  key === today
                    ? "bg-sunrise text-on-accent"
                    : outside
                      ? "text-faint hover:bg-sunken"
                      : "text-ink hover:bg-sunken",
                )}
              >
                {d.getDate()}
              </button>
              <div className="space-y-0.5">
                {events.slice(0, perDay).map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => onPick(e)}
                    className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[10.5px] leading-tight text-ink transition-colors hover:bg-sunken xl:text-[11.5px]"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={dotStyle(colors[e.who])} />
                    {!e.allDay && dayKeyOf(e.start) === key ? (
                      <span className="hidden shrink-0 tabular-nums text-muted xl:inline">{timeLabel(e.start)}</span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate">{e.title}</span>
                  </button>
                ))}
                {tasks.slice(0, Math.max(0, perDay - events.length)).map((t) => (
                  <span
                    key={t.id}
                    title={t.title}
                    className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-[10.5px] leading-tight text-muted xl:text-[11.5px]"
                  >
                    ✓ <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  </span>
                ))}
                {items > perDay ? (
                  <button
                    type="button"
                    onClick={() => onOpenDay(key)}
                    aria-label={`${items - perDay} more on ${key}`}
                    className="px-1 text-[10.5px] font-medium text-accent hover:underline"
                  >
                    +{items - perDay}
                    {wide ? " more" : null}
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
