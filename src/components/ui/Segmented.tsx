"use client";

import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
  icon?: React.ReactNode;
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  size = "md",
  className,
  ariaLabel,
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (next: T) => void;
  size?: "sm" | "md";
  className?: string;
  ariaLabel?: string;
}) {
  const at = options.findIndex((o) => o.value === value);
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "relative flex w-full items-center gap-1 rounded-2xl border border-stroke bg-sunken p-1",
        className,
      )}
    >
      {at >= 0 ? (
        // The options are equal widths with a 4px gap, inside 4px of padding.
        <span
          aria-hidden="true"
          className="absolute inset-y-1 left-1 rounded-xl border border-stroke bg-elev shadow-soft transition-transform duration-200 ease-out"
          style={{
            width: `calc((100% - ${4 * (options.length + 1)}px) / ${options.length})`,
            transform: `translateX(calc(${at} * (100% + 4px)))`,
          }}
        />
      ) : null}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "relative flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl font-medium transition-colors",
              size === "md" ? "min-h-[38px] px-2 text-[14px]" : "min-h-[32px] px-2 text-[13px]",
              active ? "text-ink" : "text-muted hover:text-ink",
            )}
          >
            {opt.icon}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
