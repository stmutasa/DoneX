"use client";

import { useEffect, useRef, useState } from "react";
import { notesApi } from "@/lib/api";
import type { Note } from "@/lib/types";
import { NOTE_COLORS } from "@/lib/types";
import { relativeTime } from "@/lib/format";
import { draftOf, isBlank, isSaved, newNote, rebase, unsavedPart, type NoteDraft } from "@/lib/noteDraft";
import { cn } from "@/lib/utils";
import { useAutoGrow } from "@/hooks/useAutoGrow";
import { Sheet } from "@/components/ui/Sheet";
import { Button, IconButton } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";
import { IconArchive, IconCheck, IconPin, IconPlus, IconTrash, IconX } from "@/components/ui/icons";
import { noteSwatch } from "./noteColors";

let itemSeq = 0;
const newItem = (text: string) => ({ id: `ci-${Date.now().toString(36)}-${++itemSeq}`, text, done: false });

interface Edit {
  /** The note as the server last had it. */
  base: Note;
  draft: NoteDraft;
  /** Typed in the "List item" box, not added yet. */
  itemText: string;
}
const editOf = (note: Note): Edit => ({ base: note, draft: draftOf(note), itemText: "" });
const NOTHING_OPEN = editOf(newNote("note"));

/**
 * Deliberately no autosave while typing: a note is written when you tap Save,
 * or when you leave it in any other way, so backing out never loses what you
 * typed. A new note is only created by its first save.
 */
export function NoteEditor({
  note,
  onClose,
}: {
  note: Note | null;
  /** `changed` when the list may no longer show the note as it is. */
  onClose: (changed: boolean) => void;
}) {
  const confirm = useConfirm();
  const toast = useToast();

  const [edit, setEdit] = useState(NOTHING_OPEN);
  /** The same, for a save that runs before the next render. */
  const latest = useRef(edit);
  const change = (next: Partial<Edit>) => {
    latest.current = { ...latest.current, ...next };
    setEdit(latest.current);
  };
  const setDraft = (fields: Partial<NoteDraft>) =>
    change({ draft: { ...latest.current.draft, ...fields } });

  const [saving, setSaving] = useState(false);
  const changed = useRef(false);
  const closing = useRef(false);
  const contentRef = useRef<HTMLTextAreaElement>(null);

  const { base, draft, itemText } = edit;
  const dirty = !!itemText.trim() || !!unsavedPart(base, draft);
  const isNew = !isSaved(base);
  useAutoGrow(contentRef, draft.content, 420);

  useEffect(() => {
    if (!note) return;
    changed.current = false;
    change(editOf(note));
  }, [note]);

  const addItem = () => {
    const text = latest.current.itemText.trim();
    if (!text) return;
    change({
      draft: { ...latest.current.draft, items: [...latest.current.draft.items, newItem(text)] },
      itemText: "",
    });
  };

  /** Sends what isn't saved yet. False when there was nothing to send. */
  const send = async (): Promise<boolean> => {
    addItem(); // what is still in its box; a row added as the box is left would move the button being pressed
    const { base: before, draft: sent } = latest.current;
    const patch = unsavedPart(before, sent);
    // A key can still land while the editor closes, when no note is open any more.
    if (!patch || before === NOTHING_OPEN.base) return false;
    changed.current = true; // whatever comes of it: it may arrive though its answer doesn't
    setSaving(true);
    try {
      const { note: saved } = isSaved(before)
        ? await notesApi.update(before.id, patch)
        : await notesApi.create({ id: before.id, kind: before.kind, ...sent });
      change({ base: saved, draft: rebase(latest.current.draft, sent, saved) });
      return true;
    } finally {
      setSaving(false);
    }
  };

  // One save at a time: what is still unsaved depends on the last one's answer.
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());
  const save = (): Promise<boolean> => {
    const job = lastSave.current.then(send);
    lastSave.current = job.catch(() => undefined);
    return job;
  };

  // The note can also be left without being closed: a tapped notification loads
  // another page, and Android ends apps that wait in the background.
  const saveOnLeaving = useRef(save);
  saveOnLeaving.current = save;
  useEffect(() => {
    const leave = () => saveOnLeaving.current();
    const quietly = () => void leave().catch(() => undefined);
    const onHide = () => document.visibilityState === "hidden" && quietly();
    window.addEventListener("beforeunload", quietly);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", quietly);
      document.removeEventListener("visibilitychange", onHide);
      leave().catch((err) => toast.error(`Your note wasn’t saved: ${reasonFor(err)}`));
    };
  }, [toast]);

  const done = () => {
    change(NOTHING_OPEN);
    onClose(changed.current);
  };

  const saveAndClose = async () => {
    let saved = false;
    while (await save()) saved = true; // again, for what was typed meanwhile
    // Saved when the app was left for a moment, then emptied: a new note left empty isn't kept.
    const last = latest.current.base;
    if (note && !isSaved(note) && isSaved(last) && isBlank(last)) {
      await notesApi.remove(last.id);
      saved = false;
    }
    if (saved) toast.success("Note saved");
    done();
  };

  const onSave = () => saveAndClose().catch((err) => toast.error(reasonFor(err)));

  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      await saveAndClose();
    } catch (err) {
      toast.error(reasonFor(err));
      const discard = await confirm({
        title: "Close without saving?",
        message: "This note could not be saved. If you close it now, your changes are lost.",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        destructive: true,
      });
      if (discard) done();
    } finally {
      closing.current = false;
    }
  };

  const onArchive = async () => {
    try {
      await save();
      const { id, archived } = latest.current.base;
      changed.current = true;
      await notesApi.update(id, { archived: !archived });
      while (await save()); // what was typed meanwhile
      toast.success(archived ? "Note restored" : "Note archived");
      done();
    } catch (err) {
      toast.error(reasonFor(err));
    }
  };

  const onDelete = async () => {
    const ok = await confirm({
      title: "Delete this note?",
      message: "This can’t be undone.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    try {
      await lastSave.current;
      const last = latest.current.base;
      if (isSaved(last) || changed.current) {
        changed.current = true;
        await notesApi.remove(last.id);
        toast.success("Note deleted");
      }
      done();
    } catch (err) {
      toast.error(reasonFor(err));
    }
  };

  const setItem = (index: number, fields: { text?: string; done?: boolean }) =>
    setDraft({ items: draft.items.map((it, i) => (i === index ? { ...it, ...fields } : it)) });

  return (
    <Sheet
      open={!!note}
      onClose={close}
      size="lg"
      title={`${base.kind === "checklist" ? "Checklist" : "Note"}${base.archived ? " · Archived" : ""}`}
      subtitle={
        saving
          ? "Saving…"
          : dirty
            ? "Unsaved changes"
            : !isNew
              ? `Saved ${relativeTime(base.updatedAt)}`
              : undefined
      }
      actions={
        <>
          <IconButton
            label={draft.pinned ? "Unpin note" : "Pin note"}
            size="sm"
            active={draft.pinned}
            onClick={() => setDraft({ pinned: !draft.pinned })}
          >
            <IconPin className="h-[18px] w-[18px]" />
          </IconButton>
          {!isNew ? (
            <IconButton label={base.archived ? "Restore note" : "Archive note"} size="sm" onClick={onArchive}>
              <IconArchive className="h-[18px] w-[18px]" />
            </IconButton>
          ) : null}
          <IconButton label="Delete note" size="sm" className="!text-danger" onClick={onDelete}>
            <IconTrash className="h-[18px] w-[18px]" />
          </IconButton>
        </>
      }
      footer={
        <div className="flex items-center gap-2">
          <div className="flex flex-1 items-center gap-1.5">
            {[null, ...NOTE_COLORS].map((c) => (
              <button
                key={c ?? "none"}
                type="button"
                aria-label={c ? `Colour ${c}` : "No colour"}
                onClick={() => setDraft({ color: c })}
                className={cn(
                  "h-8 w-8 rounded-full border-2 transition-transform active:scale-95",
                  draft.color === c && "ring-2 ring-accent ring-offset-2 ring-offset-elev",
                )}
                style={noteSwatch(c)}
              />
            ))}
          </div>
          {dirty ? (
            <Button size="sm" variant="primary" loading={saving} onClick={onSave}>
              Save
            </Button>
          ) : !isNew ? (
            <span className="flex items-center gap-1 text-[12px] text-ok">
              <IconCheck className="h-3.5 w-3.5" strokeWidth={3} /> Saved
            </span>
          ) : null}
        </div>
      }
    >
      <div className="space-y-3 pt-1">
        <input
          value={draft.title}
          onChange={(e) => setDraft({ title: e.target.value })}
          placeholder="Title"
          className="w-full bg-transparent text-[19px] font-medium text-ink outline-none placeholder:text-faint"
        />

        {base.kind === "checklist" ? (
          <div className="space-y-1.5">
            {draft.items.map((item, index) => (
              <div key={item.id} className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={item.done ? `Uncheck ${item.text}` : `Check ${item.text}`}
                  onClick={() => setItem(index, { done: !item.done })}
                  className={cn(
                    "grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border-2 transition-colors",
                    item.done
                      ? "border-transparent bg-sunrise text-on-accent"
                      : "border-stroke-strong text-transparent",
                  )}
                >
                  <IconCheck className="h-3 w-3" strokeWidth={3.5} />
                </button>
                <input
                  value={item.text}
                  onChange={(e) => setItem(index, { text: e.target.value })}
                  className={cn(
                    "min-w-0 flex-1 bg-transparent py-1.5 text-[15px] text-ink outline-none",
                    item.done && "task-done-title",
                  )}
                />
                <IconButton
                  label={`Delete item ${item.text}`}
                  size="sm"
                  onClick={() => setDraft({ items: draft.items.filter((_, i) => i !== index) })}
                >
                  <IconX className="h-3.5 w-3.5" />
                </IconButton>
              </div>
            ))}

            <div className="flex items-center gap-2 pt-1">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-faint">
                <IconPlus className="h-4 w-4" />
              </span>
              <input
                value={itemText}
                autoFocus={isNew}
                onChange={(e) => change({ itemText: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addItem();
                  }
                }}
                placeholder="List item"
                className="min-w-0 flex-1 bg-transparent py-1.5 text-[15px] text-ink outline-none placeholder:text-faint"
              />
            </div>
          </div>
        ) : (
          <textarea
            ref={contentRef}
            value={draft.content}
            autoFocus={isNew}
            onChange={(e) => setDraft({ content: e.target.value })}
            placeholder="Write something…"
            rows={6}
            className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-ink outline-none placeholder:text-faint"
          />
        )}
      </div>
    </Sheet>
  );
}

const reasonFor = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong");
