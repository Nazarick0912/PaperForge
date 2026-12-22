import { useEffect, useSyncExternalStore } from "react";
import {
  assessmentMarks,
  type Course,
  type SourceList,
  type SourceMetadataUpdate,
} from "@paperforge/shared";
import {
  deleteAssessment,
  getAssessment,
  listAssessments,
  saveAssessment,
} from "../api/assessments";
import { openSlideDeck, saveSlideDeck } from "../api/slides";
import { deleteSlideDeck, listSlideDecks, updateSourceMetadata } from "../api/slides-library";
import {
  listCourses,
  createCourse as postCourse,
  updateCourse,
  deleteCourse,
} from "../api/courses";
import { requestSources, deleteUploadedSource } from "../api/sources";
import type { Doc, DocMeta, DocSummary } from "./types";
import { withFreshIds } from "./factories";
import { toCanonical, toDoc, type Canonical } from "./codecs";
import {
  acceptDoc,
  clearDeletedCourse,
  forgetDoc,
  getWorkspace,
  draftDoc,
  saveState,
  same,
  switchWorkspace,
} from "./workspace";

export type Source = SourceList["sources"][number];
export const sourceTitle = (s: Source) => s.title || s.fileName || "Untitled source";
export const sourceProblem = (s: Source) =>
  s.status === "unusable" || !s.segmentCount ? "No usable text was extracted." : undefined;
interface Library {
  sources: Source[];
  courses: Course[];
  docs: DocSummary[];
  status: "loading" | "ready" | "error";
  error: string | null;
}
const initial: Library = { sources: [], courses: [], docs: [], status: "loading", error: null };
let state = initial;
let revision = 0;
let loading: AbortController | undefined;
const duplications = new Map<string, { busy: boolean; draft?: Doc }>();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function publish(patch: Partial<Library>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}
function mutate(patch: Partial<Library>) {
  publish(patch);
  // A list started before this mutation may contain older data.
  if (loading) void reload();
}
export function setWorkspaceUser(userId: string | null, options?: { discardDrafts?: boolean }) {
  if (!switchWorkspace(userId, options)) return;
  revision++;
  duplications.clear();
  loading?.abort();
  loading = undefined;
  publish(initial);
}
async function sources(signal: AbortSignal) {
  const results: Source[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await requestSources(signal, cursor);
    results.push(...page.sources);
    cursor = page.nextCursor;
    if (cursor) {
      if (seen.has(cursor)) throw new Error("Could not load all sources.");
      seen.add(cursor);
    }
  } while (cursor);
  return results;
}
export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Please try again.";
}
export async function reload() {
  loading?.abort();
  const controller = (loading = new AbortController());
  const { signal } = controller;
  publish({ status: "loading", error: null });
  try {
    const [courses, sourceList, assessments, decks] = await Promise.all([
      listCourses(signal),
      sources(signal),
      listAssessments(signal),
      listSlideDecks(signal),
    ]);
    if (signal.aborted) return;
    const docs: DocSummary[] = [
      ...assessments.map((a) => ({
        ...a,
        courseCode: a.courseCode ?? a.course ?? "",
        status: a.status ?? ("draft" as const),
      })),
      ...decks.map((deck) => ({
        ...deck,
        kind: "slides" as const,
        courseCode: deck.courseCode ?? "",
      })),
    ];
    publish({ courses, sources: sourceList, docs, status: "ready" });
  } catch (e) {
    if (!signal.aborted) publish({ status: "error", error: errorMessage(e) });
  } finally {
    if (loading === controller) loading = undefined;
  }
}
export function useLibrary() {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (state.status === "loading" && !loading) void reload();
  }, [snapshot]);
  return { ...snapshot, reload };
}
function check(epoch: number) {
  if (epoch !== revision) throw new Error("Your session has changed.");
}
export async function createCourse(input: Parameters<typeof postCourse>[0]) {
  const epoch = revision;
  const course = await postCourse(input);
  check(epoch);
  mutate({ courses: [...state.courses, course] });
  return course;
}
export async function renameCourse(id: string, title: string) {
  const epoch = revision;
  const course = await updateCourse(id, { title });
  check(epoch);
  mutate({ courses: state.courses.map((item) => (item.id === id ? course : item)) });
  return course;
}
export async function removeCourse(id: string) {
  const epoch = revision;
  const code = state.courses.find((course) => course.id === id)?.code;
  const workspace = getWorkspace();
  if (
    code &&
    Object.entries(workspace.saving).some(
      ([id, saving]) =>
        saving &&
        (draftDoc(workspace, id)?.courseCode === code || workspace.docs[id]?.courseCode === code),
    )
  )
    throw new Error("Wait for the document save to finish, then try again.");
  await deleteCourse(id);
  check(epoch);
  if (code) clearDeletedCourse(code);
  publish({ courses: state.courses.filter((item) => item.id !== id) });
  await reload();
}
export async function updateSource(id: string, patch: SourceMetadataUpdate) {
  const epoch = revision;
  const source = await updateSourceMetadata(id, patch);
  check(epoch);
  mutate({ sources: state.sources.map((s) => (s.id === id ? { ...s, ...source } : s)) });
  return source;
}
export async function deleteSource(id: string) {
  const epoch = revision;
  const result = await deleteUploadedSource(id);
  check(epoch);
  mutate({ sources: state.sources.filter((s) => s.id !== id) });
  return result;
}
function summary(id: string) {
  const entry = state.docs.find((d) => d.id === id);
  if (!entry) throw new Error("Document not found.");
  return entry;
}
export async function deleteDoc(id: string) {
  const epoch = revision;
  if (getWorkspace().saving[id]) throw new Error("Wait for the save to finish.");
  if (summary(id).kind === "slides") await deleteSlideDeck(id);
  else await deleteAssessment(id);
  check(epoch);
  forgetDoc(id);
  duplications.delete(id);
  mutate({ docs: state.docs.filter((d) => d.id !== id) });
}
export function metadata({ courseCode, status, createdAt, updatedAt }: DocMeta): DocMeta {
  return { courseCode, status, createdAt, updatedAt };
}
export function rememberDoc(value: Canonical, meta: Partial<DocMeta> = {}, submitted?: Doc) {
  const now = new Date().toISOString();
  const doc = toDoc(value, {
    courseCode: meta.courseCode ?? "",
    status: meta.status ?? "draft",
    createdAt: meta.createdAt ?? now,
    // Keep client display times out of the server version used to detect conflicts.
    updatedAt: meta.updatedAt ?? null,
  });
  const entry: DocSummary = {
    ...metadata(doc),
    updatedAt: doc.updatedAt ?? now,
    id: value.id,
    title: value.title,
    kind: doc.kind,
    ...("kind" in value
      ? {
          totalMarks: assessmentMarks(value) / 100,
          questionCount:
            value.kind === "quiz"
              ? value.questions.length
              : value.sections.reduce((n, s) => n + s.items.length, 0),
        }
      : {
          themeId: value.theme,
          slideCount: value.sections.reduce((n, s) => n + s.slides.length, 0),
        }),
  };
  acceptDoc(value, doc, submitted);
  mutate({ docs: [entry, ...state.docs.filter((d) => d.id !== entry.id)] });
  return doc;
}
export async function loadCanonical(kind: Doc["kind"], id: string, signal?: AbortSignal) {
  const value =
    kind === "slides" ? await openSlideDeck(id, signal) : await getAssessment(id, signal);
  if (
    value.id.toLowerCase() !== id.toLowerCase() ||
    ("kind" in value ? value.kind : "slides") !== kind
  )
    throw new Error("Document not found.");
  return value;
}
async function put(value: Canonical, meta: DocMeta, submitted?: Doc) {
  const epoch = revision;
  const saved =
    "kind" in value
      ? await saveAssessment(value, meta)
      : await saveSlideDeck(value, undefined, meta);
  check(epoch);
  if (saved.id !== value.id) throw new Error("The server returned a different document.");
  return rememberDoc(saved, { ...meta, updatedAt: null }, submitted);
}
export async function createDoc(doc: Doc) {
  const result = toCanonical(doc);
  if (!result.ok) throw new Error(result.issues[0]?.text ?? "Check your document.");
  return put(result.value, { ...metadata(doc), createdAt: null });
}
export async function duplicateDoc(id: string) {
  const epoch = revision;
  const original = summary(id);
  const attempt = duplications.get(id) ?? { busy: false };
  if (attempt.busy) throw new Error("Wait for the copy to finish.");
  attempt.busy = true;
  duplications.set(id, attempt);
  try {
    if (!attempt.draft) {
      const base = await loadCanonical(original.kind, id);
      check(epoch);
      const copy = withFreshIds(toDoc(base, metadata(original)));
      attempt.draft = { ...copy, title: "Copy of " + copy.title, status: "draft", updatedAt: null };
    }
    const saved = await createDoc(attempt.draft);
    duplications.delete(id);
    return saved;
  } finally {
    attempt.busy = false;
  }
}
// The existing API has no conditional write. Check its list timestamp just
// before PUT, fetching the full record only when the versions differ.
async function changedSinceLoad(saved: Doc, epoch: number) {
  const entry =
    saved.kind === "slides"
      ? (await listSlideDecks()).find((d) => d.id === saved.id)
      : (await listAssessments()).find((d) => d.id === saved.id);
  check(epoch);
  if (!entry) throw new Error("Document not found.");
  if (!entry.updatedAt || entry.updatedAt === saved.updatedAt) return false;
  const value = await loadCanonical(saved.kind, saved.id);
  check(epoch);
  const doc = toDoc(value, {
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    status: entry.status ?? "draft",
    courseCode: entry.courseCode ?? ("course" in entry ? entry.course : null) ?? "",
  });
  if (!saved.updatedAt && same(saved, doc)) return false;
  acceptDoc(value, doc);
  mutate({
    docs: state.docs.map((item) =>
      item.id === doc.id ? { ...entry, ...metadata(doc), kind: doc.kind } : item,
    ),
  });
  return true;
}
export async function saveDoc(id: string): Promise<boolean> {
  const snapshot = getWorkspace();
  const doc = draftDoc(snapshot, id);
  if (!doc || snapshot.saving[id] || snapshot.conflicts[id] || !snapshot.docs[id]) return false;
  const epoch = revision;
  saveState(id, true);
  try {
    const result = toCanonical(doc, snapshot.bases[id]);
    if (!result.ok) {
      const first = result.issues[0];
      saveState(id, false, first?.text ?? "Check your document.", first);
      return false;
    }
    if (await changedSinceLoad(snapshot.docs[id], epoch)) {
      saveState(id, false);
      return false;
    }
    check(epoch);
    await put(result.value, metadata(doc), doc);
    if (epoch !== revision) return false;
    saveState(id, false);
    return true;
  } catch (error) {
    if (epoch === revision) saveState(id, false, errorMessage(error));
    return false;
  }
}
