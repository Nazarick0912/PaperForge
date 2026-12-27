import { useEffect, useSyncExternalStore } from "react";
import {
  assessmentMarks,
  LEGACY_DOCUMENT_REVISION,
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
import { isApiClientError } from "../api/errors";
import {
  assignSourceCourse,
  deleteSlideDeck,
  listSlideDecks,
  updateSourceMetadata,
} from "../api/slides-library";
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
  sameValue,
  switchWorkspace,
} from "./workspace";

export type Source = SourceList["sources"][number];
export const sourceTitle = (s: Source) => s.title || s.fileName || "Untitled source";

export function secondarySourceFileName(source: Source) {
  const { fileName, title } = source;
  if (!fileName || !title) return;
  const normalise = (name: string) =>
    name
      .replace(/[_\s]+/g, " ")
      .trim()
      .toLowerCase();
  const stem = fileName.replace(/\.[^.]+$/, "");
  if (normalise(title) !== normalise(stem) && normalise(title) !== normalise(fileName))
    return fileName;
}
// An unread scan can keep a few segments, such as page numbers, and still have nothing to extract.
export const canUseForStructure = (s: Source) =>
  s.status !== "unusable" && s.segmentCount > 0 && s.readiness?.state !== "unusable";
export const canUseForTeaching = (s: Source) =>
  canUseForStructure(s) && s.generationEligible !== false;
type Resource = "courses" | "sources" | "assessments" | "slides";
interface Library {
  sources: Source[];
  courses: Course[];
  docs: DocSummary[];
  loading: boolean;
  errors: Partial<Record<Resource, string>>;
}
const initial: Library = { sources: [], courses: [], docs: [], loading: true, errors: {} };
let state = initial;
// The list response omits extraction mode. Keep confirmed text-only uploads for this workspace.
const textOnlyUploads = new Set<string>();
export function rememberTextOnly(id: string) {
  textOnlyUploads.add(id);
}
export function wasTextOnly(id: string) {
  return textOnlyUploads.has(id);
}
let revision = 0;
let loading: AbortController | undefined;
const duplications = new Map<string, { busy: boolean; draft?: Doc; sourceKey?: string }>();
const hiddenCreations = new Set<string>();
const cancelledKey = (userId: string) => "paperforge:cancelled:" + userId;
function cancelledIds(userId: string) {
  try {
    return sessionStorage.getItem(cancelledKey(userId))?.split(",") ?? [];
  } catch {
    return [];
  }
}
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
  textOnlyUploads.clear();
  duplications.clear();
  hiddenCreations.clear();
  if (userId) for (const id of cancelledIds(userId)) hiddenCreations.add(id);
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
  loading = new AbortController();
  const { signal } = loading;
  publish({ loading: true, errors: {} });
  const [courses, sourceList, assessments, slides] = await Promise.allSettled([
    listCourses(signal),
    sources(signal),
    listAssessments(signal).then((list): DocSummary[] =>
      list.map((a) => ({
        ...a,
        courseCode: a.courseCode ?? a.course ?? "",
        status: a.status ?? "draft",
      })),
    ),
    listSlideDecks(signal).then((list): DocSummary[] =>
      list.map((deck) => ({
        ...deck,
        kind: "slides",
        courseCode: deck.courseCode ?? "",
      })),
    ),
  ]);
  if (signal.aborted) return;
  loading = undefined;
  const errors: Library["errors"] = {};
  function latest<T>(key: Resource, result: PromiseSettledResult<T>, previous: T) {
    if (result.status === "fulfilled") return result.value;
    errors[key] = errorMessage(result.reason);
    return previous;
  }
  const papers = latest(
    "assessments",
    assessments,
    state.docs.filter((d) => d.kind !== "slides"),
  );
  const decks = latest(
    "slides",
    slides,
    state.docs.filter((d) => d.kind === "slides"),
  );
  publish({
    courses: latest("courses", courses, state.courses),
    sources: latest("sources", sourceList, state.sources),
    docs: [...papers, ...decks].filter((doc) => !hiddenCreations.has(doc.id)),
    loading: false,
    errors,
  });
}
export function useLibrary(scope?: Resource | Doc["kind"]) {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (state.loading && !loading) void reload();
  }, [snapshot]);
  const resource = scope === "exam" || scope === "quiz" ? "assessments" : scope;
  const { errors } = snapshot;
  const failures = Object.keys(errors);
  const error = resource
    ? (errors[resource] ?? null)
    : failures.length
      ? "Could not load " +
        failures.join(", ") +
        ". " +
        [...new Set(Object.values(errors))].join(" ")
      : null;
  const status = snapshot.loading ? "loading" : error ? "error" : "ready";
  return { ...snapshot, status, error, reload };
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
export async function updateSource(id: string, patch: SourceMetadataUpdate, signal?: AbortSignal) {
  const epoch = revision;
  const source = await updateSourceMetadata(id, patch, signal);
  signal?.throwIfAborted();
  check(epoch);
  mutate({ sources: state.sources.map((s) => (s.id === id ? { ...s, ...source } : s)) });
  return source;
}
export async function updateSources(ids: string[], courseCode: string | null) {
  const epoch = revision;
  const sources = await assignSourceCourse({ ids, courseCode });
  check(epoch);
  const updated = new Map(sources.map((source) => [source.id.toLowerCase(), source]));
  mutate({
    sources: state.sources.map((source) => {
      const metadata = updated.get(source.id.toLowerCase());
      return metadata ? { ...source, ...metadata } : source;
    }),
  });
  return ids.filter((id) => !updated.has(id.toLowerCase()));
}
export async function deleteSource(id: string, confirmation?: string) {
  const epoch = revision;
  const result = await deleteUploadedSource(id, confirmation);
  check(epoch);
  if ("unconfirmed" in result) return result;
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
export function rememberDoc(
  value: Canonical,
  meta: Partial<DocMeta> = {},
  outcome?: Doc | "conflict",
) {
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
  acceptDoc(value, doc, outcome);
  mutate({ docs: [entry, ...state.docs.filter((d) => d.id !== entry.id)] });
  return doc;
}
async function loadCanonical(kind: Doc["kind"], id: string, signal?: AbortSignal) {
  const saved =
    kind === "slides" ? await openSlideDeck(id, signal) : await getAssessment(id, signal);
  const { value } = saved;
  if (
    value.id.toLowerCase() !== id.toLowerCase() ||
    ("kind" in value ? value.kind : "slides") !== kind
  )
    throw new Error("Document not found.");
  return saved;
}
async function put(
  value: Canonical,
  meta: DocMeta,
  submitted?: Doc,
  signal?: AbortSignal,
  expected?: string,
) {
  const epoch = revision;
  const saved =
    "kind" in value
      ? await saveAssessment(value, meta, signal, expected)
      : await saveSlideDeck(value, signal, meta, expected);
  signal?.throwIfAborted();
  check(epoch);
  if (saved.value.id !== value.id) throw new Error("The server returned a different document.");
  return rememberDoc(saved.value, { ...meta, updatedAt: saved.revision }, submitted);
}
export async function createDoc(doc: Doc, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const result = toCanonical(doc);
  if (!result.ok) throw new Error(result.issues[0]?.text ?? "Check your document.");
  const submitted = result.value;
  const epoch = revision;
  // A list can see the new ID before the PUT response arrives. Publish only on success.
  if (signal) hiddenCreations.add(doc.id);
  function markCancelled(userId: string | null, cancelled: boolean) {
    if (cancelled) hiddenCreations.add(doc.id);
    else hiddenCreations.delete(doc.id);
    if (userId) {
      try {
        const ids = new Set(cancelledIds(userId));
        if (cancelled) ids.add(doc.id);
        else ids.delete(doc.id);
        sessionStorage.setItem(cancelledKey(userId), [...ids].join(","));
      } catch {
        // The in-memory exclusion still applies when storage is unavailable.
      }
    }
  }
  async function discard() {
    if (epoch !== revision) return;
    const { userId } = getWorkspace();
    markCancelled(userId, true);
    function keep() {
      if (epoch !== revision) return;
      markCancelled(userId, false);
      void reload();
    }
    try {
      const { value: saved, revision: expected } = await loadCanonical(doc.kind, doc.id);
      if (epoch !== revision) return;
      if (JSON.stringify(saved) !== JSON.stringify(submitted)) {
        return keep();
      }
      // Course and status are submitted separately from the document body.
      const entries = doc.kind === "slides" ? await listSlideDecks() : await listAssessments();
      const entry = entries.find((item) => item.id === doc.id);
      if (epoch !== revision || !entry) return;
      const course = entry.courseCode ?? ("course" in entry ? entry.course : null) ?? "";
      if (
        entry.updatedAt !== expected ||
        entry.title !== saved.title ||
        course !== doc.courseCode ||
        (entry.status ?? "draft") !== doc.status
      ) {
        keep();
      } else if (doc.kind === "slides") {
        await deleteSlideDeck(doc.id, undefined, expected);
      } else {
        await deleteAssessment(doc.id, expected);
      }
    } catch (error) {
      if (isApiClientError(error) && error.apiCode === "REVISION_CONFLICT") keep();
      // Keep the ID hidden if cleanup cannot verify or delete the submitted draft.
    }
  }
  try {
    const saved = await put(submitted, { ...metadata(doc), createdAt: null }, undefined, signal);
    if (epoch === revision) hiddenCreations.delete(doc.id);
    return saved;
  } catch (error) {
    if (signal?.aborted) void discard();
    else signal?.addEventListener("abort", discard, { once: true });
    throw error;
  }
}
export class IncompleteCopyError extends Error {}
export async function duplicateDoc(id: string, savedOnly = false) {
  const epoch = revision;
  const original = summary(id);
  const attempt = duplications.get(id) ?? { busy: false };
  if (attempt.busy) throw new Error("Wait for the copy to finish.");
  attempt.busy = true;
  duplications.set(id, attempt);
  try {
    const workspace = getWorkspace();
    const local = savedOnly ? undefined : workspace.workingCopies[id];
    if (local && !toCanonical(local, workspace.bases[id]).ok)
      throw new IncompleteCopyError(
        "Finish \u201c" +
          (local.title.trim() || original.title) +
          "\u201d before copying your latest edits.",
      );
    const doc = local ?? (await loadDocument(original)).doc;
    check(epoch);
    const sourceKey = JSON.stringify({ ...doc, createdAt: null, updatedAt: null });
    if (!attempt.draft || attempt.sourceKey !== sourceKey) {
      const copy = withFreshIds(doc);
      attempt.sourceKey = sourceKey;
      attempt.draft = { ...copy, title: "Copy of " + copy.title, status: "draft", updatedAt: null };
    }
    const saved = await createDoc(attempt.draft);
    duplications.delete(id);
    return saved;
  } finally {
    attempt.busy = false;
  }
}
const deletedMessage = "This document was deleted elsewhere. Your draft is still here.";

async function currentEntry(kind: Doc["kind"], id: string, signal?: AbortSignal) {
  const entry =
    kind === "slides"
      ? (await listSlideDecks(signal)).find((d) => d.id === id)
      : (await listAssessments(signal)).find((d) => d.id === id);
  if (!entry) throw new Error(deletedMessage);
  return {
    ...entry,
    kind,
    status: entry.status ?? "draft",
    courseCode: entry.courseCode ?? ("course" in entry ? entry.course : null) ?? "",
  };
}

export async function loadDocument(
  entry: (DocMeta & Pick<Doc, "id" | "kind">) | Pick<Doc, "id" | "kind">,
  signal?: AbortSignal,
) {
  const { kind, id } = entry;
  const { value, revision: updatedAt } = await loadCanonical(kind, id, signal);
  // Course and status come from the list. Never combine snapshots across an edit.
  const current =
    "updatedAt" in entry && (entry.updatedAt ?? LEGACY_DOCUMENT_REVISION) === updatedAt
      ? entry
      : await currentEntry(kind, id, signal);
  if ((current.updatedAt ?? LEGACY_DOCUMENT_REVISION) !== updatedAt)
    throw new Error("The document changed while opening. Please try again.");
  return { value, doc: toDoc(value, { ...metadata(current), updatedAt }), revision: updatedAt };
}

// The list can reveal a conflict early. Only the revision from the body can authorize a save.
async function unchangedRevision(saved: Doc, epoch: number, signal?: AbortSignal, force = false) {
  const entry = await currentEntry(saved.kind, saved.id, signal);
  check(epoch);
  if (!force && (entry.updatedAt ?? LEGACY_DOCUMENT_REVISION) === saved.updatedAt)
    return saved.updatedAt;
  const { value, doc } = await loadDocument(entry, signal);
  check(epoch);
  if (
    !force &&
    !saved.updatedAt &&
    same(saved, doc) &&
    sameValue(getWorkspace().bases[saved.id], value)
  )
    return doc.updatedAt;
  rememberDoc(value, metadata(doc), force ? "conflict" : undefined);
  return undefined;
}
export async function refreshForExport(doc: Doc, signal: AbortSignal) {
  const unchanged = await unchangedRevision(doc, revision, signal);
  signal.throwIfAborted();
  const current = getWorkspace();
  return !unchanged || current.docs[doc.id] !== doc || !!current.workingCopies[doc.id];
}

export async function saveDoc(id: string, signal?: AbortSignal): Promise<boolean> {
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
    const expected = await unchangedRevision(snapshot.docs[id], epoch, signal);
    if (!expected) {
      saveState(id, false);
      return false;
    }
    check(epoch);
    signal?.throwIfAborted();
    // A dispatched PUT may already have committed. Record its outcome even if export closes.
    signal = undefined;
    try {
      await put(result.value, metadata(doc), doc, undefined, expected);
    } catch (error) {
      if (!isApiClientError(error) || error.apiCode !== "REVISION_CONFLICT") throw error;
      check(epoch);
      await unchangedRevision(snapshot.docs[id], epoch, undefined, true);
      check(epoch);
      saveState(id, false);
      return false;
    }
    if (epoch !== revision) return false;
    saveState(id, false);
    return true;
  } catch (error) {
    const message =
      isApiClientError(error) && error.status === 404 ? deletedMessage : errorMessage(error);
    if (epoch === revision) saveState(id, false, signal?.aborted ? undefined : message);
    return false;
  }
}
