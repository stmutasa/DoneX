"use client";

import { useCallback, useDeferredValue, useRef, useState } from "react";
import useSWR from "swr";
import { fetcher, keys, notesApi } from "@/lib/api";
import type { ChecklistItem, Note } from "@/lib/types";
import { newNote, noteMatches, withItemDone } from "@/lib/noteDraft";
import { Page } from "@/components/shell/Page";
import { EmptyState, LoadFailed, SectionLabel } from "@/components/ui/Misc";
import { Input } from "@/components/ui/Field";
import { Presence } from "@/components/ui/Presence";
import { useToast } from "@/components/ui/Toast";
import { IconArchive, IconCheck, IconPlus, IconSearch } from "@/components/ui/icons";
import { NoteCard } from "@/components/notes/NoteCard";
import { NoteEditor } from "@/components/notes/NoteEditor";

const COLUMNS = "columns-2 gap-3 sm:columns-3 lg:columns-4";

export default function NotesPage() {
  const toast = useToast();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const [active, setActive] = useState<Note | null>(null);
  // Archived notes are a separate list, so they can be restored.
  const [showArchived, setShowArchived] = useState(false);

  const { data, isLoading, mutate } = useSWR<{ notes: Note[] }>(keys.notes(showArchived), fetcher);
  const notes = data?.notes ?? [];
  const found = new Set(notes.filter((n) => noteMatches(n, query)));

  const create = (kind: Note["kind"]) => {
    setShowArchived(false);
    setActive(newNote(kind));
  };

  const ticking = useRef(0);
  const tick = useCallback(
    async (note: Note, item: ChecklistItem) => {
      const show = (done: boolean) =>
        void mutate(
          (d) => d && { notes: d.notes.map((n) => (n.id === note.id ? withItemDone(n, item.id, done) : n)) },
          { revalidate: false },
        );
      show(!item.done);
      ticking.current += 1;
      try {
        await notesApi.tick(note.id, { id: item.id, done: !item.done });
      } catch (err) {
        show(item.done);
        toast.error(err instanceof Error ? err.message : "Could not save that tick");
      } finally {
        // Showing a tick drops a refresh that was on its way, so it is asked
        // for again, once the last of a row of ticks is in.
        ticking.current -= 1;
        if (!ticking.current) void mutate();
      }
    },
    [mutate, toast],
  );

  // Hidden rather than taken out while searching, so no card is drawn again.
  const cards = (list: Note[]) => (
    <div className={COLUMNS}>
      <Presence>
        {list.map((note) => (
          <div key={note.id} hidden={!found.has(note)} className="mb-3 break-inside-avoid">
            <NoteCard note={note} onOpen={setActive} onTick={tick} />
          </div>
        ))}
      </Presence>
    </div>
  );
  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);
  const anyPinned = pinned.some((n) => found.has(n));

  return (
    <Page width="wide">
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {showArchived ? "Archived notes" : "Notes"}
          </h1>
          <button
            type="button"
            onClick={() => setShowArchived((a) => !a)}
            aria-pressed={showArchived}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] text-muted transition-colors hover:bg-accent-soft hover:text-ink"
          >
            <IconArchive className="h-4 w-4" />
            {showArchived ? "Back to notes" : "Show archived"}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1 sm:w-56">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes"
              aria-label="Search notes"
              leading={<IconSearch className="h-4 w-4" />}
              type="search"
            />
          </div>
          <div className="flex shrink-0 overflow-hidden rounded-2xl border border-stroke">
            <button
              type="button"
              onClick={() => create("note")}
              className="flex min-h-[44px] items-center gap-1.5 bg-elev px-3 text-[13.5px] font-medium text-ink transition-colors hover:bg-sunken"
            >
              <IconPlus className="h-4 w-4 text-accent" />
              Note
            </button>
            <button
              type="button"
              onClick={() => create("checklist")}
              className="flex min-h-[44px] items-center gap-1.5 border-l border-stroke bg-elev px-3 text-[13.5px] font-medium text-ink transition-colors hover:bg-sunken"
            >
              <IconCheck className="h-4 w-4 text-accent" />
              List
            </button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className={COLUMNS}>
          {[112, 168, 88, 140, 120, 96].map((h, i) => (
            <div key={i} className="skeleton mb-3 break-inside-avoid rounded-2xl" style={{ height: h }} />
          ))}
        </div>
      ) : !data ? (
        <LoadFailed what="your notes" onRetry={() => void mutate()} />
      ) : (
        <>
          {found.size === 0 ? (
            <EmptyState
              emoji={showArchived ? "🗄️" : "📝"}
              title={
                notes.length ? "No notes match that" : showArchived ? "No archived notes" : "Nothing jotted down yet"
              }
              message={
                notes.length
                  ? "Try a different word."
                  : showArchived
                    ? "Notes you archive wait here until you restore them."
                    : "Notes and checklists live here — groceries, ideas, half-formed thoughts."
              }
            />
          ) : null}

          {pinned.length ? (
            <section hidden={!anyPinned} className="mb-5">
              <SectionLabel>Pinned</SectionLabel>
              {cards(pinned)}
            </section>
          ) : null}

          {rest.length ? (
            <section>
              {anyPinned && rest.some((n) => found.has(n)) ? <SectionLabel>Others</SectionLabel> : null}
              {cards(rest)}
            </section>
          ) : null}
        </>
      )}

      <NoteEditor
        note={active}
        onClose={(changed) => {
          setActive(null);
          if (changed) void mutate();
        }}
      />
    </Page>
  );
}
