import { useSyncExternalStore } from "react";
import type { Canonical } from "./codecs";
import type { Doc, ExamNode, QuizQuestionDoc, SlideDoc, Issue } from "./types";
import { toastWarning, clearNotices } from "./notifications";
import { invalidateApiSession } from "../api/client";

export type ProposalItem = ExamNode | QuizQuestionDoc | SlideDoc;
export interface Review {
  pending?: { item: ProposalItem; label: string };
  token?: string;
}
interface Workspace {
  userId: string | null;
  docs: Record<string, Doc>;
  bases: Record<string, Canonical>;
  historyKeys: Record<string, symbol>;
  workingCopies: Record<string, Doc>;
  editedAt: Record<string, string>;
  draftBases: Record<string, string | Doc>;
  conflicts: Record<string, boolean>;
  reviews: Record<string, Record<string, Review>>;
  rewrites: Record<string, Record<string, AbortController>>;
  saving: Record<string, boolean>;
  errors: Record<string, string>;
  issues: Record<string, Issue>;
}
function empty(userId: string | null): Workspace {
  return {
    userId,
    docs: {},
    bases: {},
    historyKeys: {},
    workingCopies: {},
    editedAt: {},
    draftBases: {},
    conflicts: {},
    reviews: {},
    rewrites: {},
    saving: {},
    errors: {},
    issues: {},
  };
}
let state = empty(null);
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function getWorkspace() {
  return state;
}
export function useWorkspace() {
  return useSyncExternalStore(subscribe, getWorkspace);
}
export function draftDoc(snapshot: Workspace, id: string) {
  return snapshot.workingCopies[id] ?? snapshot.docs[id];
}
// Saving can reorder object fields and omit undefined optional values.
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    );
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return (
    Object.keys(left).every((key) => sameValue(left[key], right[key])) &&
    Object.keys(right).every((key) => Object.hasOwn(left, key) || right[key] === undefined)
  );
}
export function same(a: Doc, b: Doc) {
  return (
    JSON.stringify({ ...a, updatedAt: null, createdAt: null }) ===
    JSON.stringify({ ...b, updatedAt: null, createdAt: null })
  );
}
function key(user: string) {
  return "paperforge:drafts:v1:" + user;
}
function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}
let warned = false;
export function pendingCount(snapshot: Workspace, id: string) {
  return Object.values(snapshot.reviews[id] ?? {}).filter((review) => review?.pending).length;
}
function unsavedIds(snapshot: Workspace) {
  const ids = new Set(Object.keys(snapshot.workingCopies));
  for (const id of Object.keys(snapshot.reviews)) if (pendingCount(snapshot, id)) ids.add(id);
  return ids;
}
export function unsavedCount(snapshot: Workspace) {
  return unsavedIds(snapshot).size;
}
function publish(patch: Partial<Workspace>) {
  state = { ...state, ...patch };
  const { workingCopies, reviews, userId } = state;
  const ids = unsavedIds(state);
  const dirty = ids.size > 0;
  if (patch.workingCopies || patch.reviews) {
    // A pending rewrite may need its original question after a reload.
    const draftBases: Workspace["draftBases"] = {};
    for (const id of ids) {
      const doc = state.docs[id];
      const base =
        state.conflicts[id] || !doc
          ? state.draftBases[id]
          : doc.updatedAt && !pendingCount(state, id)
            ? doc.updatedAt
            : doc;
      if (base) draftBases[id] = base;
    }
    const editedAt = Object.fromEntries(
      Object.entries(state.editedAt).filter(([id]) => workingCopies[id]),
    );
    state = { ...state, draftBases, editedAt };
  }
  if (dirty) window.addEventListener("beforeunload", warn);
  else window.removeEventListener("beforeunload", warn);
  if (userId && (patch.workingCopies || patch.reviews))
    try {
      if (dirty)
        sessionStorage.setItem(
          key(userId),
          JSON.stringify({
            workingCopies,
            reviews,
            draftBases: state.draftBases,
            editedAt: state.editedAt,
          }),
        );
      else sessionStorage.removeItem(key(userId));
      warned = false;
    } catch {
      if (!warned) toastWarning("Storage unavailable. Changes will be lost if you reload.");
      warned = true;
    }
  listeners.forEach((l) => l());
}
export function switchWorkspace(userId: string | null, options?: { discardDrafts?: boolean }) {
  if (userId === state.userId) return false;
  invalidateApiSession();
  const next = empty(userId);
  clearNotices();
  warned = false;
  try {
    if (state.userId && options?.discardDrafts) sessionStorage.removeItem(key(state.userId));
    if (userId) {
      const raw = sessionStorage.getItem(key(userId));
      if (raw) {
        const saved = JSON.parse(raw);
        for (const [id, doc] of Object.entries<Doc>(saved.workingCopies)) {
          if (
            doc?.id === id &&
            typeof doc.title === "string" &&
            (doc.kind === "quiz" ? Array.isArray(doc.questions) : Array.isArray(doc.sections))
          ) {
            next.workingCopies[id] = doc;
            const time = saved.editedAt?.[id];
            if (typeof time === "string" && Number.isFinite(Date.parse(time)))
              next.editedAt[id] = time;
          }
        }
        for (const [id, base] of Object.entries<string | Doc>(saved.draftBases ?? {}))
          if (
            typeof base === "string" ||
            (base?.id === id &&
              typeof base.title === "string" &&
              (base.kind === "quiz" ? Array.isArray(base.questions) : Array.isArray(base.sections)))
          )
            next.draftBases[id] = base;
        if (saved.reviews && typeof saved.reviews === "object") next.reviews = saved.reviews;
      }
    }
  } catch {
    /* Storage can be unavailable or contain an incomplete snapshot. */
  }
  publish(next);
  return true;
}
function without<T>(values: Record<string, T>, id: string) {
  const result = { ...values };
  delete result[id];
  return result;
}
export function beginRewrite(docId: string, itemId: string) {
  const items = state.rewrites[docId];
  if (items?.[itemId]) return;
  const controller = new AbortController();
  function finish() {
    const active = state.rewrites[docId];
    if (active?.[itemId] !== controller) return;
    const rest = without(active, itemId);
    publish({
      rewrites: Object.keys(rest).length
        ? { ...state.rewrites, [docId]: rest }
        : without(state.rewrites, docId),
    });
  }
  controller.signal.addEventListener("abort", finish, { once: true });
  publish({ rewrites: { ...state.rewrites, [docId]: { ...items, [itemId]: controller } } });
  return { controller, finish };
}

export function itemsById(doc: Doc) {
  const items = new Map<string, ProposalItem>();
  function visit(node: ExamNode) {
    items.set(node.id, node);
    if (node.kind === "group") node.children.forEach(visit);
  }
  if (doc.kind === "exam") doc.sections.forEach((section) => section.items.forEach(visit));
  else if (doc.kind === "quiz") doc.questions.forEach((q) => items.set(q.id, q));
  else
    doc.sections.forEach((section) =>
      section.slides.forEach((slide) => items.set(slide.id, slide)),
    );
  return items;
}

function reviewsForDraft(doc: Doc, restored?: Record<string, Review>) {
  const reviews = state.reviews[doc.id];
  if ((!reviews && !restored) || state.conflicts[doc.id]) return state.reviews;
  const items = itemsById(doc);
  const retained = { ...reviews };
  for (const [itemId, review] of Object.entries(reviews ?? {})) {
    if (items.has(itemId)) continue;
    delete retained[itemId];
    if (review?.pending) for (const listener of reviewListeners) listener(doc.id, itemId);
  }
  for (const [itemId, review] of Object.entries(restored ?? {})) {
    if (items.has(itemId) && !Object.hasOwn(retained, itemId)) retained[itemId] = review;
  }
  return { ...state.reviews, [doc.id]: retained };
}

export function setWorkingCopy(doc: Doc, restoredReviews?: Record<string, Review>) {
  const id = doc.id;
  publish({
    reviews: reviewsForDraft(doc, restoredReviews),
    editedAt: { ...state.editedAt, [id]: new Date().toISOString() },
    workingCopies:
      state.docs[id] && same(state.docs[id], doc)
        ? without(state.workingCopies, id)
        : { ...state.workingCopies, [id]: doc },
    errors: without(state.errors, id),
    issues: without(state.issues, id),
  });
}
export function clearWorkingCopy(id: string) {
  publish({
    conflicts: without(state.conflicts, id),
    workingCopies: without(state.workingCopies, id),
    reviews: without(state.reviews, id),
    errors: without(state.errors, id),
    issues: without(state.issues, id),
  });
}
export function forgetDoc(id: string) {
  if (state.historyKeys[id]) clearNotices(state.historyKeys[id]);
  publish({
    docs: without(state.docs, id),
    bases: without(state.bases, id),
    historyKeys: without(state.historyKeys, id),
    saving: without(state.saving, id),
  });
  clearWorkingCopy(id);
}
export function clearDeletedCourse(courseCode: string) {
  const unassign = (docs: Record<string, Doc>) =>
    Object.fromEntries(
      Object.entries(docs).map(([id, doc]) => [
        id,
        doc.courseCode === courseCode ? { ...doc, courseCode: "", updatedAt: null } : doc,
      ]),
    );
  const docs = unassign(state.docs);
  const workingCopies = unassign(state.workingCopies);
  for (const [id, copy] of Object.entries(workingCopies)) {
    const saved = docs[id];
    if (saved && same(saved, copy)) delete workingCopies[id];
  }
  publish({ docs, workingCopies });
}
export function acceptDoc(base: Canonical, doc: Doc, outcome?: Doc | "conflict") {
  const id = doc.id;
  const latest = draftDoc(state, id);
  const rejected = outcome === "conflict";
  const submitted = rejected ? undefined : outcome;
  // Even an undo back to the previous saved version is a new edit during a PUT.
  const keep = submitted ? latest && !same(latest, submitted) : state.workingCopies[id];
  const previous = state.draftBases[id];
  // A retry can discover our own committed PUT after its response was lost.
  const matches = latest && same(latest, doc);
  const copy = latest?.kind === doc.kind && (rejected || (keep && !matches)) ? latest : undefined;
  const previousKey = state.historyKeys[id];
  const resetHistory = !previousKey || (!submitted && !matches);
  if (resetHistory && previousKey) clearNotices(previousKey);
  const pending = pendingCount(state, id) > 0;
  // Unknown legacy bases require a choice too. Never silently rebase a draft.
  const changed =
    typeof previous === "string"
      ? previous !== doc.updatedAt
      : !previous ||
        !same(previous, doc) ||
        (!!previous.updatedAt && previous.updatedAt !== doc.updatedAt);
  const conflict = rejected || (!submitted && (copy || pending) && changed);
  // A rewrite alone still belongs to the old document, even if the saved
  // version no longer contains the question that was being rewritten.
  const draft =
    copy ??
    (conflict && pending && typeof previous === "object" && previous.kind === doc.kind
      ? previous
      : undefined);
  publish({
    conflicts: conflict ? { ...state.conflicts, [id]: true } : without(state.conflicts, id),
    docs: { ...state.docs, [id]: doc },
    bases: { ...state.bases, [id]: base },
    historyKeys: resetHistory ? { ...state.historyKeys, [id]: Symbol(id) } : state.historyKeys,
    workingCopies: draft
      ? {
          ...state.workingCopies,
          [id]: conflict ? draft : { ...draft, createdAt: doc.createdAt, updatedAt: doc.updatedAt },
        }
      : without(state.workingCopies, id),
    errors: without(state.errors, id),
    issues: without(state.issues, id),
  });
}
export function keepDraft(id: string) {
  const saved = state.docs[id];
  const draft = state.workingCopies[id];
  if (!saved || !state.conflicts[id]) return;
  publish({
    conflicts: without(state.conflicts, id),
    workingCopies: draft
      ? {
          ...state.workingCopies,
          [id]: { ...draft, createdAt: saved.createdAt, updatedAt: saved.updatedAt },
        }
      : state.workingCopies,
  });
}
export function saveState(id: string, saving: boolean, error?: string, issue?: Issue) {
  publish({
    saving: { ...state.saving, [id]: saving },
    errors: error ? { ...state.errors, [id]: error } : without(state.errors, id),
    issues: issue ? { ...state.issues, [id]: issue } : without(state.issues, id),
  });
}
export function issueSearch(doc: Doc, item: Issue) {
  const params = new URLSearchParams();
  if (item.itemId) params.set(doc.kind === "slides" ? "slide" : "q", item.itemId);
  if (item.field) params.set("field", item.field);
  return params.toString();
}
type ReviewListener = (
  docId: string,
  itemId: string,
  previous?: ProposalItem,
  key?: string,
) => void;
const reviewListeners = new Set<ReviewListener>();
export function onReviewEdit(listener: ReviewListener) {
  reviewListeners.add(listener);
  return () => {
    reviewListeners.delete(listener);
  };
}
export function setReview(
  docId: string,
  itemId: string,
  review: Review,
  key?: string,
  replay = false,
) {
  const previous = state.reviews?.[docId]?.[itemId]?.pending;
  if (previous && !replay) {
    for (const listener of reviewListeners)
      listener(docId, itemId, review.pending ? previous.item : undefined, key);
  }
  const reviews = state.reviews;
  publish({ reviews: { ...reviews, [docId]: { ...reviews?.[docId], [itemId]: review } } });
}
