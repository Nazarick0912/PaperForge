import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setAssessmentCourse } from "../api/assessments";
import {
  createDoc,
  getWorkspace,
  loadDocument,
  metadata,
  newDeck,
  newQuiz,
  newQuizQuestion,
  rememberDoc,
  saveDoc,
  setWorkingCopy,
  setWorkspaceUser,
  toCanonical,
  useDraftEditor,
  useLibrary,
} from "./index";

const expected = "X-PaperForge-Expected-Revision";
const revision = "X-PaperForge-Revision";
const initial = "2026-12-01T00:00:00.000Z";
const edited = "2026-12-01T00:00:00.001Z";
const user = crypto.randomUUID();

afterEach(() => {
  setWorkspaceUser(null);
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

function server(slides = false) {
  setWorkspaceUser(user);
  const quiz = newQuiz("Original");
  quiz.questions = [
    { ...newQuizQuestion("trueFalse"), prompt: "Is water wet?", explanation: "Yes." },
  ];
  const doc = slides ? newDeck("Original") : quiz;
  const result = toCanonical(doc);
  if (!result.ok) throw new Error("Invalid fixture");
  const original = result.value;
  const list = slides ? "/api/v1/slides" : "/api/v1/assessments";
  const path = list + "/" + doc.id;
  const state = { value: original, updatedAt: initial, courseCode: "", deleted: false };
  const meta = () => ({
    id: doc.id,
    status: doc.status,
    courseCode: state.courseCode || null,
    createdAt: initial,
    updatedAt: state.updatedAt,
  });
  function edit() {
    state.value = { ...state.value, title: "Other tab" };
    state.updatedAt = edited;
  }
  const writes: (string | null)[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (url === list) {
      const entry = { ...meta(), title: state.value.title };
      if (slides)
        return Response.json({
          decks: state.deleted ? [] : [{ ...entry, themeId: "academic-clean", slideCount: 1 }],
        });
      return Response.json(
        state.deleted
          ? []
          : [
              {
                ...entry,
                kind: "quiz",
                course: null,
                subject: null,
                totalMarks: 1,
                questionCount: 1,
              },
            ],
      );
    }
    if (String(url).split("?")[0] !== path) {
      if (url === "/api/v1/courses") return Response.json({ courses: [] });
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      return Response.json(slides ? [] : { decks: [] });
    }
    if (init?.method === "PATCH") {
      state.courseCode = JSON.parse(String(init.body)).courseCode;
      state.updatedAt = edited;
      return Response.json(meta());
    }
    if (init?.method === "PUT" || init?.method === "DELETE") {
      const token = new Headers(init.headers).get(expected);
      writes.push(token);
      if (token && (state.deleted || token !== state.updatedAt))
        return Response.json(
          { error: { code: "REVISION_CONFLICT", message: "The document changed." } },
          { status: 409 },
        );
      if (init.method === "DELETE") {
        state.deleted = true;
        return slides
          ? Response.json({ deleted: true, id: doc.id })
          : new Response(null, { status: 204 });
      }
      state.value = JSON.parse(String(init.body));
      state.updatedAt = new Date(Date.parse(state.updatedAt) + 1).toISOString();
    }
    return Response.json(state.value, { headers: { [revision]: state.updatedAt } });
  });
  vi.stubGlobal("fetch", fetcher);
  return { doc, original, state, writes, edit, fetcher, list, path };
}

it.each([false, true])(
  "keeps the losing draft when both tabs pass preflight (slides %s)",
  async (slides) => {
    const { doc, original, state, writes } = server(slides);
    vi.resetModules();
    const other = await import("./index");
    other.setWorkspaceUser(user);
    try {
      const a = rememberDoc(original, { updatedAt: initial });
      const b = other.rememberDoc(original, { updatedAt: initial });
      setWorkingCopy({ ...a, title: "First edit" });
      other.setWorkingCopy({ ...b, title: "Second edit" });
      expect(await Promise.all([saveDoc(doc.id), other.saveDoc(doc.id)])).toEqual([true, false]);
      expect(writes).toEqual([initial, initial]);
      expect(state.value.title).toBe("First edit");
      const workspace = other.getWorkspace();
      expect(workspace.docs[doc.id]?.title).toBe("First edit");
      expect(workspace.workingCopies[doc.id]?.title).toBe("Second edit");
      expect(workspace.conflicts[doc.id]).toBe(true);
    } finally {
      other.setWorkspaceUser(null);
    }
  },
);

it.each(["before list", "before delete"] as const)(
  "unhides a cancelled creation edited %s",
  async (when) => {
    const { doc, state, edit, fetcher, list, writes } = server(when === "before list");
    const { result } = renderHook(() => useLibrary());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const controller = new AbortController();
    const normal = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "PUT") throw new Error("Lost response");
      if (when === "before delete" && init?.method === "DELETE") edit();
      if (controller.signal.aborted && when === "before list" && url === list)
        state.updatedAt = edited;
      return normal(url, init);
    });
    await expect(createDoc(doc, controller.signal)).rejects.toThrow();
    await act(async () => result.current.reload());
    expect(result.current.docs).toHaveLength(0);
    await act(async () => controller.abort());
    await waitFor(() => expect(result.current.docs[0]?.id).toBe(doc.id));
    expect(state.deleted).toBe(false);
    expect(writes).toEqual(when === "before list" ? [] : [initial]);
  },
);

it("uses the compared body revision and then the PUT revision for consecutive saves", async () => {
  const { doc, original, writes } = server();
  const base = rememberDoc(original);
  setWorkingCopy({ ...base, title: "One" });
  expect(await saveDoc(doc.id)).toBe(true);
  expect(getWorkspace().docs[doc.id]?.updatedAt).toBe(edited);
  setWorkingCopy({ ...base, title: "Two" });
  expect(await saveDoc(doc.id)).toBe(true);
  expect(writes).toEqual([initial, edited]);
});

it("saves after a course PATCH without conflicting with its own change", async () => {
  const { doc, writes } = server();
  const meta = await setAssessmentCourse(doc.id, "CS", new AbortController().signal);
  const saved = await loadDocument({ ...meta, kind: "quiz", courseCode: "CS" });
  const base = rememberDoc(saved.value, metadata(saved.doc));
  setWorkingCopy({ ...base, title: "Edited" });
  expect(await saveDoc(doc.id)).toBe(true);
  expect(writes).toEqual([edited]);
});

it("never gives an older body a newer list revision", async () => {
  const { doc, edit, original, fetcher, path, writes } = server();
  const normal = fetcher.getMockImplementation()!;
  edit();
  fetcher.mockImplementation(async (url, init) =>
    url === path
      ? Response.json(original, { headers: { [revision]: initial } })
      : normal(url, init),
  );
  const { result } = renderHook(() => useDraftEditor("quiz", doc.id));
  await waitFor(() => expect(result.current.status).toBe("error"));
  expect(getWorkspace().docs[doc.id]).toBeUndefined();
  expect(writes).toEqual([]);
});

it("keeps the draft when another tab deletes the document after preflight", async () => {
  const { doc, state, fetcher, writes } = server();
  const normal = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((url, init) => {
    if (init?.method === "PUT") state.deleted = true;
    return normal(url, init);
  });
  const { result } = renderHook(() => useDraftEditor("quiz", doc.id));
  await waitFor(() => expect(result.current.status).toBe("ready"));
  act(() => setWorkingCopy({ ...doc, title: "Unsaved" }));
  await act(async () => {
    expect(await saveDoc(doc.id)).toBe(false);
  });
  expect(result.current.saveError).toMatch(/deleted/);
  expect(result.current.doc?.title).toBe("Unsaved");
  expect(writes).toEqual([initial]);
});
