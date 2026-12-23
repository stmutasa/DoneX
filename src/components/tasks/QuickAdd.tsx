"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { fetcher, keys } from "@/lib/api";
import { dueLabel, phoneZone, whenLabel } from "@/lib/format";
import { loadParser } from "@/lib/offline";
import { PRIORITY_META } from "@/lib/types";
import type { Project, Task, TaskDraft } from "@/lib/types";
import { useMe } from "@/hooks/useMe";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { IconClock, IconFlag, IconFolder, IconSliders, IconTag } from "@/components/ui/icons";
import { TaskEditor } from "./TaskEditor";
import { useTaskMutations } from "./useTaskMutations";

type Parser = Awaited<ReturnType<typeof loadParser>>;

/**
 * What the server's quick add would make of the text, for the editor to
 * start from: the editor saves fields, so tokens left in the title would be
 * saved as words.
 */
async function draftFromQuickText(
  text: string,
  tz: string,
  projectId: string | null,
  projects: Project[],
): Promise<Partial<TaskDraft>> {
  if (!text) return { title: "", projectId };
  try {
    const { draft, matchedText } = (await loadParser())(text, tz, undefined, true, phoneZone());
    let title = draft.title;
    let project = projectId;
    const name = matchedText.project;
    // The page's own project wins, as it does for a quick add.
    if (name && !project) {
      const match = projects.find(
        (p) => !p.archived && p.name.trim().toLowerCase() === name.trim().toLowerCase(),
      );
      if (match) project = match.id;
      // A quick add would create the project; the editor can't, so keep the
      // name in view rather than drop it silently.
      else title = `${title} #${/\s/.test(name) ? `"${name}"` : name}`.trim();
    }
    return { ...draft, title: title || text, projectId: project };
  } catch {
    // Parser not available (offline before it was ever loaded): start from the raw text.
    return { title: text, projectId };
  }
}

export function QuickAddSheet({
  open,
  onClose,
  projectId,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  projectId?: string | null;
  onAdded?: (task: Task) => void;
}) {
  const { create } = useTaskMutations();
  const toast = useToast();
  const [text, setText] = useState("");
  const [parse, setParse] = useState<Parser | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorInitial, setEditorInitial] = useState<Partial<TaskDraft>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  // Set the moment a submit starts, before any re-render, so a second Enter
  // (or key repeat) can't add the same text again. A success keeps it set
  // until the sheet opens again: while it slides away it still takes keys.
  const inFlight = useRef(false);
  // Details is parsing the text: Add and Details wait, so the same text can't
  // be added and also opened in the editor.
  const [detailsPending, setDetailsPending] = useState(false);
  const detailsRef = useRef(false);
  const openRef = useRef(open);
  /** Counts openings: a slow add must not clear or close what was opened since. */
  const session = useRef(0);

  // Days are read in the app's zone, times on this device's clock, as the
  // server does.
  const me = useMe();
  const { data: projectData } = useSWR<{ projects: Project[] }>(
    open ? keys.projects() : null,
    fetcher,
  );
  const tz = me?.tz || phoneZone();

  useEffect(() => {
    openRef.current = open;
    if (open) {
      session.current += 1;
      inFlight.current = false;
      setSaving(false);
      setText("");
      void loadParser().then((parser) => setParse(() => parser)).catch(() => undefined);
      const t = window.setTimeout(() => inputRef.current?.focus(), 120);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  // The chips show what Add would save, so a misread date is seen in time.
  const chips = useMemo(() => {
    if (!parse || !text.trim()) return [];
    const { draft, matchedText } = parse(text, tz, undefined, true, phoneZone());
    return [
      { Icon: IconClock, label: whenLabel(draft) },
      // On a project's page, that project wins over a "#word".
      { Icon: IconFolder, label: projectId ? "" : matchedText.project },
      ...(draft.tags ?? []).map((tag) => ({ Icon: IconTag, label: tag })),
      { Icon: IconFlag, label: draft.priority && PRIORITY_META[draft.priority].short },
    ].filter((chip) => chip.label);
  }, [parse, text, tz, projectId]);

  const submit = async () => {
    const value = text.trim();
    if (!value || inFlight.current || detailsRef.current) return;
    inFlight.current = true;
    setSaving(true);
    const mine = session.current;
    let task: Task | null = null;
    try {
      task = await create({ quick: value, tz: phoneZone(), projectId: projectId ?? undefined });
    } finally {
      if (session.current === mine) {
        setSaving(false);
        if (!task) inFlight.current = false;
      }
    }
    if (task) {
      toast.success(`Added “${task.title}”${task.dueAt ? ` · ${dueLabel(task.dueAt, task.allDay)}` : ""}`);
      onAdded?.(task);
      if (session.current !== mine) return;
      setText("");
      onClose();
    }
  };

  const openDetails = async () => {
    if (detailsRef.current || inFlight.current) return;
    detailsRef.current = true;
    setDetailsPending(true);
    try {
      const initial = await draftFromQuickText(
        text.trim(),
        tz,
        projectId ?? null,
        projectData?.projects ?? [],
      );
      // Closed while the parser loaded: don't pop the editor open on its own.
      if (!openRef.current) return;
      setEditorInitial(initial);
      setEditorOpen(true);
      onClose();
    } finally {
      detailsRef.current = false;
      setDetailsPending(false);
    }
  };

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="Quick add"
        footer={
          <div className="flex gap-2">
            <Button
              onClick={() => void openDetails()}
              disabled={saving || detailsPending}
              icon={<IconSliders className="h-4 w-4" />}
            >
              Details
            </Button>
            <Button
              block
              variant="primary"
              loading={saving}
              onClick={submit}
              disabled={!text.trim() || detailsPending}
            >
              Add task
            </Button>
          </div>
        }
      >
        <div className="pt-1">
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="Pay rent friday 5pm !p1 #home"
            enterKeyHint="done"
            className="mb-2 w-full bg-transparent py-1.5 text-[19px] font-medium text-ink outline-none placeholder:text-faint"
          />

          {chips.length ? (
            <div className="flex animate-fade-in flex-wrap gap-1.5 pb-2">
              {chips.map(({ Icon, label }, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-[12px] font-medium text-accent"
                >
                  <Icon className="h-3 w-3" />
                  {label}
                </span>
              ))}
            </div>
          ) : null}

          <p className="pb-2 text-[13px] leading-relaxed text-faint">
            Natural language works: dates, times, <span className="text-muted">#project</span>,{" "}
            <span className="text-muted">@tag</span>, <span className="text-muted">!p1</span>.
          </p>
        </div>
      </Sheet>

      <TaskEditor
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        initial={editorInitial}
        onSaved={onAdded}
      />
    </>
  );
}
