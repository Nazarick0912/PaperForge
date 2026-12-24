import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLibrary, loadCanonical, metadata, saveDoc, errorMessage } from "./library";
import { toDoc } from "./codecs";
import { ApiClientError } from "../api/errors";
import { dismiss, toast, useNotices } from "./notifications";
import type { Doc } from "./types";
import {
  clearWorkingCopy,
  keepDraft,
  itemsById,
  draftDoc,
  getWorkspace,
  onReviewEdit,
  pendingCount,
  setReview,
  type ProposalItem,
  type Review,
  acceptDoc,
  same,
  setWorkingCopy,
  useWorkspace,
} from "./workspace";

type Step = Doc | { proposal: ProposalItem };
type History = {
  scope: symbol | undefined;
  past: Step[];
  future: Step[];
  key?: string;
  time?: number;
};
function record(h: History, previous: Step, time: number, key?: string): History {
  return {
    scope: h.scope,
    key,
    time,
    past:
      key && h.key === key && time - (h.time ?? 0) < 850
        ? h.past
        : [...h.past.slice(-79), previous],
    future: [],
  };
}
function empty(scope: symbol | undefined): History {
  return { scope, past: [], future: [] };
}
type Placement = { before: string[]; after: string[] };

function insertionIndex(ids: string[], position: Placement) {
  const positions = new Map(ids.map((id, index) => [id, index]));
  for (const id of position.after) {
    const index = positions.get(id);
    if (index !== undefined) return index;
  }
  for (const id of position.before) {
    const index = positions.get(id);
    if (index !== undefined) return index + 1;
  }
  return ids.length;
}

export function useDraftEditor<T extends Doc>(kind: T["kind"], id: string, preview = false) {
  const state = useWorkspace();
  const library = useLibrary(kind);
  const entry = library.docs.find(
    (d) => d.id.toLowerCase() === id.toLowerCase() && d.kind === kind,
  );
  id = entry?.id ?? id;
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{
    id: string;
    attempt: number;
    error: string;
    missing: boolean;
  }>();
  const loaded = Object.hasOwn(state.docs, id) && state.docs[id]?.kind === kind;
  const doc = loaded ? (draftDoc(state, id) as T) : undefined;
  const failed = failure?.id === id && failure.attempt === attempt ? failure : undefined;
  const status: "ready" | "error" | "missing" | "loading" = doc
    ? "ready"
    : library.status === "error"
      ? "error"
      : library.status !== "ready"
        ? "loading"
        : !entry || failed?.missing
          ? "missing"
          : failed
            ? "error"
            : "loading";
  useEffect(() => {
    if (!entry || loaded || library.status !== "ready") return;
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      getWorkspace().userId === state.userId &&
      !getWorkspace().docs[id];
    void loadCanonical(kind, id, controller.signal)
      .then((value) => {
        if (current()) acceptDoc(value, toDoc(value, metadata(entry)));
      })
      .catch((error) => {
        if (current())
          setFailure({
            id,
            attempt,
            error: errorMessage(error),
            missing: error instanceof ApiClientError && error.status === 404,
          });
      });
    return () => controller.abort();
  }, [kind, id, entry, loaded, attempt, library.status, state.userId]);
  function retry() {
    setAttempt((n) => n + 1);
    if (!entry || library.status === "error") void library.reload();
  }
  const scope = state.historyKeys[id];
  const [history, setHistory] = useState(() => empty(scope));
  if (history.scope !== scope) setHistory(empty(scope));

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
            : {
                scope: h.scope,
                past: h.past.filter(unrelated),
                future: h.future.filter(unrelated),
              },
        );
      }),
    [id],
  );
  function update(
    recipe: (draft: T) => void | T,
    {
      coalesceKey: key,
      restoredReviews,
    }: {
      coalesceKey?: string;
      restoredReviews?: Record<string, Review>;
    } = {},
  ) {
    const previous = draftDoc(getWorkspace(), id) as T | undefined;
    if (!previous) return;
    const draft = structuredClone(previous);
    const result = recipe(draft);
    const next = result && typeof result === "object" && result.id === id ? result : draft;
    if (same(previous, next)) return;
    const time = Date.now();
    setHistory((h) => record(h, previous, time, key));
    setWorkingCopy(next, restoredReviews);
  }
  const notices = useNotices();
  type Removal = {
    notice: ReturnType<typeof toast>;
    list: (doc: T) => { id: string }[] | undefined;
    position: Placement;
  };
  const session = useRef<Map<string, Removal> | null>(null);
  useLayoutEffect(() => {
    const removals = new Map<string, Removal>();
    session.current = removals;
    return () => {
      session.current = null;
      for (const { notice } of removals.values()) dismiss(notice);
    };
  }, [id, scope, state.userId, preview]);
  useLayoutEffect(() => {
    const removals = session.current;
    if (!removals?.size || !doc) return;
    const present = new Set(itemsById(doc).keys());
    if (doc.kind !== "quiz") doc.sections.forEach((section) => present.add(section.id));
    for (const [itemId, { notice, list }] of removals) {
      if (!notices.includes(notice)) removals.delete(itemId);
      else if (present.has(itemId) || !list(doc)) {
        removals.delete(itemId);
        dismiss(notice);
      }
    }
  }, [doc, notices]);

  function removeItem<Item extends { id: string }>(
    label: string,
    list: (draft: T) => Item[] | undefined,
    itemId: string,
    afterChange?: (draft: T) => void,
  ) {
    if (!doc) return;
    const items = list(doc);
    if (!items) return;
    const index = items.findIndex((item) => item.id === itemId);
    const item = items[index];
    if (!item) return;
    const owner = session.current;
    // Include still-restorable siblings so either Undo order preserves their relative positions.
    const order = items.map((entry) => entry.id);
    const siblings = [...(owner ?? [])].filter(
      ([, removal]) => removal.list(doc) === items && notices.includes(removal.notice),
    );
    for (const [removedId, removal] of siblings)
      order.splice(insertionIndex(order, removal.position), 0, removedId);
    function positionOf(id: string) {
      const at = order.indexOf(id);
      return { before: order.slice(0, at).reverse(), after: order.slice(at + 1) };
    }
    for (const [removedId, removal] of siblings) removal.position = positionOf(removedId);
    const userId = state.userId;
    const reviewsBefore = getWorkspace().reviews[id];
    update((draft) => {
      list(draft)?.splice(index, 1);
      afterChange?.(draft);
    });
    const reviewsAfter = getWorkspace().reviews[id];
    const restoredReviews = Object.fromEntries(
      Object.entries(reviewsBefore ?? {}).filter(
        ([id, review]) => review?.pending && !Object.hasOwn(reviewsAfter ?? {}, id),
      ),
    );
    const notice = toast(
      label + " removed",
      () => {
        const removal = owner?.get(itemId);
        if (
          removal?.notice !== notice ||
          owner !== session.current ||
          getWorkspace().userId !== userId
        )
          return;
        update(
          (draft) => {
            const current = list(draft);
            if (
              !current ||
              itemsById(draft).has(itemId) ||
              current.some((entry) => entry.id === itemId)
            )
              return;
            const at = insertionIndex(
              current.map((entry) => entry.id),
              removal.position,
            );
            current.splice(at, 0, item);
            afterChange?.(draft);
          },
          { restoredReviews },
        );
      },
      "Undo",
      8000,
    );
    owner?.set(itemId, { notice, list, position: positionOf(itemId) });
  }

  function replay(from: "past" | "future") {
    const step = history[from].at(-1);
    if (!step || !doc || getWorkspace().rewrites[id]) return;
    let inverse: Step = doc;
    if ("proposal" in step) {
      const item = step.proposal;
      const review = state.reviews?.[id]?.[item.id];
      if (!review?.pending) return;
      inverse = { proposal: review.pending.item };
      setReview(id, item.id, { ...review, pending: { ...review.pending, item } }, undefined, true);
    }
    setHistory(
      from === "past"
        ? { scope, past: history.past.slice(0, -1), future: [...history.future, inverse] }
        : { scope, past: [...history.past, inverse], future: history.future.slice(0, -1) },
    );
    // Removing an item also filters its proposal edits from the new history.
    if (!("proposal" in step)) setWorkingCopy(step);
  }
  const undo = () => replay("past");
  const redo = () => replay("future");
  function save(signal?: AbortSignal) {
    setHistory((h) => ({ ...h, key: undefined }));
    return saveDoc(id, signal);
  }
  function discard() {
    clearWorkingCopy(id);
    setHistory(empty(scope));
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
        state.conflicts[id] ||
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
    doc,
    conflict: state.conflicts[id] ? state.docs[id] : undefined,
    keepDraft: () => keepDraft(id),
    status,
    retry,
    error: failed?.error ?? library.error,
    saving: !!state.saving[id],
    saveError: state.errors[id] ?? null,
    issue: state.issues[id],
    base: state.bases[id],
    suspendShortcuts: () => {
      suspended.current = true;
    },
    dirty: !!doc && Object.hasOwn(state.workingCopies, id),
    pending: pendingCount(state, id),
    update,
    removeItem,
    undo,
    redo,
    canUndo: !state.rewrites[id] && !!history.past.length,
    canRedo: !state.rewrites[id] && !!history.future.length,
    save,
    discard,
  };
}
