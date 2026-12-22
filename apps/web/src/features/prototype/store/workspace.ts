import { useSyncExternalStore } from "react";
import type { Source, Doc, ExamQuestion, QuizQuestion, Slide } from "../types";
import { effectiveDoc, outstanding as collectIssues } from "./outstanding";
import { toast } from "./notifications";
import { seedSources, seedDocs } from "../data";

export type ProposalItem = ExamQuestion | QuizQuestion | Slide;
interface Review {
  pending?: { item: ProposalItem; label: string };
  seen: string[];
}
export interface Workspace {
  reviews?: Record<string, Record<string, Review>>;
  sources: Source[];
  docs: Doc[];
  workingCopies: Record<string, Doc>;
  addedCourses?: string[];
}
export const storageKey = "paperforge:educator:v2";
// Catch damaged snapshots, including valid JSON with partial nested records.
function checksum(text: string) {
  let result = 0;
  for (let i = 0; i < text.length; i++) result = (Math.imul(result, 31) + text.charCodeAt(i)) | 0;
  return String(result);
}
export function loadWorkspace(): Workspace {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (raw) {
      const split = raw.indexOf(":");
      const content = raw.slice(split + 1);
      if (split > 0 && checksum(content) === raw.slice(0, split)) return JSON.parse(content);
    }
  } catch {
    /* Storage may be disabled or the previous write interrupted. */
  }
  return { sources: seedSources, docs: seedDocs, workingCopies: {} };
}
let state = loadWorkspace();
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
export function courseCodes(workspace: Workspace) {
  return [
    ...new Set(
      [...seedSources, ...workspace.sources]
        .map((source) => source.courseCode)
        .concat(workspace.addedCourses ?? [])
        .filter(Boolean),
    ),
  ].sort();
}
export function normaliseCourse(code: string) {
  return code
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/^([A-Z]{2,6})[ -]?(\d{3,5}[A-Z]?)$/, "$1 $2");
}
export function addCourse(code: string) {
  const value = normaliseCourse(code);
  if (value && !state.addedCourses?.includes(value))
    publish({ addedCourses: [...(state.addedCourses ?? []), value] });
  return value;
}
let warned = false;
export function restoreWorkspace() {
  state = loadWorkspace();
  warned = false;
  listeners.forEach((listener) => listener());
}
function publish(patch: Partial<Workspace>) {
  state = { ...state, ...patch };
  try {
    const content = JSON.stringify(state);
    sessionStorage.setItem(storageKey, checksum(content) + ":" + content);
    warned = false;
  } catch {
    if (!warned) toast("Storage unavailable. Changes will be lost if you reload.");
    warned = true;
  }
  listeners.forEach((l) => l());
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
export function addSource(source: Source) {
  const code = source.courseCode;
  publish({
    sources: [source, ...state.sources],
    ...(code && !state.addedCourses?.includes(code)
      ? { addedCourses: [...(state.addedCourses ?? []), code] }
      : {}),
  });
}
export function updateSource(id: string, patch: Partial<Source>) {
  publish({ sources: state.sources.map((s) => (s.id === id ? { ...s, ...patch, id } : s)) });
}
export function deleteSource(id: string) {
  const sources = state.sources;
  const index = sources.findIndex((s) => s.id === id);
  const source = sources[index];
  if (!source) return;
  publish({ sources: sources.filter((s) => s.id !== id) });
  toast("Source removed", () => {
    if (state.sources.some((s) => s.id === id)) return;
    const restored = [...state.sources];
    restored.splice(index, 0, source);
    publish({ sources: restored });
  });
}
export function draftDoc({ workingCopies, docs }: Workspace, id: string) {
  const doc = docs.find((d) => d.id === id);
  return doc && Object.hasOwn(workingCopies, id) ? workingCopies[id] : doc;
}
export function outstanding(doc: Doc) {
  return collectIssues(doc, state.reviews);
}
export function currentDoc(state: Workspace, id: string) {
  const doc = draftDoc(state, id);
  return doc && effectiveDoc(doc, state.reviews);
}
export function currentDocs({ workingCopies, docs, reviews }: Workspace) {
  return docs.map((d) => effectiveDoc(workingCopies[d.id] ?? d, reviews));
}
export function addDoc(doc: Doc) {
  publish({ docs: [doc, ...state.docs] });
}
export function setWorkingCopy(doc: Doc) {
  publish({ workingCopies: { ...state.workingCopies, [doc.id]: doc } });
}
function withoutCopy(id: string) {
  const copies = { ...state.workingCopies };
  delete copies[id];
  return copies;
}
export function clearWorkingCopy(id: string) {
  publish({ workingCopies: withoutCopy(id) });
}
const names = { exam: "Exam", quiz: "Quiz", slides: "Slide deck" };
export function saveDoc(doc: Doc) {
  const saved = { ...doc, updatedAt: new Date().toISOString() };
  publish({
    docs: state.docs.map((d) => (d.id === doc.id ? saved : d)),
    workingCopies: withoutCopy(doc.id),
  });
}
export function duplicateDoc(id: string) {
  const doc = currentDoc(state, id);
  if (!doc) return;
  const now = new Date().toISOString();
  const copy: Doc = {
    ...structuredClone(doc),
    id: crypto.randomUUID(),
    title: "Copy of " + doc.title,
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };
  addDoc(copy);
  return copy;
}
export function deleteDoc(id: string) {
  const index = state.docs.findIndex((d) => d.id === id);
  const saved = state.docs[index];
  if (!saved) return;
  const draft = state.workingCopies[id];
  const reviews = { ...state.reviews };
  const review = reviews[id];
  delete reviews[id];
  publish({ reviews, docs: state.docs.filter((d) => d.id !== id), workingCopies: withoutCopy(id) });
  toast(names[saved.kind] + " deleted", () => {
    if (currentDoc(state, id)) return;
    const docs = [...state.docs];
    docs.splice(index, 0, saved);
    publish({
      docs,
      reviews: review ? { ...state.reviews, [id]: review } : state.reviews,
      workingCopies: draft ? { ...state.workingCopies, [id]: draft } : state.workingCopies,
    });
  });
}
export { questionMarks, sectionMarks, paperMarks, quizMarks } from "./marks";
