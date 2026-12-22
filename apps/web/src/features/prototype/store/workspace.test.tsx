import "./isolateTests";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Quiz } from "../types";
import { Toaster } from "../ui";
import { useDraftEditor } from "./useDraftEditor";
import {
  addDoc,
  addSource,
  deleteDoc,
  deleteSource,
  duplicateDoc,
  currentDoc,
  currentDocs,
  getWorkspace,
  loadWorkspace,
  setWorkingCopy,
  storageKey,
  quizMarks,
} from "./workspace";

function quiz(): Quiz {
  return {
    id: crypto.randomUUID(),
    kind: "quiz",
    courseCode: "CSC",
    timeLimitMinutes: null,
    questions: [],
    title: "Graphs",
    sourceIds: [],
    status: "draft",
    createdAt: "",
    updatedAt: "",
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});
it("recovers seed data if storage is absent, corrupt or denied", () => {
  const initial = loadWorkspace();
  expect(initial.docs.length).toBeGreaterThan(0);
  expect(initial.sources.length).toBeGreaterThan(0);
  expect(initial.workingCopies).toEqual({});
  sessionStorage.setItem(storageKey, "{");
  expect(loadWorkspace()).toEqual(initial);
  addDoc(quiz());
  const raw = sessionStorage.getItem(storageKey)!;
  sessionStorage.setItem(storageKey, raw.replace("Graphs", "Trees"));
  expect(loadWorkspace()).toEqual(initial);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("blocked");
  });
  expect(loadWorkspace()).toEqual(initial);
});
it("persists working copies, keeps the saved record and duplicates the latest edits", () => {
  const doc = quiz();
  addDoc(doc);
  setWorkingCopy({ ...doc, title: "Trees" });
  const loaded = loadWorkspace();
  expect(loaded.docs.find((d) => d.id === doc.id)).toEqual(doc);
  expect(currentDocs(loaded).find((d) => d.id === doc.id)?.title).toBe("Trees");
  const copy = duplicateDoc(doc.id);
  expect(copy?.id).not.toBe(doc.id);
  expect(copy?.title).toBe("Copy of Trees");
  expect(quizMarks(doc)).toBe(0);
});
it("restores a deleted draft including unsaved edits without erasing intervening work", () => {
  const doc = quiz();
  addDoc(doc);
  setWorkingCopy({ ...doc, title: "New title" });
  render(<Toaster />);
  act(() => deleteDoc(doc.id));
  expect(screen.getByText("Quiz deleted")).toBeVisible();
  expect(currentDoc(getWorkspace(), doc.id)).toBeUndefined();
  const other = quiz();
  addDoc(other);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(currentDoc(loadWorkspace(), doc.id)?.title).toBe("New title");
  expect(currentDoc(loadWorkspace(), other.id)).toEqual(other);
});
it("coalesces typing, restores the saved baseline on undo, and keeps edits across remounts", () => {
  const doc = quiz();
  addDoc(doc);
  const { result, unmount } = renderHook(() => useDraftEditor<Quiz>(doc.id));
  for (const title of ["T", "Tr", "Tree"])
    act(() =>
      result.current.update(
        (d) => {
          d.title = title;
        },
        { coalesceKey: "title" },
      ),
    );
  expect(result.current.dirty).toBe(true);
  fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
  expect(result.current.canUndo).toBe(false);
  expect(result.current.dirty).toBe(false);
  expect(result.current.doc).toEqual(doc);
  fireEvent.keyDown(window, { metaKey: true, shiftKey: true, key: "Z" });
  expect(result.current.doc?.title).toBe("Tree");
  unmount();
  const other = renderHook(() => useDraftEditor<Quiz>(doc.id));
  expect(other.result.current.dirty).toBe(true);
  expect(other.result.current.doc?.title).toBe("Tree");
  fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
  expect(other.result.current.dirty).toBe(false);
  act(() =>
    other.result.current.update((d) => {
      d.title = "Cancelled";
    }),
  );
  act(() => other.result.current.discard());
  expect(other.result.current.doc?.title).toBe("Tree");
  expect(loadWorkspace().workingCopies[doc.id]).toBeUndefined();
});
it("keeps the current tab usable when writes are denied", () => {
  const doc = quiz();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("blocked");
  });
  addDoc(doc);
  expect(currentDoc(getWorkspace(), doc.id)).toEqual(doc);
});
it("starts a separate undo step when focus moves to an equation editor", () => {
  const doc = quiz();
  addDoc(doc);
  const { result } = renderHook(() => useDraftEditor<Quiz>(doc.id));
  const change = (title: string) =>
    act(() =>
      result.current.update(
        (d) => {
          d.title = title;
        },
        { coalesceKey: "title" },
      ),
    );
  change("Solve $x$");
  fireEvent.focusIn(document.body);
  change("Solve $x^2$");
  act(() => result.current.undo());
  expect(result.current.doc?.title).toBe("Solve $x$");
  expect(result.current.canUndo).toBe(true);
});
it("retains source references when a source is removed and restores it on Undo", () => {
  const source = { ...getWorkspace().sources[0]!, id: crypto.randomUUID() };
  const doc = { ...quiz(), sourceIds: [source.id] };
  addSource(source);
  addDoc(doc);
  render(<Toaster />);
  act(() => deleteSource(source.id));
  expect(loadWorkspace().sources.map((s) => s.id)).not.toContain(source.id);
  expect(currentDoc(loadWorkspace(), doc.id)?.sourceIds).toEqual([source.id]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(loadWorkspace().sources[0]).toEqual(source);
});
