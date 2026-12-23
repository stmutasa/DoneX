"use client";

import { useState } from "react";
import type { RecurrenceRule } from "@/lib/types";
import { WEEKDAY_INITIALS, WEEKDAY_NAMES, describeRecurrence } from "@/lib/format";
import { cn, weekdayOfKey } from "@/lib/utils";
import { FieldLabel } from "@/components/ui/Field";
import { IconMinus, IconPlusSmall } from "./stepper-icons";

/** Quarterly isn't a separate rule — it is monthly, every third month. */
type Freq = RecurrenceRule["freq"] | "quarterly" | "none";

const QUARTER_MONTHS = 3;

const CHOICES: { value: Freq; label: string }[] = [
  { value: "none", label: "None" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];

const UNIT: Record<RecurrenceRule["freq"], string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
  yearly: "year",
};

export function RecurrenceBuilder({
  value,
  anchor,
  onChange,
}: {
  value: RecurrenceRule | null;
  /** The task's day ("YYYY-MM-DD"): a new rule repeats on its weekday or day of the month. */
  anchor: string;
  onChange: (next: RecurrenceRule | null) => void;
}) {
  // What's typed in "Day of month" while editing, so the field can be empty
  // between keystrokes. null means show the rule's own value.
  const [dayDraft, setDayDraft] = useState<string | null>(null);
  const interval = Math.max(1, value?.interval ?? 1);
  const anchorDay = Number(anchor.slice(8));
  const freq: Freq = !value
    ? "none"
    : value.freq === "monthly" && interval === QUARTER_MONTHS
      ? "quarterly"
      : value.freq;

  const setFreq = (next: Freq) => {
    // Re-tapping the current choice must not rebuild the rule and drop what
    // it carries, such as a yearly rule's hidden anchor day.
    if (next === freq) return;
    setDayDraft(null);
    if (next === "none") {
      onChange(null);
      return;
    }
    const byMonthDay = value?.byMonthDay ?? anchorDay;
    if (next === "quarterly") {
      onChange({ freq: "monthly", interval: QUARTER_MONTHS, byMonthDay });
      return;
    }
    // Leaving quarterly shouldn't carry its 3 over to "every 3 days".
    const carried = freq === "quarterly" ? 1 : interval;
    const base: RecurrenceRule = { freq: next, interval: carried };
    if (next === "weekly") base.byWeekday = value?.byWeekday?.length ? value.byWeekday : [weekdayOfKey(anchor)];
    if (next === "monthly") base.byMonthDay = byMonthDay;
    // A yearly rule can carry an anchor day the server pinned (29 for a Feb 29
    // task, kept through common years). Carry the day back when returning to
    // yearly, from monthly too: the server only honours it while the due date
    // still sits on that day, so a day that no longer fits is dropped there.
    if (next === "yearly" && value?.byMonthDay) base.byMonthDay = value.byMonthDay;
    onChange(base);
  };

  const patch = (p: Partial<RecurrenceRule>) => {
    if (!value) return;
    onChange({ ...value, ...p });
  };

  const toggleWeekday = (day: number) => {
    if (!value) return;
    const current = value.byWeekday ?? [];
    const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
    patch({ byWeekday: next.length ? next.sort((a, b) => a - b) : [day] });
  };

  return (
    <div>
      <FieldLabel>Repeat</FieldLabel>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Repeat frequency">
        {CHOICES.map((c) => (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={freq === c.value}
            onClick={() => setFreq(c.value)}
            className={cn(
              "min-h-[36px] rounded-full border px-3.5 text-[13.5px] font-medium transition-colors",
              freq === c.value
                ? "border-accent bg-accent-soft text-accent"
                : "border-stroke bg-elev text-muted hover:text-ink",
            )}
          >
            {c.label}
          </button>
        ))}
      </div>

      {value ? (
        <div className="mt-3 space-y-3 rounded-2xl border border-stroke bg-sunken p-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-muted">Every</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease interval"
                onClick={() => patch({ interval: Math.max(1, interval - 1) })}
                className="grid h-9 w-9 place-items-center rounded-xl border border-stroke bg-elev text-muted active:scale-95"
              >
                <IconMinus />
              </button>
              <span className="w-14 text-center text-[15px] font-medium tabular-nums text-ink">
                {interval} {UNIT[value.freq]}
                {interval > 1 ? "s" : ""}
              </span>
              <button
                type="button"
                aria-label="Increase interval"
                onClick={() => patch({ interval: Math.min(60, interval + 1) })}
                className="grid h-9 w-9 place-items-center rounded-xl border border-stroke bg-elev text-muted active:scale-95"
              >
                <IconPlusSmall />
              </button>
            </div>
          </div>

          {value.freq === "weekly" ? (
            <div className="flex justify-between gap-1">
              {WEEKDAY_INITIALS.map((initial, day) => {
                const on = (value.byWeekday ?? []).includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-label={WEEKDAY_NAMES[day]}
                    aria-pressed={on}
                    onClick={() => toggleWeekday(day)}
                    className={cn(
                      "h-10 flex-1 rounded-xl border text-[13px] font-medium transition-colors",
                      on
                        ? "border-transparent bg-sunrise text-on-accent"
                        : "border-stroke bg-elev text-muted",
                    )}
                  >
                    {initial}
                  </button>
                );
              })}
            </div>
          ) : null}

          {value.freq === "monthly" ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[14px] text-muted">Day of month</span>
              <input
                type="number"
                min={1}
                max={31}
                inputMode="numeric"
                value={dayDraft ?? String(value.byMonthDay ?? anchorDay)}
                onChange={(e) => {
                  const raw = e.target.value;
                  setDayDraft(raw);
                  const n = Number(raw);
                  if (raw.trim() && Number.isInteger(n) && n >= 1 && n <= 31) {
                    patch({ byMonthDay: n });
                  }
                }}
                onBlur={() => {
                  // Out of range snaps to 1–31; empty keeps the last valid day.
                  const n = Math.round(Number(dayDraft));
                  if (dayDraft?.trim() && Number.isFinite(n)) {
                    const day = Math.min(31, Math.max(1, n));
                    if (day !== value.byMonthDay) patch({ byMonthDay: day });
                  }
                  setDayDraft(null);
                }}
                className="h-10 w-20 rounded-xl border border-stroke bg-elev px-3 text-center text-[15px] tabular-nums text-ink outline-none"
              />
            </div>
          ) : null}

          <p className="text-[13px] text-accent">{describeRecurrence(value)}</p>
        </div>
      ) : null}
    </div>
  );
}
