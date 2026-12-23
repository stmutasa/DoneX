import { describe, expect, it } from "vitest";
import { draftOf, newNote, noteMatches, rebase, unsavedPart } from "@/lib/noteDraft";
import type { Note } from "@/lib/types";

const saved: Note = {
  ...newNote("checklist"),
  createdAt: "2026-10-26T14:00:00.000Z",
  id: "n1",
  title: "Groceries",
  content: "",
  items: [{ id: "a", text: "milk", done: false }],
  updatedAt: "2026-12-01T12:00:00.000Z",
};

describe("what a note save sends", () => {
  it("is only what was changed here", () => {
    expect(unsavedPart(saved, draftOf(saved))).toBeNull();
    expect(unsavedPart(saved, { ...draftOf(saved), color: "amber" })).toEqual({ color: "amber" });
    const items = [{ id: "a", text: "milk", done: true }];
    expect(unsavedPart(saved, { ...draftOf(saved), items, pinned: true })).toEqual({ items, pinned: true });
  });

  it("creates a new note only once it says something", () => {
    const blank = newNote("note");
    expect(unsavedPart(blank, { ...draftOf(blank), color: "sage", pinned: true, content: "  " })).toBeNull();
    expect(unsavedPart(blank, { ...draftOf(blank), color: "sage", content: "gate 4412" })).toEqual({
      color: "sage",
      content: "gate 4412",
    });
  });
});

describe("carrying on after a save", () => {
  it("takes in what another device added, and keeps what was typed meanwhile", () => {
    // A colour was picked and saved; the laptop had added an item before that,
    // and the title was being typed while the save was on its way.
    const answer: Note = {
      ...saved,
      color: "amber",
      items: [...saved.items, { id: "b", text: "eggs", done: false }],
    };
    const sent = { ...draftOf(saved), color: "amber" } as const;
    const draft = rebase({ ...sent, title: "Groceries for" }, sent, answer);
    expect(draft).toEqual({ ...draftOf(answer), title: "Groceries for" });
    expect(unsavedPart(answer, draft)).toEqual({ title: "Groceries for" });
  });

  it("leaves out what was taken back while the save was on its way", () => {
    const sent = { ...draftOf(saved), title: "Groceries WRONG", pinned: true };
    const draft = rebase(draftOf(saved), sent, { ...saved, ...sent });
    expect(draft).toEqual(draftOf(saved));
    expect(unsavedPart({ ...saved, ...sent }, draft)).toEqual({ title: "Groceries", pinned: false });
  });

  it("takes the server's word for text it stores differently, so a save is never repeated for it", () => {
    const sent = { ...draftOf(saved), content: "cut in half \ud83d" };
    const answer = { ...saved, content: "cut in half \ufffd" };
    expect(unsavedPart(answer, rebase(sent, sent, answer))).toBeNull();
  });
});

describe("searching notes", () => {
  it("looks in titles, text and list items, whatever the case, accents or word order", () => {
    const list = { ...saved, title: "Épicerie", content: "for Saturday" };
    for (const q of ["", "  ", "epicerie", "MILK", "saturday milk"]) expect(noteMatches(list, q), q).toBe(true);
    for (const q of ["done", "milk bread", "%"]) expect(noteMatches(list, q), q).toBe(false);
  });
});
