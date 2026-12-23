/** What the note editor holds, and how it is told apart from the saved note. */
import type { ChecklistItem, Note } from "@/lib/types";
import { newId } from "@/lib/utils";

const FIELDS = ["title", "content", "items", "color", "pinned"] as const;
type Field = (typeof FIELDS)[number];

export type NoteDraft = Pick<Note, Field>;

/** A note that does not exist until it is first saved. */
export const newNote = (kind: Note["kind"]): Note => ({
  id: newId(),
  title: "",
  kind,
  content: "",
  items: [],
  color: null,
  pinned: false,
  archived: false,
  createdAt: "",
  updatedAt: "",
});

export const isSaved = (note: Note) => !!note.createdAt;

export const draftOf = ({ title, content, items, color, pinned }: Note): NoteDraft => ({
  title,
  content,
  items,
  color,
  pinned,
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Nothing in it that is worth keeping: a colour or a pin alone says nothing. */
export const isBlank = ({ title, content, items }: NoteDraft) => !title.trim() && !content.trim() && !items.length;

/**
 * The fields changed here and nothing else, so saving a colour can't write old
 * text over what another device added. Null when there is nothing to save; a
 * new note needs some text first.
 */
export function unsavedPart(base: Note, draft: NoteDraft): Partial<NoteDraft> | null {
  if (!isSaved(base) && isBlank(draft)) return null;
  const changed = FIELDS.filter((f) => !same(base[f], draft[f]));
  return changed.length ? Object.fromEntries(changed.map((f) => [f, draft[f]])) : null;
}

/**
 * The draft once a save is in: what wasn't touched since it was `sent` follows
 * the server. Not since the save before, or a word taken out again meanwhile
 * would come back.
 */
export function rebase(draft: NoteDraft, sent: NoteDraft, saved: Note): NoteDraft {
  const untouched = FIELDS.filter((f) => same(draft[f], sent[f]));
  return { ...draft, ...Object.fromEntries(untouched.map((f) => [f, saved[f]])) };
}

export const withItemDone = (note: Note, itemId: string, done: boolean): Note => ({
  ...note,
  items: note.items.map((i: ChecklistItem) => (i.id === itemId ? { ...i, done } : i)),
});

/** Case and accents aside, so "epicerie" finds "Épicerie". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether every word of the search is somewhere in the note. */
export function noteMatches(note: Note, search: string): boolean {
  const words = fold(search).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = fold([note.title, note.content, ...note.items.map((i) => i.text)].join("\n"));
  return words.every((w) => text.includes(w));
}
