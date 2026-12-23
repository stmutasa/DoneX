"use client";

import { useRef, useState } from "react";
import type { InboxItem, InboxSource } from "@/lib/types";
import { PRIORITY_META } from "@/lib/types";
import { deadlineChip, dueLabel, getDisplayTimeZone, relativeTime } from "@/lib/format";
import { noDateIn, plainTask } from "@/lib/inboxNotes";
import { cn } from "@/lib/utils";
import type { InboxResolvePayload } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { IconSparkles } from "@/components/ui/icons";

const SOURCE_ICON: Record<InboxSource, string> = {
  sms: "💬",
  gmail: "✉️",
  quick: "⚡",
};

const PRIORITY_TONE: Record<number, string> = {
  3: "font-medium text-warn",
  2: "text-accent",
  1: "text-faint",
};

export function InboxCard({
  item,
  onResolve,
  onEdit,
  onSuggest,
  onDismissBecause,
  suggesting,
}: {
  item: InboxItem;
  onResolve: (payload: InboxResolvePayload) => Promise<unknown>;
  onEdit: (item: InboxItem) => void;
  onSuggest: (item: InboxItem) => void;
  onDismissBecause: (item: InboxItem) => void;
  suggesting?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [expanded, setExpanded] = useState(false);

  const suggestion = item.suggestion;
  const suggestedTask = suggestion?.action === "task" ? suggestion.task : undefined;
  // One action at a time: a second one on the same item would resolve it twice,
  // and a running suggestion may resolve it by itself.
  const locked = busy !== null || !!suggesting;

  const run = async (key: string, payload: InboxResolvePayload) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await onResolve(payload);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const noteFromItem = () =>
    suggestion?.note ?? { title: "Captured", content: item.content };

  return (
    <article className="card overflow-hidden p-4">
      <header className="mb-2 flex items-center gap-2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-2xl bg-sunken text-[15px]">
          {SOURCE_ICON[item.source]}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium text-ink">{item.fromLabel || "Captured"}</p>
          <p className="text-[12px] text-faint">{relativeTime(item.receivedAt)}</p>
        </div>
      </header>

      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="w-full text-left"
        aria-expanded={expanded}
      >
        <p
          className={cn(
            "whitespace-pre-wrap text-[14.5px] leading-relaxed text-muted",
            !expanded && "line-clamp-4",
          )}
        >
          {item.content}
        </p>
      </button>

      {suggestion && suggestion.action !== "ignore" ? (
        <div className="mt-3 rounded-2xl bg-accent-soft p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.08em] text-accent">
            <IconSparkles className="h-3.5 w-3.5" />
            Suggestion
          </div>
          <p className="text-[13.5px] leading-relaxed text-ink">{suggestion.reason}</p>
          {suggestedTask ? (
            <>
              <p className="mt-2 text-[14px] font-medium text-ink">{suggestedTask.title}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px]">
                {suggestedTask.dueAt ? (
                  <span className="text-accent">
                    {/* The app's own deadline wording — "By today", "By Fri · 3d
                        left", and "Overdue" for a stated date already gone. */}
                    {suggestedTask.dueKind === "by"
                      ? deadlineChip(suggestedTask.dueAt, suggestedTask.allDay)
                      : dueLabel(suggestedTask.dueAt, suggestedTask.allDay ?? false)}
                    {suggestion.dueSuggested ? (
                      <span className="text-muted"> · suggested</span>
                    ) : null}
                  </span>
                ) : null}
                {suggestedTask.priority ? (
                  <span className={PRIORITY_TONE[suggestedTask.priority] ?? "text-muted"}>
                    {PRIORITY_META[suggestedTask.priority].label} priority
                  </span>
                ) : null}
              </div>
              {/* A worked-out date says where it came from, so it is never
                  mistaken for one the sender actually gave. */}
              {suggestion.dueSuggested && suggestion.dueWhy ? (
                <p className="mt-1 text-[12px] leading-snug text-muted">
                  {noDateIn(item.source)} — {suggestion.dueWhy}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {suggestion?.action === "ignore" ? (
        <p className="mt-2 text-[13px] leading-snug text-muted">
          {suggestion.duplicateOfTitle
            ? `Already tracked — ${suggestion.duplicateOfTitle}`
            : `Nothing to do here${suggestion.reason ? ` — ${suggestion.reason}` : ""}`}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {suggestedTask ? (
          <>
            <Button
              size="sm"
              variant="primary"
              loading={busy === "task"}
              disabled={locked}
              onClick={() => run("task", { action: "task", task: suggestedTask })}
            >
              Add task
            </Button>
            <Button size="sm" disabled={locked} onClick={() => onEdit(item)}>
              Edit
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="primary"
            loading={busy === "task"}
            disabled={locked}
            onClick={() => run("task", { action: "task", task: plainTask(item, getDisplayTimeZone() ?? undefined) })}
          >
            Make task
          </Button>
        )}

        <Button
          size="sm"
          loading={busy === "note"}
          disabled={locked}
          onClick={() => run("note", { action: "note", note: noteFromItem() })}
        >
          → Note
        </Button>

        {!suggestion ? (
          <Button
            size="sm"
            variant="ghost"
            loading={suggesting}
            disabled={locked}
            icon={<IconSparkles className="h-4 w-4" />}
            onClick={() => onSuggest(item)}
          >
            Suggest
          </Button>
        ) : null}

        <Button
          size="sm"
          variant="ghost"
          loading={busy === "dismiss"}
          disabled={locked}
          onClick={() => run("dismiss", { action: "dismiss" })}
        >
          Dismiss
        </Button>

        <Button size="sm" variant="ghost" disabled={locked} onClick={() => onDismissBecause(item)}>
          Dismiss because…
        </Button>
      </div>
    </article>
  );
}
