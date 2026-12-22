import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { effectiveDoc } from "./outstanding";
import type { Doc } from "../types";
import {
  clearWorkingCopy,
  draftDoc,
  getWorkspace,
  onReviewEdit,
  setReview,
  type ProposalItem,
  saveDoc,
  setWorkingCopy,
  useWorkspace,
} from "./workspace";

type Step = Doc | { proposal: ProposalItem };
type History = { id: string; past: Step[]; future: Step[]; key?: string; time?: number };
function record(h: History, previous: Step, time: number, key?: string): History {
  return {
    id: h.id,
    key,
    time,
    past:
      key && h.key === key && time - (h.time ?? 0) < 850
        ? h.past
        : [...h.past.slice(-79), previous],
    future: [],
  };
}
function empty(id: string): History {
  return { id, past: [], future: [] };
}
function same(a: Doc, b: Doc) {
  return JSON.stringify({ ...a, updatedAt: null }) === JSON.stringify({ ...b, updatedAt: null });
}

export function useDraftEditor<T extends Doc>(id: string, preview = false) {
  const state = useWorkspace();
  const doc = draftDoc(state, id) as T | undefined;
  const [history, setHistory] = useState(() => empty(id));
  if (history.id !== id) setHistory(empty(id));

  useEffect(
    () =>
      onReviewEdit((docId, itemId, previous, key) => {
        if (docId !== id) return;
        const time = Date.now();
        // Once kept or rejected, only the document's Keep step should remain undoable.
        const unrelated = (s: Step) => !("proposal" in s) || s.proposal.id !== itemId;
        setHistory((h) =>
          previous
            ? record(h, { proposal: previous }, time, key && "proposal:" + itemId + ":" + key)
            : { id, past: h.past.filter(unrelated), future: h.future.filter(unrelated) },
        );
      }),
    [id],
  );
  function apply(next: Doc) {
    const saved = getWorkspace().docs.find((d) => d.id === id);
    if (!saved) return;
    if (same(saved, next)) clearWorkingCopy(id);
    else setWorkingCopy({ ...next, updatedAt: new Date().toISOString() });
  }
  function update(
    recipe: (draft: T) => void | T,
    { coalesceKey: key }: { coalesceKey?: string } = {},
  ) {
    const previous = draftDoc(getWorkspace(), id) as T | undefined;
    if (!previous) return;
    const draft = structuredClone(previous);
    const result = recipe(draft);
    const next = result && typeof result === "object" && result.id === id ? result : draft;
    if (same(previous, next)) return;
    const time = Date.now();
    setHistory((h) => record(h, previous, time, key));
    apply(next);
  }
  function replay(from: "past" | "future") {
    const step = history[from].at(-1);
    if (!step || !doc) return;
    let inverse: Step = doc;
    if ("proposal" in step) {
      const item = step.proposal;
      const review = state.reviews?.[id]?.[item.id];
      if (!review?.pending) return;
      inverse = { proposal: review.pending.item };
      setReview(id, item.id, { ...review, pending: { ...review.pending, item } }, undefined, true);
    } else apply(step);
    setHistory(
      from === "past"
        ? { id, past: history.past.slice(0, -1), future: [...history.future, inverse] }
        : { id, past: [...history.past, inverse], future: history.future.slice(0, -1) },
    );
  }
  const undo = () => replay("past");
  const redo = () => replay("future");
  function save() {
    const latest = draftDoc(getWorkspace(), id);
    if (latest) {
      saveDoc(latest);
      setHistory((h) => ({ ...h, key: undefined }));
    }
  }
  function discard() {
    clearWorkingCopy(id);
    setHistory(empty(id));
  }
  useEffect(() => {
    // Applying an equation, changing fields and pasting start distinct undo steps.
    function endBurst() {
      setHistory((h) => (h.key ? { ...h, key: undefined } : h));
    }
    function afterPaste(event: Event) {
      if (event instanceof InputEvent && event.inputType === "insertFromPaste") endBurst();
    }
    window.addEventListener("input", afterPaste);
    window.addEventListener("focusin", endBurst, true);
    window.addEventListener("paste", endBurst, true);
    window.addEventListener("paperforge:edit-boundary", endBurst);
    return () => {
      window.removeEventListener("input", afterPaste);
      window.removeEventListener("focusin", endBurst, true);
      window.removeEventListener("paste", endBurst, true);
      window.removeEventListener("paperforge:edit-boundary", endBurst);
    };
  }, []);
  // A router transition can leave the old editor mounted for another frame.
  const suspended = useRef(false);
  useLayoutEffect(() => {
    suspended.current = preview;
  }, [preview]);
  useLayoutEffect(() => {
    if (preview) return;
    function shortcut(event: KeyboardEvent) {
      if (
        suspended.current ||
        !doc ||
        event.defaultPrevented ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey)
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        save();
      }
      if (
        (key === "z" || key === "y") &&
        !(event.target instanceof Element && event.target.closest('dialog,[role="dialog"]'))
      ) {
        event.preventDefault();
        if (event.shiftKey || key === "y") redo();
        else undo();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  return {
    doc: doc && effectiveDoc(doc, state.reviews),
    suspendShortcuts: () => {
      suspended.current = true;
    },
    dirty: Object.hasOwn(state.workingCopies, id),
    update,
    undo,
    redo,
    canUndo: !!history.past.length,
    canRedo: !!history.future.length,
    save,
    discard,
  };
}
