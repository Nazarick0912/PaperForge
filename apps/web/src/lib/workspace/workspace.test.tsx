import { MemoryRouter, Route, Routes } from "react-router";
import { QuizEditor } from "../../features/quiz";
import { StudioHub, Toaster } from "../../components/studio";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssessmentPresentationProfileSchema, LEGACY_DOCUMENT_REVISION } from "@paperforge/shared";
import {
  getWorkspace,
  removeCourse,
  renameCourse,
  setWorkspaceUser,
  useDraftEditor,
  useLibrary,
  type QuizDoc,
} from "./index";
import { useProposal } from "../../components/studio/Rewrite";
import { AuthProvider, useAuth } from "../../features/auth";
import { listCourses } from "../api/courses";
const first = crypto.randomUUID(),
  second = crypto.randomUUID();
const text = { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "True?" }] }] };
const question = {
  id: crypto.randomUUID(),
  prompt: text,
  marksHundredths: 100,
  sourceReferences: [],
  kind: "trueFalse",
  correctAnswer: true,
  explanation: text,
};
function quiz(id: string, title: string) {
  return { id, kind: "quiz", title, sourceReferences: [], questions: [question] };
}
const fetcher = vi.fn<typeof fetch>();
let updatedAt: string | null;
let courseCode: string;
let questionCount: number;
let put: (body: string) => Promise<Response>;
let load: (id: string) => Promise<Response>;
const cursor = crypto.randomUUID();
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method === "PUT");
async function versioned(request: Promise<Response>) {
  const response = await request;
  if (response.ok)
    response.headers.set("X-PaperForge-Revision", updatedAt ?? LEGACY_DOCUMENT_REVISION);
  return response;
}
beforeEach(() => {
  setWorkspaceUser(crypto.randomUUID());
  updatedAt = null;
  courseCode = "CAT 304";
  questionCount = 1;
  put = async (body) => Response.json(JSON.parse(body));
  load = async (id) => Response.json(quiz(id, id === first ? "First" : "Second"));
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (url, init) => {
      if (init?.method === "DELETE")
        return Response.json(
          { error: { code: "HTTP_ERROR", message: "This exam is protected." } },
          { status: 409 },
        );
      if (init?.method === "PUT") return versioned(put(String(init.body)));
      switch (url) {
        case "/api/v1/courses":
          return Response.json({ courses: [] });
        case "/api/v1/sources":
          return Response.json({ sources: [], nextCursor: cursor });
        case "/api/v1/sources?cursor=" + cursor:
          return Response.json({
            sources: [
              {
                id: cursor,
                fileName: "Course.pdf",
                format: "pdf",
                status: "ready",
                segmentCount: 1,
                warningCount: 0,
                retainedVisualCount: 0,
                unresolvedVisualCount: 0,
              },
            ],
          });
        case "/api/v1/slides":
          return Response.json({ decks: [] });
        case "/api/v1/assessments":
          return Response.json(
            [first, second].map((id) => ({
              id,
              kind: "quiz",
              title: id === first ? "First" : "Second",
              course: null,
              courseCode,
              status: "draft",
              subject: null,
              totalMarks: questionCount,
              questionCount,
              createdAt: null,
              updatedAt,
            })),
          );
        default:
          return versioned(load(String(url).split("/").at(-1)!));
      }
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setWorkspaceUser(null);
});
function Editor({ id = first }: { id?: string }) {
  const editor = useDraftEditor<QuizDoc>("quiz", id);
  const library = useLibrary();
  const q = editor.doc?.questions[0];
  const proposal = useProposal(id, q, (next) =>
    editor.update((d) => {
      d.questions[0] = next;
    }),
  );
  if (!editor.doc) return <p>{editor.error ?? editor.status}</p>;
  return (
    <>
      <span>{library.sources[0]?.fileName}</span>
      <span>{library.docs.find((entry) => entry.id === id)?.questionCount} questions</span>
      <span>{library.docs.find((entry) => entry.id === id)?.totalMarks} marks</span>
      <input
        aria-label="Title"
        value={editor.doc.title}
        onChange={(e) =>
          editor.update(
            (d) => {
              d.title = e.target.value;
            },
            { coalesceKey: "title" },
          )
        }
      />
      <button onClick={() => void editor.save()}>Save</button>
      <button
        onClick={() =>
          editor.update((d) => {
            d.courseCode = "";
          })
        }
      >
        Clear course
      </button>
      <button onClick={() => void proposal.suggest(async () => ({ ...q!, marksHundredths: 200 }))}>
        Suggest
      </button>
      <button
        onClick={() => proposal.value && proposal.edit({ ...proposal.value, marksHundredths: 300 })}
      >
        Edit suggestion
      </button>
      {proposal.value && (
        <>
          <button onClick={proposal.keep}>Keep</button>
          <button onClick={proposal.revert}>Revert</button>
        </>
      )}
      <span>{proposal.value?.marksHundredths ?? q?.marksHundredths} units</span>
      <span>{editor.saving ? "Saving" : editor.dirty ? "Dirty" : "Saved"}</span>
      {editor.saveError && <p role="alert">{editor.saveError}</p>}
    </>
  );
}
function type(title: string) {
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: title } });
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("preserves edits during a save, rejects overlap, and sends metadata including a cleared course", async () => {
  const save = deferred();
  put = () => save.promise;
  render(<Editor />);
  await screen.findByDisplayValue("First");
  expect(screen.getByText("Course.pdf")).toBeInTheDocument();
  type("Sent");
  click("Save");
  type("New edit");
  click("Save");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(
    "/api/v1/assessments/" + first + "?courseCode=CAT+304&status=draft",
  );
  await act(async () => save.resolve(Response.json(quiz(first, "Sent"))));
  expect(screen.getByLabelText("Title")).toHaveValue("New edit");
  expect(screen.getByText("Dirty")).toBeInTheDocument();
  put = async (body) => Response.json(JSON.parse(body));
  click("Clear course");
  click("Save");
  await screen.findByText("Saved");
  expect(writes()[1]?.[0]).toBe("/api/v1/assessments/" + first + "?courseCode=&status=draft");
});
it("coalesces typing and keeps an undo back to the original during a save dirty", async () => {
  const save = deferred();
  put = () => save.promise;
  render(<Editor />);
  await screen.findByDisplayValue("First");
  type("A");
  type("AB");
  fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
  fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
  await act(async () => save.resolve(Response.json(quiz(first, "AB"))));
  expect(screen.getByLabelText("Title")).toHaveValue("First");
  expect(screen.getByText("Dirty")).toBeInTheDocument();
});
it("retains a rejected draft across navigation, warns on unload and retries", async () => {
  put = async () =>
    Response.json(
      { error: { code: "HTTP_ERROR", message: "Cannot change provenance." } },
      { status: 409 },
    );
  const view = render(<Editor />);
  await screen.findByDisplayValue("First");
  type("Mine");
  click("Save");
  expect(await screen.findByRole("alert")).toHaveTextContent("Cannot change provenance.");
  view.unmount();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  render(<Editor />);
  expect(await screen.findByDisplayValue("Mine")).toBeInTheDocument();
  put = async (body) => Response.json(JSON.parse(body));
  click("Save");
  await screen.findByText("Saved");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});
it("ignores a stale load after navigating away and back", async () => {
  const stale = deferred();
  const pending = vi.fn(() => stale.promise);
  load = (id) => (id === first ? pending() : Promise.resolve(Response.json(quiz(id, "Second"))));
  const view = render(<Editor />);
  await waitFor(() => expect(pending).toHaveBeenCalled());
  view.rerender(<Editor id={second} />);
  await screen.findByDisplayValue("Second");
  load = async (id) => Response.json(quiz(id, "Fresh"));
  view.rerender(<Editor />);
  await screen.findByDisplayValue("Fresh");
  await act(async () => stale.resolve(Response.json(quiz(first, "Stale"))));
  expect(screen.getByLabelText("Title")).toHaveValue("Fresh");
});
it("drops drafts and ignores a delayed PUT on an account switch", async () => {
  const stale = deferred();
  put = () => stale.promise;
  const view = render(<Editor />);
  await screen.findByDisplayValue("First");
  type("Private");
  click("Save");
  await waitFor(() => expect(writes()).toHaveLength(1));
  view.unmount();
  setWorkspaceUser(crypto.randomUUID());
  load = async (id) => Response.json(quiz(id, "New account"));
  render(<Editor />);
  await screen.findByDisplayValue("New account");
  await act(async () => stale.resolve(Response.json(quiz(first, "Private"))));
  expect(screen.getByLabelText("Title")).toHaveValue("New account");
  expect(screen.getByText("Saved")).toBeInTheDocument();
});
it("locks quiz history until cancellation, then allows redo again", async () => {
  const fallback = fetcher.getMockImplementation()!;
  const rewrite = deferred();
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/rewrite") ? rewrite.promise : fallback(url, init),
  );
  render(
    <MemoryRouter initialEntries={["/quizzes/" + first]}>
      <Routes>
        <Route path="/quizzes/:id" element={<QuizEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const title = await screen.findByLabelText("Document title");
  fireEvent.change(title, { target: { value: "Another title" } });
  click("Undo");
  const redo = screen.getByRole("button", { name: "Redo" });
  expect(redo).toBeEnabled();
  click("Rewrite");
  click("Reword more clearly");
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/rewrite"))).toBe(true),
  );
  expect(redo).toBeDisabled();
  fireEvent.keyDown(window, { ctrlKey: true, key: "y" });
  expect(title).toHaveValue("First");
  click("Cancel");
  await act(async () => rewrite.resolve(Response.json({})));
  click("Redo");
  expect(title).toHaveValue("Another title");
});

it("replays proposal edits without saving the suggestion until Keep", async () => {
  render(<Editor />);
  await screen.findByDisplayValue("First");
  click("Suggest");
  await screen.findByText("200 units");
  click("Edit suggestion");
  expect(screen.getByText("300 units")).toBeInTheDocument();
  fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
  expect(screen.getByText("200 units")).toBeInTheDocument();
  click("Save");
  await screen.findByText("Saved");
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).questions[0].marksHundredths).toBe(100);
  click("Revert");
  expect(screen.getByText("100 units")).toBeInTheDocument();
  click("Suggest");
  await screen.findByText("200 units");
  click("Keep");
  await screen.findByText("Saved");
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).questions[0].marksHundredths).toBe(200);
});

it("keeps invalid changes local until the document is valid", async () => {
  render(<Editor />);
  await screen.findByDisplayValue("First");
  type("");
  click("Save");
  expect(await screen.findByRole("alert")).toHaveTextContent(/title/i);
  expect(writes()).toHaveLength(0);
  expect(screen.getByText("Dirty")).toBeInTheDocument();
  type("Fixed");
  click("Save");
  await screen.findByText("Saved");
  expect(writes()).toHaveLength(1);
});
it("copies the server document with fresh IDs and confirms before deleting", async () => {
  render(
    <MemoryRouter>
      <StudioHub kind="quiz" cover={() => null} />
      <Toaster />
    </MemoryRouter>,
  );
  await screen.findByText("First");
  click("Actions for First");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  await screen.findByText("Copy of First");
  const copy = JSON.parse(String(writes()[0]?.[1]?.body));
  expect(copy.id).not.toBe(first);
  expect(copy.questions[0].id).not.toBe(question.id);
  expect(copy.questions[0].prompt).toEqual(question.prompt);
  click("Actions for First");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
  await screen.findByRole("dialog");
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  click("Delete");
  expect(await screen.findByText("This exam is protected.")).toBeInTheDocument();
  expect(screen.getByText("First")).toBeInTheDocument();
});

it("retries duplicating a document with the same copy after a lost save response", async () => {
  const presentationProfile = AssessmentPresentationProfileSchema.parse({
    confidentialityLabel: "SULIT",
    headerMeta: { instructions: ["Write clearly."] },
  });
  load = async (id) => Response.json({ ...quiz(id, "First"), presentationProfile });
  const copies = new Map<string, unknown>();
  put = async (body) => {
    const copy = JSON.parse(body);
    copies.set(copy.id, copy);
    if (writes().length === 1) throw new Error("Lost response");
    return Response.json(copy);
  };
  render(
    <MemoryRouter>
      <StudioHub kind="quiz" cover={() => null} />
      <Toaster />
    </MemoryRouter>,
  );
  await screen.findByText("First");
  for (let i = 0; i < 2; i++) {
    click("Actions for First");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
    await screen.findByText(i === 0 ? "Unable to reach the PaperForge backend." : "Copy of First");
  }
  expect(copies.size).toBe(1);
  expect([...copies.values()][0]).toMatchObject({ presentationProfile });
  expect(writes()[1]?.[1]?.body).toBe(writes()[0]?.[1]?.body);
});

it("copies the latest saved revision after a failed saved copy", async () => {
  let title = "First";
  load = async (id) => Response.json(quiz(id, title));
  put = async (body) => {
    const copy = JSON.parse(body);
    if (writes().length === 1) throw new Error("Lost response");
    if (copy.id === first) title = copy.title;
    return Response.json(copy);
  };
  render(
    <MemoryRouter>
      <Editor />
      <StudioHub kind="quiz" cover={() => null} />
      <Toaster />
    </MemoryRouter>,
  );
  await screen.findByLabelText("Title");
  await screen.findByText("First");
  async function copySavedVersion(name: string) {
    type("");
    click("Actions for " + name);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy saved version" }));
  }
  await copySavedVersion("First");
  await screen.findByText("Unable to reach the PaperForge backend.");
  type("Revised");
  click("Save");
  await screen.findByText("Saved");
  await copySavedVersion("Revised");
  await screen.findByText("Copy of Revised");
  const [failed, , retried] = writes().map(([, init]) => JSON.parse(String(init?.body)));
  expect(retried.id).not.toBe(failed.id);
});

it.each(["delete", "rename"])(
  "can save a dirty document after a local course %s",
  async (action) => {
    updatedAt = "2026-12-01T00:00:00.000Z";
    let course = {
      id: crypto.randomUUID(),
      code: courseCode,
      title: "Authoring",
      description: "",
      createdAt: updatedAt,
      updatedAt,
    };
    let deleted = false;
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (url === "/api/v1/courses") return Response.json({ courses: deleted ? [] : [course] });
      if (url === "/api/v1/courses/" + course.id) {
        if (init?.method === "DELETE") {
          deleted = true;
          courseCode = "";
          updatedAt = "2026-12-02T00:00:00.000Z";
          return Response.json({ id: course.id, deleted: true });
        }
        course = { ...course, title: "Renamed" };
        return Response.json({ course });
      }
      return fallback(url, init);
    });
    render(<Editor />);
    await screen.findByLabelText("Title");
    type("Local draft");
    await act(async () => {
      if (action === "delete") await removeCourse(course.id);
      else await renameCourse(course.id, "Renamed");
    });
    if (action === "rename") expect(getWorkspace().docs[first]?.updatedAt).toBe(updatedAt);
    click("Save");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(JSON.parse(String(writes()[0]?.[1]?.body)).title).toBe("Local draft");
    expect(
      new URL(String(writes()[0]?.[0]), "https://example.test").searchParams.get("courseCode"),
    ).toBe(action === "delete" ? "" : course.code);
  },
);

it("refreshes dashboard counts when a save detects a newer document", async () => {
  updatedAt = "2026-12-01T00:00:00.000Z";
  render(<Editor />);
  await screen.findByText("1 questions");
  await screen.findByLabelText("Title");
  type("Local draft");
  updatedAt = "2026-12-02T00:00:00.000Z";
  questionCount = 2;
  load = async () =>
    Response.json({
      ...quiz(first, "Other tab"),
      questions: [question, { ...question, id: crypto.randomUUID() }],
    });
  click("Save");
  expect(await screen.findByText("2 questions")).toBeVisible();
  expect(screen.getByText("2 marks")).toBeVisible();
  expect(writes()).toHaveLength(0);
});

it("restores after session expiry, isolates another account and discards on explicit sign-out", async () => {
  const account = {
    id: crypto.randomUUID(),
    email: "educator@example.test",
    displayName: "Educator",
    role: "educator",
    disabled: false,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };
  const other = { ...account, id: crypto.randomUUID(), displayName: "Other educator" };
  const normalFetch = fetcher.getMockImplementation()!;
  let active = account;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/auth/me" || url === "/api/v1/auth/login")
      return Response.json({ user: active });
    if (url === "/api/v1/auth/logout") return Response.json({ ok: true });
    return normalFetch(url, init);
  });
  function SessionEditor() {
    const auth = useAuth();
    return (
      <>
        <button onClick={() => void auth.login({ email: active.email, password: "test password" })}>
          Sign in
        </button>
        {auth.user && (
          <>
            <button onClick={() => void auth.logout()}>Sign out</button>
            <button onClick={() => void listCourses().catch(() => {})}>Fetch workspace</button>
            <Editor key={auth.user.id} />
          </>
        )}
      </>
    );
  }
  render(
    <MemoryRouter>
      <AuthProvider>
        <SessionEditor />
      </AuthProvider>
    </MemoryRouter>,
  );
  await screen.findByDisplayValue("First");
  type("Private unsaved draft");
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
  click("Fetch workspace");
  await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());

  active = other;
  click("Sign in");
  await screen.findByDisplayValue("First");
  expect(screen.getByText("Saved")).toBeVisible();
  click("Sign out");
  await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());

  active = account;
  click("Sign in");
  await screen.findByDisplayValue("Private unsaved draft");
  expect(screen.getByText("Dirty")).toBeVisible();
  click("Sign out");
  await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
  click("Sign in");
  await screen.findByDisplayValue("First");
  expect(screen.getByText("Saved")).toBeVisible();
});

it.each(["reload", "save"])(
  "blocks a newer record on %s until the draft is chosen",
  async (mode) => {
    updatedAt = "2026-12-01T00:00:00.000Z";
    const view = render(<Editor />);
    await screen.findByDisplayValue("First");
    type("My draft");
    updatedAt = "2026-12-02T00:00:00.000Z";
    load = async (id) => Response.json(quiz(id, "Other tab"));
    if (mode === "reload") {
      view.unmount();
      const user = getWorkspace().userId;
      setWorkspaceUser(null);
      setWorkspaceUser(user);
      render(<Editor />);
      await screen.findByDisplayValue("My draft");
    }
    click("Save");
    await waitFor(() => expect(getWorkspace().docs[first]?.title).toBe("Other tab"));
    expect(getWorkspace().workingCopies[first]?.title).toBe("My draft");
    fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
    expect(writes()).toHaveLength(0);
  },
);

it("retains the original document for a rewrite-only draft after a conflicting reload", async () => {
  updatedAt = "2026-12-01T00:00:00.000Z";
  const view = render(<Editor />);
  await screen.findByDisplayValue("First");
  click("Suggest");
  await screen.findByText("200 units");
  view.unmount();
  const user = getWorkspace().userId;
  setWorkspaceUser(null);
  updatedAt = "2026-12-02T00:00:00.000Z";
  load = async (id) => Response.json(quiz(id, "Other tab"));
  setWorkspaceUser(user);
  render(<Editor />);
  await screen.findByText("200 units");
  expect(getWorkspace().conflicts[first]).toBe(true);
  expect(getWorkspace().workingCopies[first]?.title).toBe("First");
  click("Save");
  expect(writes()).toHaveLength(0);
});

it("retains the PUT revision across a reload with a new draft", async () => {
  put = async (body) => {
    updatedAt = "2026-12-01T00:00:00.000Z";
    return Response.json(JSON.parse(body));
  };
  const view = render(<Editor />);
  await screen.findByDisplayValue("First");
  type("Saved once");
  click("Save");
  await screen.findByText("Saved");
  type("Edited again");
  view.unmount();
  const user = getWorkspace().userId;
  setWorkspaceUser(null);
  load = async (id) => Response.json(quiz(id, "Saved once"));
  setWorkspaceUser(user);
  render(<Editor />);
  await screen.findByDisplayValue("Edited again");
  expect(getWorkspace().conflicts[first]).toBeUndefined();
  expect(getWorkspace().draftBases[first]).toBe(updatedAt);
});

it.each([true, false])(
  "duplicates local edits only when valid (%s), without pending suggestions",
  async (valid) => {
    const view = render(<Editor />);
    await screen.findByDisplayValue("First");
    type(valid ? "My edits" : "");
    click("Suggest");
    await screen.findByText("200 units");
    view.unmount();
    render(
      <MemoryRouter>
        <StudioHub kind="quiz" cover={() => null} />
        <Toaster />
      </MemoryRouter>,
    );
    click("Actions for First");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
    if (!valid) {
      expect(
        await screen.findByText(/Finish .*First.* before copying your latest edits/),
      ).toBeVisible();
      expect(writes()).toHaveLength(0);
      click("Copy saved version");
    }
    await screen.findByText(valid ? "Copy of My edits" : "Copy of First");
    const copy = JSON.parse(String(writes()[0]![1]!.body));
    expect(copy.id).not.toBe(first);
    expect(copy.questions[0].id).not.toBe(question.id);
    expect(copy.questions[0].marksHundredths).toBe(100);
    expect(getWorkspace().workingCopies[first]?.title).toBe(valid ? "My edits" : "");
    expect(getWorkspace().reviews[first]?.[question.id]?.pending).toBeDefined();
  },
);
