import { AppRouter } from "../../app/router";
import { UploadProvider } from "../../components/studio/Upload";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
  useLocation,
  useNavigationType,
} from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import {
  EXPECTED_REVISION_HEADER,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  AssessmentPresentationProfileSchema,
  type PortableContent,
  type QuizAssessment,
  type QuizQuestion,
} from "@paperforge/shared";
import {
  getWorkspace,
  setWorkingCopy,
  setWorkspaceUser,
  starterText,
  toast,
  useLibrary,
} from "../../lib/workspace";
import { Toaster } from "../../components/studio";
import { mockUploads } from "../../tests/background-uploads";
import { QuizComposer, QuizEditor, QuizHub } from "./index";

const id = crypto.randomUUID();
const questionId = crypto.randomUUID();
const sourceId = crypto.randomUUID();
const segmentId = crypto.randomUUID();
const assessmentUrl = "/api/v1/assessments/" + id;
const sourceUrl = "/api/v1/sources/" + sourceId;
const rewriteUrl = "/api/v1/quizzes/assessments/" + id + "/questions/" + questionId + "/rewrite";
const sourceReference = { documentId: sourceId, segmentId };
const content = (text: string): PortableContent => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});
const common = {
  marksHundredths: 125,
  explanation: content("Educator explanation"),
  sourceReferences: [sourceReference],
};
const mcq: QuizQuestion = {
  ...common,
  id: questionId,
  kind: "mcq",
  prompt: content("Which route is shorter?"),
  options: [
    { id: crypto.randomUUID(), content: content("Route A") },
    { id: crypto.randomUUID(), content: content("Route B") },
  ],
  correctOptionId: "",
};
mcq.correctOptionId = mcq.options[0]!.id;
const exact: QuizQuestion = {
  ...common,
  id: crypto.randomUUID(),
  kind: "fillInBlank",
  blankSentence: { before: [{ type: "text", text: "The capital is " }], after: [] },
  acceptedAnswers: ["Oslo"],
  matchingPolicy: { caseSensitive: true, trimWhitespace: false },
};
const model: QuizQuestion = {
  ...common,
  id: crypto.randomUUID(),
  kind: "shortAnswer",
  prompt: content("Explain route planning."),
  answer: {
    mode: "modelAnswer",
    modelAnswer: content("Compare costs."),
    guidance: content("Show working."),
  },
};
const stored = () =>
  QuizAssessmentSchema.parse({
    id,
    kind: "quiz",
    title: "Transport quiz",
    sourceReferences: [sourceReference],
    questions: [mcq, exact, model],
  });
const fetcher = vi.fn<typeof fetch>();
const request = (method: string, path: string) =>
  fetcher.mock.calls.find(
    ([url, init]) => String(url).split("?")[0] === path && init?.method === method,
  );
const requests = (method: string, path: string) =>
  fetcher.mock.calls.filter(
    ([url, init]) => String(url).split("?")[0] === path && init?.method === method,
  );
const body = (call: NonNullable<ReturnType<typeof request>>) => JSON.parse(String(call[1]?.body));
let draft: QuizAssessment;
let failPut: boolean;
let failPatch: boolean;
let generationFailure: "network" | "invalid" | "provider" | undefined;
let paragraphs: string[] = [];
let generatedTitle: string | undefined;
let warnings: { blocking: boolean; message: string; questionId?: string }[];
let courseCode: string | null;
const failure = (message: string) =>
  Response.json({ error: { code: "HTTP_ERROR", message } }, { status: 409 });

beforeEach(() => {
  sessionStorage.clear();
  setWorkspaceUser(crypto.randomUUID());
  draft = stored();
  failPut = false;
  failPatch = false;
  generationFailure = undefined;
  paragraphs = [];
  generatedTitle = undefined;
  warnings = [];
  courseCode = null;
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (url, init) => {
      const path = String(url).split("?")[0];
      if (init?.method === "PUT") {
        if (failPut) return failure("The draft could not be saved.");
        draft = QuizAssessmentSchema.parse(JSON.parse(String(init.body)));
        return documentResponse(draft);
      }
      switch (path) {
        case "/api/v1/courses":
          return Response.json({ courses: [] });
        case "/api/v1/slides":
          return Response.json({ decks: [] });
        case "/api/v1/health":
          return Response.json({
            data: { status: "ok", ai: { provider: "openai-compatible", modelId: "test-model" } },
          });
        case "/api/v1/sources":
          return Response.json({
            sources: [
              {
                id: sourceId,
                title: "Route planning notes",
                fileName: "routes.pdf",
                format: "pdf",
                status: "ready",
                segmentCount: paragraphs.length || 1,
                warningCount: 0,
                retainedVisualCount: 0,
                unresolvedVisualCount: 0,
                courseCode: "CAT 304",
              },
            ],
          });
        case sourceUrl:
          return Response.json({
            source: {
              id: sourceId,
              fileName: "routes.pdf",
              format: "pdf",
              status: "ready",
              warnings: [],
              segments: paragraphs.length
                ? paragraphs.map((id, i) => ({
                    id,
                    text: "Route " + (i + 1),
                    locator: { kind: "pdf-page", pageNumber: Math.floor(i / 10) + 1 },
                  }))
                : [
                    {
                      id: segmentId,
                      text: "Route A is shorter.",
                      locator: { kind: "pdf-page", pageNumber: 9 },
                    },
                  ],
            },
          });
        case "/api/v1/assessments":
          return Response.json([
            {
              id: draft.id,
              kind: "quiz",
              title: draft.title,
              course: null,
              courseCode,
              subject: null,
              createdAt: null,
              updatedAt: null,
              totalMarks: 3.75,
              questionCount: 3,
              status: "draft",
            },
          ]);
        case assessmentUrl:
          if (init?.method !== "PATCH") return documentResponse(draft);
          if (failPatch) return failure("The course could not be assigned.");
          courseCode = JSON.parse(String(init.body)).courseCode;
          return Response.json({
            id,
            courseCode,
            status: "draft",
            createdAt: null,
            updatedAt: null,
          });
        case "/api/v1/quizzes/generate": {
          if (generationFailure === "network") throw new Error("Lost response");
          if (generationFailure === "invalid") return new Response("?");
          if (generationFailure === "provider") return failure("Provider unavailable");
          const config = QuizGenerationConfigSchema.parse(JSON.parse(String(init?.body)));
          draft = QuizAssessmentSchema.parse({
            id,
            kind: "quiz",
            title: generatedTitle ?? config.title,
            sourceReferences: config.sourceReferences,
            questions: [
              {
                ...mcq,
                difficulty: config.targetDifficulty,
                cognitiveLevel: config.cognitiveLevels?.[0],
                marksHundredths: config.defaultMarksHundredths,
              },
            ],
          });
          return Response.json(draft);
        }
        case rewriteUrl:
          return Response.json({
            questionId,
            originalQuestion: draft.questions[0],
            proposedQuestion: {
              ...draft.questions[0],
              prompt: content("Which of these routes takes less time?"),
              explanation: content("A clearer explanation"),
            },
            provider: "mock",
            modelId: "mock",
          });
        case assessmentUrl + "/preview":
          return Response.json({ html: "<h1>" + JSON.parse(String(init?.body)).view + "</h1>" });
        case assessmentUrl + "/export/moodle-xml/preflight":
          return Response.json({ warnings });
        case assessmentUrl + "/export/pdf":
          return new Response("%PDF", {
            headers: {
              "Content-Type": "application/pdf",
              "Content-Disposition": 'attachment; filename="quiz.pdf"',
            },
          });
        case assessmentUrl + "/export/moodle-xml":
          return new Response("<quiz/>", {
            headers: {
              "Content-Type": "application/xml; charset=utf-8",
              "Content-Disposition": 'attachment; filename="quiz.xml"',
            },
          });
        default:
          throw new Error("Unexpected API request " + path);
      }
    }),
  );
});
afterEach(() => {
  cleanup();
  setWorkspaceUser(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(path: string, key?: string, options?: { probe: React.ReactNode; state?: object }) {
  const url = new URL(path, window.location.origin);
  return render(
    <MemoryRouter
      initialEntries={[{ pathname: url.pathname, search: url.search, key, state: options?.state }]}
    >
      {options?.probe}
      <UploadProvider>
        <Routes>
          <Route path="/quizzes" element={<QuizHub />} />
          <Route path="/quizzes/new" element={<QuizComposer />} />
          <Route path="/quizzes/:id" element={<QuizEditor />} />
        </Routes>
      </UploadProvider>
    </MemoryRouter>,
  );
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const question = (index = 1) => within(screen.getByRole("region", { name: "Question " + index }));
const input = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const editor = async () => {
  mount("/quizzes/" + id);
  await screen.findByRole("heading", { name: "Transport quiz" });
};
function editRich(field: HTMLElement, value: string) {
  field.textContent = value;
  fireEvent.input(field);
}
function count(name: string, value: number) {
  const field = screen.getByRole("spinbutton", { name });
  fireEvent.change(field, { target: { value: String(value) } });
  fireEvent.blur(field);
}

it.each([false, true])(
  "keeps quiz progress on the dispatched sources when a background upload finishes (retry: %s)",
  async (retry) => {
    const uploads = mockUploads(fetcher, [
      { fileName: "routes.pdf", id: sourceId, segmentId },
      { fileName: "New reading.pdf" },
    ]);
    mount("/quizzes/new");
    await uploads.start();
    await uploads.finish(0);
    await uploads.waitForJob(1);
    click("Continue in background");
    await screen.findByRole("button", { name: "Remove routes.pdf" });

    const fallback = fetcher.getMockImplementation()!;
    let finishQuiz!: () => void;
    const writing = new Promise<void>((resolve) => {
      finishQuiz = resolve;
    });
    generationFailure = retry ? "network" : undefined;
    fetcher.mockImplementation(async (url, init) => {
      if (url === "/api/v1/quizzes/generate" && !generationFailure) await writing;
      return fallback(url, init);
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Generate 10 questions" })).toBeEnabled(),
    );
    click("Generate 10 questions");
    await waitFor(() => expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1));
    if (retry) await screen.findByRole("dialog", { name: "Check for a saved quiz" });

    await uploads.finish(1);
    await screen.findByText("2 documents added.");
    if (retry) {
      generationFailure = undefined;
      click("Generate again");
    }
    const dialog = within(await screen.findByRole("dialog", { name: "Creating quiz" }));
    const attempts = retry ? 2 : 1;
    await waitFor(() =>
      expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(attempts),
    );
    expect(dialog.getByText("Using routes.pdf")).toBeVisible();
    const sent = requests("POST", "/api/v1/quizzes/generate").at(-1)!;
    expect(sent[1]?.signal?.aborted).toBe(false);
    expect(body(sent).sourceReferences).toEqual([{ documentId: sourceId }]);

    await act(async () => finishQuiz());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Creating quiz" })).toBeNull());
    expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(attempts);
  },
);

it("generates from the linked source and retries a failed course assignment without generating twice", async () => {
  failPatch = true;
  mount("/quizzes/new?source=" + sourceId);
  await screen.findByText("Route planning notes");
  input("Title", "Route knowledge check");
  input("Topic focus", "Shortest routes");
  input("Default marks per question", "1.25");
  fireEvent.click(screen.getByRole("radio", { name: "Hard" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Apply" }));
  count("Multiple choice", 1);
  count("True / False", 0);
  count("Fill in the blank", 0);
  count("Short answer", 0);
  click("Generate 1 question");
  expect(await screen.findByRole("alert")).toHaveTextContent("The course could not be assigned.");
  expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1);
  const call = request("POST", "/api/v1/quizzes/generate")!;
  expect(new Headers(call[1]?.headers).get("X-PaperForge-Generator")).toBe("openai-compatible");
  expect(body(call)).toEqual({
    title: "Route knowledge check",
    topicFocus: "Shortest routes",
    defaultMarksHundredths: 125,
    targetDifficulty: "hard",
    cognitiveLevels: ["apply"],
    questionCounts: { mcq: 1 },
    sourceReferences: [{ documentId: sourceId }],
  });
  failPatch = false;
  click("Try again");
  expect(await screen.findByRole("heading", { name: "Route knowledge check" })).toBeVisible();
  expect(screen.getByLabelText("Course")).toHaveValue("CAT 304");
  expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1);
});

it("suggests higher marks for short answers, following the default until changed", async () => {
  const path = "/quizzes/new?source=" + sourceId;
  const first = mount(path, "short-marks");
  await screen.findByText("Route planning notes");
  expect(screen.getByLabelText("Marks per short answer")).toHaveValue("2");
  input("Default marks per question", "1.25");
  expect(screen.getByLabelText("Marks per short answer")).toHaveValue("2.5");
  first.unmount();
  const second = mount(path, "short-marks");
  await screen.findByText("Route planning notes");
  expect(screen.getByLabelText("Marks per short answer")).toHaveValue("2.5");
  input("Marks per short answer", "");
  expect(screen.getByText(/Enter positive short answer marks/)).toBeVisible();
  input("Marks per short answer", "4");
  input("Default marks per question", "1");
  input("Title", "Route planning");
  second.unmount();
  mount(path, "short-marks");
  await screen.findByText("Route planning notes");
  expect(screen.getByLabelText("Marks per short answer")).toHaveValue("4");
  click("Generate 10 questions");
  await waitFor(() => expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1));
  expect(body(request("POST", "/api/v1/quizzes/generate")!)).toMatchObject({
    defaultMarksHundredths: 100,
    shortAnswerMarksHundredths: 400,
  });
});

it("uses the saved default marks for short answers in a legacy quiz draft", async () => {
  const path = "/quizzes/new?source=" + sourceId;
  const key = "legacy-quiz-plan";
  const first = mount(path, key);
  await screen.findByText("Route planning notes");
  input("Default marks per question", "1.25");
  first.unmount();
  const shortMarksKey = Object.keys(sessionStorage).find(
    (name) => name.includes(key) && name.endsWith(":shortAnswerMarks"),
  )!;
  sessionStorage.removeItem(shortMarksKey);

  mount(path, key);
  await screen.findByText("Route planning notes");
  expect(screen.getByLabelText("Marks per short answer")).toHaveValue("1.25");
  click("Generate 10 questions");
  await waitFor(() => expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1));
  expect(body(request("POST", "/api/v1/quizzes/generate")!)).toMatchObject({
    defaultMarksHundredths: 125,
    shortAnswerMarksHundredths: 125,
  });
});

it("restores composer settings only in the original history entry", async () => {
  const path = "/quizzes/new?source=" + sourceId;
  const first = mount(path, "quiz-plan");
  await screen.findByText("Route planning notes");
  input("Title", "Independent work");
  input("Topic focus", "Shortest routes");
  input("Default marks per question", "1.25");
  fireEvent.click(screen.getByRole("radio", { name: "Hard" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Apply" }));
  count("Multiple choice", 1);
  first.unmount();
  const restored = mount(path, "quiz-plan");
  expect(screen.getByLabelText("Title")).toHaveValue("Independent work");
  expect(screen.getByLabelText("Topic focus")).toHaveValue("Shortest routes");
  expect(screen.getByLabelText("Default marks per question")).toHaveValue("1.25");
  expect(screen.getByRole("radio", { name: "Hard" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Apply" })).toBeChecked();
  expect(screen.getByRole("spinbutton", { name: "Multiple choice" })).toHaveValue(1);
  restored.unmount();
  mount(path, "new-plan");
  expect(screen.getByLabelText("Title")).not.toHaveValue("Independent work");
});

it("keeps the lecturer's title when a generator returns its own", async () => {
  generatedTitle = "Generated title";
  mount("/quizzes/new?source=" + sourceId);
  await screen.findByText("Route planning notes");
  input("Title", "Lecturer's title");
  count("Multiple choice", 1);
  count("True / False", 0);
  count("Fill in the blank", 0);
  count("Short answer", 0);
  click("Generate 1 question");
  expect(await screen.findByRole("heading", { name: "Lecturer's title" })).toBeVisible();
  expect(draft).toMatchObject({ id, title: "Lecturer's title" });
  expect(request("PUT", assessmentUrl)?.[0]).toBe(
    assessmentUrl + "?courseCode=CAT+304&status=draft",
  );
});

it.each([
  { scenario: "a lost save response", otherTab: false },
  { scenario: "another tab changes the course", otherTab: true },
])("retries a title correction after $scenario", async ({ otherTab }) => {
  generatedTitle = "Generated title";
  const fallback = fetcher.getMockImplementation()!;
  const initialRevision = "2026-01-01T00:00:00.000Z";
  let revision = initialRevision;
  fetcher.mockImplementation(async (url, init) => {
    const path = new URL(String(url), window.location.origin);
    if (path.pathname === assessmentUrl && init?.method === "PUT") {
      expect(new Headers(init.headers).get(EXPECTED_REVISION_HEADER)).toBe(revision);
      if (otherTab && revision === initialRevision) {
        courseCode = "OTHER 101";
        revision = "2026-01-01T00:00:00.001Z";
        return Response.json(
          { error: { code: "REVISION_CONFLICT", message: "This revision is no longer current." } },
          { status: 409 },
        );
      }
      draft = QuizAssessmentSchema.parse(JSON.parse(String(init.body)));
      courseCode = path.searchParams.get("courseCode");
      revision = "2026-01-01T00:00:00.002Z";
      if (!otherTab) throw new Error("Lost save response");
      return documentResponse(draft, revision);
    }
    if (path.pathname === assessmentUrl && init?.method === "GET")
      return documentResponse(draft, revision);
    const response = await fallback(url, init);
    if (path.pathname === "/api/v1/assessments") {
      const [entry] = await response.json();
      return Response.json([{ ...entry, updatedAt: revision }]);
    }
    return response;
  });

  mount("/quizzes/new?source=" + sourceId);
  await screen.findByText("Route planning notes");
  input("Title", "Lecturer's title");
  count("Multiple choice", 1);
  count("True / False", 0);
  count("Fill in the blank", 0);
  count("Short answer", 0);
  click("Generate 1 question");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

  if (otherTab) {
    await screen.findByText(
      "This quiz changed elsewhere. Open it from Quizzes to review the changes.",
    );
    expect(courseCode).toBe("OTHER 101");
    expect(draft.title).toBe("Generated title");
  } else {
    expect(await screen.findByRole("heading", { name: "Lecturer's title" })).toBeVisible();
    expect(courseCode).toBe("CAT 304");
  }
  expect(requests("PUT", assessmentUrl)).toHaveLength(1);
  expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1);
});

it("retries a blank quiz with the same ID if the first save response is lost", async () => {
  const fallback = fetcher.getMockImplementation()!;
  const saved = new Map<string, QuizAssessment>();
  let loseResponse = true;
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") {
      const result = QuizAssessmentSchema.parse(JSON.parse(String(init.body)));
      saved.set(result.id, result);
      if (loseResponse) {
        loseResponse = false;
        draft = result;
        throw new Error("Lost save response");
      }
    }
    return fallback(url, init);
  });
  mount("/quizzes");
  await screen.findByRole("link", { name: "Transport quiz" });
  click("New quiz");
  click("Start with a blank quiz");
  expect(screen.getByLabelText("Course code")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Add course" })).toBeDisabled();
  expect(screen.getByLabelText("Title")).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { name: "Untitled quiz" })).toBeVisible();
  const prompt = question().getByLabelText("Question prompt");
  expect(prompt).toBeEmptyDOMElement();
  expect(prompt).toHaveAttribute("data-placeholder", "Write your first question here.");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
  const savesBeforeExport = fetcher.mock.calls.filter(([, init]) => init?.method === "PUT").length;
  click("Export");
  expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  fireEvent.click(screen.getByRole("link", { name: /starter text in the prompt/ }));
  await waitFor(() => expect(prompt).toHaveFocus());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(
    savesBeforeExport,
  );
  prompt.blur();
  click("Try quiz");
  await waitFor(() => expect(prompt).toHaveFocus());
  editRich(prompt, "Is the sky blue?");
  expect(screen.queryByRole("alert")).toBeNull();
  click("Export");
  fireEvent.click(screen.getByRole("link", { name: /starter text in the explanation/ }));
  await waitFor(() => expect(question().getByLabelText("Explanation")).toHaveFocus());
  editRich(question().getByLabelText("Explanation"), "Light scatters.");
  expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
  expect(draft.questions).toHaveLength(1);
  expect(saved.size).toBe(1);
  expect(request("POST", "/api/v1/quizzes/generate")).toBeUndefined();
});

it("saves a pasted fill-in-the-blank sentence without the starter prompt after undo", async () => {
  mount("/quizzes/new");
  click("Start with a blank quiz");
  await screen.findByRole("heading", { name: "Untitled quiz" });
  fireEvent.click(question().getByRole("button", { name: "True / False" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Fill in the blank" }));

  const prompt = question().getByRole("textbox", { name: "Question prompt" });
  editRich(prompt, "Test ____");
  fireEvent.keyDown(prompt, { ctrlKey: true, key: "z" });
  expect(prompt).not.toHaveTextContent("Test");

  // Replace the default blank marker if present, or paste at the end of the restored prompt.
  const restored = prompt.firstChild!;
  const text = restored.textContent!;
  window
    .getSelection()!
    .setBaseAndExtent(restored, text.replace(/____$/, "").length, restored, text.length);
  fireEvent.paste(prompt, { clipboardData: { getData: () => "The capital of Japan is ____." } });
  input("Accepted answer 1", "Tokyo");
  editRich(question().getByRole("textbox", { name: "Explanation" }), "Tokyo is Japan's capital.");
  click("Save");

  await waitFor(() => expect(draft.questions[0]?.kind).toBe("fillInBlank"));
  expect(draft.questions[0]).toMatchObject({
    blankSentence: {
      before: [{ type: "text", text: "The capital of Japan is " }],
      after: [{ type: "text", text: "." }],
    },
  });
});

it("preserves prompt and explanation through a type change, reorders a choice, and saves exact marks", async () => {
  await editor();
  const first = question();
  fireEvent.click(first.getByRole("button", { name: "Choice A actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move down" }));
  expect(first.getByLabelText("Choice B")).toHaveTextContent("Route A");
  expect(first.getByRole("button", { name: "Mark B as correct" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(first.getByRole("button", { name: "Multiple choice" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "True / False" }));
  const dialog = screen.getByRole("dialog", { name: "Change to True or false?" });
  expect(dialog).toHaveTextContent("This removes the 2 choices and their correct answer.");
  click("Cancel");
  expect(first.getByLabelText("Choice B")).toHaveTextContent("Route A");
  fireEvent.click(first.getByRole("button", { name: "Multiple choice" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "True / False" }));
  click("Change type");
  expect(first.getByLabelText("Question prompt")).toHaveTextContent("Which route is shorter?");
  expect(first.getByLabelText("Explanation")).toHaveTextContent("Educator explanation");
  fireEvent.click(first.getByRole("button", { name: "False" }));
  fireEvent.change(first.getByLabelText("Marks"), { target: { value: "2.35" } });
  fireEvent.click(first.getByRole("button", { name: "Rewrite" }));
  input("Cognitive level", "analyze");
  input("Difficulty", "hard");
  click("Save labels only");
  expect(request("POST", rewriteUrl)).toBeUndefined();
  click("Undo");
  expect(first.queryByText("Hard")).toBeNull();
  expect(first.queryByText("Analyze")).toBeNull();
  click("Redo");
  expect(first.getByText("Hard")).toBeVisible();
  expect(first.queryByText("Analyze")).toBeNull();
  click("Save");
  await waitFor(() =>
    expect(draft.questions[0]).toMatchObject({
      id: questionId,
      kind: "trueFalse",
      correctAnswer: false,
      marksHundredths: 235,
      difficulty: "hard",
      cognitiveLevel: "analyze",
      sourceReferences: [sourceReference],
      prompt: mcq.prompt,
      explanation: mcq.explanation,
    }),
  );
  expect(draft.questions[1]).toEqual(exact);
});

it("confirms a marking change only while it would discard entered answers", async () => {
  await editor();
  const marking = question(3).getByLabelText("Answer type");
  fireEvent.change(marking, { target: { value: "exact" } });
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "This removes the model answer and the marking guidance.",
  );
  click("Cancel");
  expect(marking).toHaveValue("modelAnswer");
  expect(question(3).getByLabelText("Model answer")).toHaveTextContent("Compare costs.");
  fireEvent.change(marking, { target: { value: "exact" } });
  click("Change marking");
  expect(question(3).getByLabelText("Accepted answer 1")).toHaveValue("");
  fireEvent.change(marking, { target: { value: "modelAnswer" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(question(3).getByLabelText("Model answer")).toBeEmptyDOMElement();
});

it("keeps the drop target and both writing fields when all preceding prose is deleted", async () => {
  await editor();
  const fields = question();
  const before = fields.getByLabelText("Question prompt");
  fireEvent.click(fields.getByRole("button", { name: "Add code block to Question prompt" }));
  const code = fields.getByLabelText("Question prompt code block 1");
  fireEvent.change(code, { target: { value: "return 1" } });
  before.focus();
  before.textContent = "";
  fireEvent.input(before, { inputType: "deleteByDrag" });
  expect(before).toHaveFocus();
  expect(fields.getByLabelText("Question prompt after code 1")).toBeVisible();
  fireEvent.change(code, { target: { value: "Moved\nreturn 1" } });
  editRich(before, "New prompt");
  click("Save");
  await waitFor(() => expect(request("PUT", assessmentUrl)).toBeDefined());
  expect(body(request("PUT", assessmentUrl)!).questions[0].prompt.blocks).toEqual([
    ...content("New prompt").blocks,
    { type: "codeBlock", text: "Moved\nreturn 1" },
  ]);
});

it("links an oversized choice to its code block and keeps all pasted text", async () => {
  await editor();
  click("Add code block to Choice B");
  const code = question().getByLabelText("Choice B code block 1");
  fireEvent.change(code, { target: { value: "x".repeat(8193) } });
  click("Save");
  fireEvent.click(
    await screen.findByRole("link", {
      name: "Question 1 choice B has a code block longer than 8,192 characters. Shorten it or split it into smaller blocks.",
    }),
  );
  expect(code).toHaveFocus();
  expect(code).toHaveValue("x".repeat(8193));
});

it("focuses the empty choice when revealing a choices issue", async () => {
  await editor();
  editRich(question().getByLabelText("Choice B"), "");
  click("Save");
  fireEvent.click(await screen.findByRole("link", { name: /every choice filled in/ }));
  expect(question().getByLabelText("Choice B")).toHaveFocus();
});

it("focuses an empty or duplicate accepted answer under the current matching rules", async () => {
  await editor();
  const blank = question(2);
  fireEvent.click(blank.getByRole("button", { name: "Add accepted answer" }));
  const second = blank.getByLabelText("Accepted answer 2");
  click("Save");
  fireEvent.click(await screen.findByRole("link", { name: /each accepted answer field/ }));
  expect(second).toHaveFocus();
  fireEvent.click(blank.getByRole("checkbox", { name: "Case-sensitive" }));
  fireEvent.click(blank.getByRole("checkbox", { name: "Trim whitespace" }));
  fireEvent.change(second, { target: { value: " oslo " } });
  click("Save");
  fireEvent.click(await screen.findByRole("link", { name: /repeats an accepted answer/ }));
  await waitFor(() => expect(second).toHaveFocus());
});

it("builds the question paper from the current draft only while printing", async () => {
  draft.questions[0] = { ...mcq, difficulty: "medium", cognitiveLevel: "apply" };
  await editor();
  expect(screen.queryByLabelText("Quiz question paper")).toBeNull();
  editRich(question().getByLabelText("Question prompt"), "Latest draft prompt");
  act(() => window.dispatchEvent(new Event("beforeprint")));
  const paper = within(screen.getByLabelText("Quiz question paper"));
  expect(paper.getByRole("heading", { name: "Transport quiz" })).toBeInTheDocument();
  expect(paper.getByText("Latest draft prompt")).toBeInTheDocument();
  expect(paper.getByText("Route A")).toBeInTheDocument();
  expect(paper.queryByText("Educator explanation")).toBeNull();
  expect(paper.queryByText("Compare costs.")).toBeNull();
  expect(paper.queryByText("Oslo")).toBeNull();
  expect(paper.queryByText("Medium")).toBeNull();
  expect(paper.queryByText("Apply")).toBeNull();
  act(() => window.dispatchEvent(new Event("afterprint")));
  expect(screen.queryByLabelText("Quiz question paper")).toBeNull();
});

it("leaves the starter prompt blank when printing the quiz", async () => {
  draft.questions[0] = { ...mcq, prompt: content(starterText.prompt) };
  await editor();
  expect(question().getByLabelText("Question prompt")).toBeEmptyDOMElement();
  act(() => window.dispatchEvent(new Event("beforeprint")));
  const paper = within(screen.getByLabelText("Quiz question paper"));
  expect(paper.queryByText(starterText.prompt)).toBeNull();
  expect(paper.getByText("The capital is ____")).toBeInTheDocument();
});

it("jumps to incomplete fields and supports duplicate, delete and undo", async () => {
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(question(2).getByLabelText("Question prompt")).toHaveTextContent(
    "Which route is shorter?",
  );
  fireEvent.click(question(2).getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(question(2).getByLabelText("Question prompt")).toHaveTextContent("The capital is");
  click("Undo");
  expect(question(2).getByLabelText("Question prompt")).toHaveTextContent(
    "Which route is shorter?",
  );
  editRich(question(2).getByLabelText("Explanation"), "");
  click("Save");
  fireEvent.click(await screen.findByRole("link", { name: /Question 2 needs an explanation/ }));
  expect(question(2).getByLabelText("Explanation")).toHaveFocus();
});

it("reviews a rewrite after Save labels only even when saving reorders fields", async () => {
  await editor();
  const rewrite = () => fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  rewrite();
  input("Difficulty", "hard");
  click("Save labels only");
  rewrite();
  click("Reword more clearly");
  await screen.findByRole("button", { name: "Keep" });
  expect(draft.questions[0]?.difficulty).toBe("hard");
  expect(question().getByRole("textbox", { name: "Question prompt" })).toHaveTextContent(
    "Which of these routes takes less time?",
  );
});

it("shows a stale rewrite error without retry if the question changed during the request", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  fetcher.mockImplementation((url, init) => (url === rewriteUrl ? pending : fallback(url, init)));
  await editor();
  const previous = getWorkspace().docs[id]!;
  editRich(question().getByLabelText("Question prompt"), "An updated prompt");
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await waitFor(() => expect(request("POST", rewriteUrl)).toBeDefined());
  act(() => setWorkingCopy(previous));
  respond(await fallback(rewriteUrl));
  fireEvent.click(await screen.findByRole("button", { name: "Couldn't rewrite" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(/question changed/);
  expect(question().queryByRole("button", { name: "Try again" })).toBeNull();
  expect(question().getByLabelText("Question prompt")).toHaveTextContent("Which route is shorter?");
});

it("keeps a failed rewrite visible but drops retry after editing the question", async () => {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) =>
    url === rewriteUrl ? failure("No rewrite available.") : fallback(url, init),
  );
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await screen.findByRole("button", { name: "Try again" });
  editRich(question().getByLabelText("Question prompt"), "A different prompt");
  expect(question().queryByRole("button", { name: "Try again" })).toBeNull();
  expect(question().getByRole("button", { name: "Couldn't rewrite" })).toBeVisible();
  click("Dismiss");
  expect(question().getByRole("button", { name: "Rewrite" })).toBeEnabled();
});

it("places Sources and Rewrite together and shows only difficulty under the quiz marks", async () => {
  draft.questions[0] = { ...mcq, difficulty: "medium", cognitiveLevel: "apply" };
  draft.questions[1] = { ...exact, cognitiveLevel: "understand", sourceReferences: [] };
  await editor();
  const first = question();
  const marks = first.getByRole("textbox", { name: "Marks" });
  const score = within(marks.closest("label")!.parentElement!);
  expect(score.getByText("Medium")).toBeVisible();
  expect(score.queryByText("Apply")).toBeNull();
  expect(score.queryByText(/Cognitive level/)).toBeNull();
  expect(first.queryByRole("button", { name: /medium|apply/i })).toBeNull();
  const rewrite = first.getByRole("button", { name: "Rewrite" });
  expect(
    within(rewrite.closest(".ed-item-strip")!).getByRole("button", { name: "Sources (1)" }),
  ).toBeVisible();

  const second = question(2);
  expect(second.getByRole("button", { name: "Rewrite" })).toBeEnabled();
  expect(second.queryByRole("button", { name: /Sources/ })).toBeNull();
  expect(second.queryByText(/Difficulty:|Cognitive level:|Understand/)).toBeNull();
});

it("shows quiz difficulty and sources for the selected rewrite version without dropping cognitive level", async () => {
  const original = { ...mcq, difficulty: "medium", cognitiveLevel: "apply" };
  draft.questions[0] = QuizAssessmentSchema.shape.questions.element.parse(original);
  const suggestedSource = crypto.randomUUID();
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/sources/" + suggestedSource) {
      return Response.json({
        source: {
          id: suggestedSource,
          fileName: "route-comparison.pdf",
          format: "pdf",
          status: "ready",
          warnings: [],
          segments: [{ id: crypto.randomUUID(), text: "Compare two routes." }],
        },
      });
    }
    if (url === rewriteUrl) {
      return Response.json({
        questionId,
        originalQuestion: original,
        proposedQuestion: {
          ...original,
          difficulty: "hard",
          sourceReferences: [{ documentId: suggestedSource }],
        },
        provider: "mock",
        modelId: "mock",
      });
    }
    return fallback(url, init);
  });
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Make it harder + Hard");
  const keep = await screen.findByRole("button", { name: "Keep" });
  const visibleLayer = () =>
    within(question().getByRole("textbox", { name: "Marks" }).closest(".ed-review-layer")!);
  expect(visibleLayer().getByText("Medium → Hard")).toBeVisible();
  expect(visibleLayer().queryByText("Apply")).toBeNull();
  expect(within(keep.closest(".ed-item-pill")!).queryByText(/Cognitive level/)).toBeNull();
  fireEvent.click(question().getByRole("button", { name: "Sources (1)" }));
  expect(await screen.findByText("route-comparison.pdf")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Sources" }), { key: "Escape" });
  fireEvent.click(screen.getByRole("radio", { name: "Original" }));
  expect(visibleLayer().getByText("Medium")).toBeVisible();
  expect(visibleLayer().queryByText("Apply")).toBeNull();
  expect(visibleLayer().queryByText(/→/)).toBeNull();
  fireEvent.click(question().getByRole("button", { name: "Sources (1)" }));
  const sources = within(screen.getByRole("dialog", { name: "Sources" }));
  expect(await sources.findByText("Page 9")).toBeVisible();
  expect(sources.getByText("Route planning notes")).toBeVisible();
  expect(sources.queryByText("route-comparison.pdf")).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Sources" }), { key: "Escape" });
  click("Keep");
  await waitFor(() =>
    expect(draft.questions[0]).toMatchObject({ difficulty: "hard", cognitiveLevel: "apply" }),
  );
});

it("mentions cognitive-level changes in quiz review controls when no difficulty is set", async () => {
  const original = QuizAssessmentSchema.shape.questions.element.parse({
    ...mcq,
    difficulty: undefined,
    cognitiveLevel: undefined,
  });
  draft.questions[0] = original;
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url === rewriteUrl) {
      return Response.json({
        questionId,
        originalQuestion: original,
        proposedQuestion: { ...original, cognitiveLevel: "apply" },
        provider: "mock",
        modelId: "mock",
      });
    }
    return fallback(url, init);
  });
  await editor();
  const marksScore = () =>
    within(question().getByRole("textbox", { name: "Marks" }).closest("label")!.parentElement!);
  expect(marksScore().queryByText(/Difficulty:|Cognitive level:|Apply/)).toBeNull();
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  input("Cognitive level", "apply");
  click("Rewrite to match Apply");
  const keep = await screen.findByRole("button", { name: "Keep" });
  const reviewBar = within(keep.closest(".ed-item-pill")!);
  expect(reviewBar.getByText("Cognitive level: Any → Apply")).toBeVisible();
  expect(reviewBar.getByText("Cognitive level: Any to Apply")).toBeInTheDocument();
  expect(marksScore().queryByText(/Difficulty:|Cognitive level:|Apply|→/)).toBeNull();
  click("Keep");
  await waitFor(() => expect(draft.questions[0]?.cognitiveLevel).toBe("apply"));
  expect(draft.questions[0]?.difficulty).toBeUndefined();
});

it("fetches source locations on demand and saves before offering a rewrite to keep or revert", async () => {
  await editor();
  expect(request("GET", sourceUrl)).toBeUndefined();
  fireEvent.click(question().getByRole("button", { name: "Sources (1)" }));
  expect(await screen.findByText("Page 9")).toBeVisible();
  expect(screen.getByText("Route planning notes")).toBeVisible();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  editRich(question().getByLabelText("Question prompt"), "Which path is shorter?");
  failPut = true;
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await waitFor(() =>
    expect(screen.getAllByText("The draft could not be saved.").length).toBeGreaterThan(0),
  );
  expect(request("POST", rewriteUrl)).toBeUndefined();
  expect(question().getByLabelText("Question prompt")).toHaveTextContent("Which path is shorter?");
  failPut = false;
  click("Try again");
  fireEvent.click(await screen.findByRole("radio", { name: "Original" }));
  const original = question().getByRole("textbox", { name: "Question prompt" });
  expect(original.closest("[inert]")).toBeNull();
  expect(original).toHaveAttribute("aria-readonly", "true");
  expect(question().getByRole("textbox", { name: "Marks" })).toBeDisabled();
  expect(question().getByRole("button", { name: "Mark B as correct" })).toBeDisabled();
  fireEvent.keyDown(original, { key: "Enter" });
  fireEvent.paste(original, { clipboardData: { getData: () => "Overwrite" } });
  expect(question().getByRole("textbox", { name: "Question prompt" })).toHaveTextContent(
    "Which path is shorter?",
  );
  expect(question().getByRole("textbox", { name: "Explanation" })).toHaveTextContent(
    "Educator explanation",
  );
  expect(question().getByRole("button", { name: "Multiple choice" })).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "Suggested" }));
  expect(question().getByRole("textbox", { name: "Question prompt" })).toHaveTextContent(
    "Which of these routes takes less time?",
  );
  fireEvent.click(question().getByRole("button", { name: "Question actions" }));
  expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeDisabled();
  expect(screen.getByRole("note")).toHaveTextContent("Decide on the suggestion first");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.click(question().getByRole("button", { name: "Multiple choice" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "True / False" }));
  click("Change type");
  expect(question().getByRole("button", { name: "True / False" })).toBeVisible();
  click("Revert");
  expect(question().getByRole("button", { name: "Multiple choice" })).toBeVisible();
  expect(question().getByLabelText("Question prompt")).toHaveTextContent("Which path is shorter?");
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  fireEvent.click(await screen.findByRole("button", { name: "Keep" }));
  await waitFor(() =>
    expect(draft.questions[0]).toMatchObject({
      prompt: content("Which of these routes takes less time?"),
    }),
  );
});

it("replaces an unavailable student view and keeps editing and undo available", async () => {
  draft.questions[0] = { ...mcq, prompt: content(starterText.prompt) };
  function LocationProbe() {
    const { search, state } = useLocation();
    const action = useNavigationType();
    return <output aria-label="Location">{JSON.stringify({ search, state, action })}</output>;
  }
  mount("/quizzes/" + id + "?view=student&q=" + questionId, undefined, {
    probe: <LocationProbe />,
    state: { fromStudio: true },
  });
  await screen.findByRole("region", { name: "Question 1" });
  const currentPrompt = () => question().getByRole("textbox", { name: "Question prompt" });
  const prompt = currentPrompt();
  editRich(prompt, "Which route takes less time?");
  expect(currentPrompt()).toHaveTextContent("Which route takes less time?");
  expect(screen.getByLabelText("Location")).toHaveTextContent(
    JSON.stringify({
      search: "?q=" + questionId,
      state: { fromStudio: true },
      action: "REPLACE",
    }),
  );
  expect(fireEvent.keyDown(currentPrompt(), { ctrlKey: true, key: "z" })).toBe(false);
  await waitFor(() => expect(currentPrompt()).toBeEmptyDOMElement());
});

it("keeps starter sentences entered into choices and explanations visible and stored", async () => {
  draft.questions[0]!.explanation = content(starterText.explanation);
  await editor();
  const fields = question();
  const explanation = fields.getByRole("textbox", { name: "Explanation" });
  expect(explanation).toBeEmptyDOMElement();
  const choice = fields.getByRole("textbox", { name: "Choice A" });
  editRich(choice, starterText.explanation);
  expect(choice).toHaveTextContent(starterText.explanation);

  editRich(explanation, "The longer route has a detour.");
  fireEvent.keyDown(explanation, { ctrlKey: true, key: "z" });
  expect(explanation).toBeEmptyDOMElement();
  fireEvent.paste(explanation, { clipboardData: { getData: () => starterText.explanation } });
  expect(explanation).toHaveTextContent(starterText.explanation);
  editRich(explanation, starterText.prompt);
  expect(explanation).toHaveTextContent(starterText.prompt);
  editRich(explanation, starterText.explanation);
  expect(explanation).toHaveTextContent(starterText.explanation);
  click("Save");
  await waitFor(() => expect(request("PUT", assessmentUrl)).toBeDefined());
  expect(body(request("PUT", assessmentUrl)!).questions[0]).toMatchObject({
    explanation: content(starterText.explanation),
    options: [{ content: content(starterText.explanation) }, expect.anything()],
  });
});

it("keeps typed code literal in the quiz and reveals marking code only after checking", async () => {
  draft.questions = [model];
  await editor();
  const text = "\n\t<img src='x'> \n\n`literal` $x$ & ]]> \n";
  for (const label of ["Question prompt", "Model answer", "Marking guidance"]) {
    click("Add code block to " + label);
    fireEvent.change(screen.getByLabelText(label + " code block 1"), { target: { value: text } });
  }
  click("Try quiz");
  expect(await screen.findByText("Lecturer preview")).toBeVisible();
  const blocks = () => Array.from(document.querySelectorAll("code"), (el) => el.textContent);
  expect(blocks()).toEqual([text]);
  input("Your answer", "Student response");
  click("Check answer");
  expect(blocks()).toEqual([text, text, text]);
  expect(document.querySelector("code img")).toBeNull();
});

it("tries the unsaved draft with case and whitespace matching and excludes model answers from scoring", async () => {
  draft.questions[0] = { ...mcq, difficulty: "medium", cognitiveLevel: "apply" };
  await editor();
  expect(question().getByText("Medium")).toBeVisible();
  expect(question().queryByText("Apply")).toBeNull();
  fireEvent.click(question(2).getByRole("checkbox", { name: "Trim whitespace" }));
  click("Try quiz");
  expect(await screen.findByText("Lecturer preview")).toBeVisible();
  expect(screen.queryByText("Medium")).toBeNull();
  expect(screen.queryByText("Apply")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /Route A/ }));
  click("Check answer");
  click("Next question");
  input("Your answer", " oslo ");
  click("Check answer");
  expect(screen.getByText("Incorrect")).toBeVisible();
  click("Next question");
  input("Your answer", "Student response");
  click("Check answer");
  expect(screen.getByText("Compare costs.")).toBeVisible();
  expect(screen.getByText("Show working.")).toBeVisible();
  click("View results");
  expect(screen.getByText(/Score: 1.25 of 2.5 marks/)).toBeVisible();
  expect(
    screen.getByText("The other 1.25 marks are for self-check and are not scored."),
  ).toBeVisible();
  expect(screen.getByText(/Student response/)).toBeVisible();
  click("Retry quiz");
  expect(screen.getByRole("button", { name: "Check answer" })).toBeDisabled();
  click("Question 2");
  input("Your answer", " Oslo ");
  click("Check answer");
  expect(screen.getByText("Correct")).toBeVisible();
  expect(
    fetcher.mock.calls.some(([, init]) => ["POST", "PUT", "PATCH"].includes(init?.method ?? "")),
  ).toBe(false);
});

it("previews local PDF edits and checks Moodle only after saving on Download", async () => {
  const general = "Source links, cognitive levels and difficulty stay in PaperForge.";
  warnings = [
    { blocking: false, message: general },
    { blocking: false, message: "Q3 · Model answers are marked manually.", questionId: model.id },
  ];
  const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await editor();
  input("Document title", "Ready to export");
  click("Export");
  const frame = await screen.findByTitle("PDF preview");
  expect(frame).toHaveAttribute("sandbox", "");
  expect(frame).toHaveAttribute("srcdoc", "<h1>questionPaper</h1>");
  expect(body(request("POST", assessmentUrl + "/preview")!)).toMatchObject({
    assessment: { title: "Ready to export" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "Marking scheme PDF" }));
  await waitFor(() =>
    expect(screen.getByTitle("PDF preview")).toHaveAttribute("srcdoc", "<h1>markingScheme</h1>"),
  );
  fireEvent.click(screen.getByRole("radio", { name: "Moodle XML" }));
  expect(screen.getByText("paperforge-Ready-to-export-moodle.xml")).toBeVisible();
  expect(screen.getByText(/Moodle checks run/)).toBeVisible();
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
  const check = assessmentUrl + "/export/moodle-xml/preflight";
  expect(request("GET", check)).toBeUndefined();
  click("Download");
  await screen.findByText(general);
  expect(fetcher.mock.calls.indexOf(request("PUT", assessmentUrl)!)).toBeLessThan(
    fetcher.mock.calls.indexOf(request("GET", check)!),
  );
  expect(download).not.toHaveBeenCalled();
  expect(await screen.findByText("Model answers are marked manually.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to question 3" })).toHaveAttribute(
    "href",
    "?q=" + model.id,
  );
  expect(screen.getByText(general, { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "I accept these export warnings" }));
  click("Download");
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(createUrl).toHaveBeenCalledOnce();
  expect(body(request("POST", assessmentUrl + "/export/moodle-xml")!)).toEqual({
    acceptWarnings: true,
  });
});

it("retries a failed preview without saving or downloading", async () => {
  await editor();
  input("Document title", "Updated");
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementationOnce(async () => failure("Preview unavailable."));
  click("Export");
  expect(await screen.findByRole("alert")).toHaveTextContent("Preview unavailable.");
  fetcher.mockImplementation(fallback);
  click("Try again");
  await screen.findByTitle("PDF preview");
  expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
  click("Cancel");
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
  expect(request("POST", assessmentUrl + "/export/pdf")).toBeUndefined();
});

it.each(["retry", "close"])("can %s after a failed PDF export save", async (action) => {
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
  await editor();
  click("Paper format");
  expect(screen.getByRole("option", { name: "Q1" })).toHaveValue("standard");
  expect(screen.getByRole("option", { name: "1." })).toHaveValue("academic-nested");
  input("Preset", "formal-examination");
  click("Paper format");
  click("Export");
  await screen.findByTitle("PDF preview");
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
  const latestPreview = requests("POST", assessmentUrl + "/preview").at(-1)!;
  expect(body(latestPreview).assessment.presentationProfile).toMatchObject({
    paperStyle: "formal-examination",
    includeCoverPage: true,
  });
  failPut = true;
  click("Download");
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByRole("alert")).toHaveTextContent("The draft could not be saved.");
  expect(request("POST", assessmentUrl + "/export/pdf")).toBeUndefined();
  if (action === "close") {
    fireEvent.click(dialog.getByText("Cancel", { exact: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(requests("PUT", assessmentUrl)).toHaveLength(1);
    expect(getWorkspace().workingCopies[id]).toMatchObject({
      presentationProfile: body(latestPreview).assessment.presentationProfile,
    });
    click("Undo");
    expect(getWorkspace().workingCopies[id]).toBeUndefined();
    return;
  }
  failPut = false;
  const retry = screen.getByRole("button", { name: "Try again" });
  await waitFor(() => expect(retry).toBeEnabled());
  await act(async () => {
    fireEvent.click(retry, { detail: 2 });
  });
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(retry, { detail: 0 });
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  const save = requests("PUT", assessmentUrl).at(-1)!;
  expect(body(save).presentationProfile).toEqual(
    body(latestPreview).assessment.presentationProfile,
  );
  expect(fetcher.mock.calls.indexOf(save)).toBeLessThan(
    fetcher.mock.calls.indexOf(request("POST", assessmentUrl + "/export/pdf")!),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(getWorkspace().workingCopies[id]).toBeUndefined();
  click("Undo");
  expect(getWorkspace().workingCopies[id]?.kind).toBe("quiz");
  expect(getWorkspace().workingCopies[id]).not.toHaveProperty("presentationProfile");
});

it.each(["before", "during"])(
  "cancels export %s the save PUT without losing the draft base",
  async (stage) => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
    await editor();
    const fallback = fetcher.getMockImplementation()!;
    const list = "/api/v1/assessments";
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pending = false;
    let committed = false;
    fetcher.mockImplementation(async (url, init) => {
      const response = await fallback(url, init);
      if (init?.method === "PUT") {
        committed = true;
        response.headers.set("X-PaperForge-Revision", "2026-12-23T10:00:00.000Z");
      }
      if (!pending && (stage === "before" ? url === list : init?.method === "PUT")) {
        pending = true;
        await delayed;
      }
      if (url === list && committed) {
        const [entry] = await response.json();
        return Response.json([{ ...entry, updatedAt: "2026-12-23T10:00:00.000Z" }]);
      }
      return response;
    });
    input("Document title", "Local changes");
    click("Export");
    await screen.findByTitle("PDF preview");
    click("Download");
    await waitFor(() => expect(pending).toBe(true));
    click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    if (stage === "during") expect(screen.getByText("Saving")).toBeVisible();
    await act(async () => release());
    if (stage === "before") {
      expect(await screen.findByText("Unsaved changes")).toBeVisible();
      expect(screen.getByLabelText("Document title")).toHaveValue("Local changes");
      expect(requests("PUT", assessmentUrl)).toHaveLength(0);
    } else {
      expect(await screen.findByText("Saved")).toBeVisible();
      input("Document title", "Next edit");
      click("Save");
      await waitFor(() => expect(requests("PUT", assessmentUrl)).toHaveLength(2));
      expect(body(requests("PUT", assessmentUrl)[1]!).title).toBe("Next edit");
      expect(await screen.findByText("Saved")).toBeVisible();
      expect(screen.queryByText(/changed since your draft/)).toBeNull();
    }
    expect(request("POST", assessmentUrl + "/export/pdf")).toBeUndefined();
    expect(download).not.toHaveBeenCalled();
  },
);

it.each(["preflight", "pdf", "moodle"])(
  "cancels an in-flight %s without a late download",
  async (stage) => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
    const fallback = fetcher.getMockImplementation()!;
    const path =
      assessmentUrl +
      {
        preflight: "/export/moodle-xml/preflight",
        pdf: "/export/pdf",
        moodle: "/export/moodle-xml",
      }[stage];
    let finish!: () => void;
    const delayed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let pending: AbortSignal | undefined;
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).split("?")[0] === path) {
        pending = init?.signal ?? undefined;
        await delayed;
      }
      return fallback(url, init);
    });
    await editor();
    input("Document title", "Changed");
    click("Export");
    if (stage === "preflight" || stage === "moodle")
      fireEvent.click(screen.getByRole("radio", { name: "Moodle XML" }));
    else await screen.findByTitle("PDF preview");
    click("Download");
    await waitFor(() => expect(pending?.aborted).toBe(false));
    click("Cancel");
    expect(pending?.aborted).toBe(true);
    await act(async () => finish());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(download).not.toHaveBeenCalled();
    if (stage === "preflight")
      expect(request("POST", assessmentUrl + "/export/moodle-xml")).toBeUndefined();
    expect(getWorkspace().workingCopies[id]).toBeUndefined();
  },
);

it("prevents a download when the saved paper format differs from the preview", async () => {
  await editor();
  input("Document title", "Changed");
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) =>
    init?.method === "PUT"
      ? documentResponse({
          ...draft,
          presentationProfile: AssessmentPresentationProfileSchema.parse({
            paperStyle: "mixed-test",
          }),
        })
      : fallback(url, init),
  );
  click("Export");
  await screen.findByTitle("PDF preview");
  click("Download");
  expect(await screen.findByRole("alert")).toHaveTextContent("The paper format changed");
  expect(request("POST", assessmentUrl + "/export/pdf")).toBeUndefined();
});

it("groups repeated Moodle warnings by message without dropping any", async () => {
  const warning = (number: number, { id: questionId }: QuizQuestion, message: string) => ({
    blocking: false,
    message: `Q${number} · ${message}`,
    questionId,
  });
  warnings = [
    { blocking: false, message: "Source links stay in PaperForge." },
    warning(1, mcq, "Check case folding."),
    warning(2, exact, "Check spacing."),
    warning(2, exact, "Check case folding."),
    warning(3, model, "Check case folding."),
    { ...warning(3, model, "Check spacing."), blocking: true },
    { blocking: false, message: "Q9 · Check spacing.", questionId: crypto.randomUUID() },
  ];
  await editor();
  click("Export");
  await screen.findByTitle("PDF preview");
  fireEvent.click(screen.getByRole("radio", { name: "Moodle XML" }));
  const list = (await screen.findByText("Source links stay in PaperForge.")).closest("ul")!;
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Source links stay in PaperForge.",
    "Check case folding.Questions123",
    "Check spacing.Question2",
    "Error: Check spacing.Question3",
    "Q9 · Check spacing.",
  ]);
});

it("links a blocking Moodle problem to its question", async () => {
  warnings = [
    { blocking: true, message: "Q2 · Revise the accepted answers.", questionId: exact.id },
  ];
  await editor();
  click("Export");
  await screen.findByTitle("PDF preview");
  fireEvent.click(screen.getByRole("radio", { name: "Moodle XML" }));
  const link = await screen.findByRole("link", { name: "Go to question 2" });
  expect(link.closest("li")).toHaveTextContent("Error: Revise the accepted answers.");
  expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  fireEvent.click(link);
  await waitFor(() =>
    expect(question(2).getByLabelText("Question prompt").closest("section")).toHaveFocus(),
  );
  expect(request("POST", assessmentUrl + "/export/moodle-xml")).toBeUndefined();
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
  expect(getWorkspace().workingCopies[id]).toBeUndefined();
});

it("links to a pending rewrite instead of exporting the original", async () => {
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await screen.findByRole("button", { name: "Keep" });
  click("Export");
  const link = await screen.findByRole("link", { name: /Question 1 has a rewrite waiting/i });
  expect(link.getAttribute("href")).toContain("q=" + questionId);
  expect(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Download" }),
  ).toBeDisabled();
  expect(request("PUT", assessmentUrl)).toBeUndefined();
  fireEvent.click(link);
  await waitFor(() => expect(screen.getByRole("radio", { name: "Suggested" })).toHaveFocus());
  click("Revert");
  expect(screen.queryByRole("link", { name: /rewrite waiting/i })).toBeNull();
});

it("blocks an open export on a late rewrite and links back to review", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finishRewrite!: (response: Response) => void;
  const rewrite = new Promise<Response>((resolve) => {
    finishRewrite = resolve;
  });
  fetcher.mockImplementation((url, init) => (url === rewriteUrl ? rewrite : fallback(url, init)));
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await waitFor(() => expect(request("POST", rewriteUrl)).toBeDefined());
  fireEvent.click(question().getByRole("button", { name: "Question actions" }));
  expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeDisabled();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  click("Export");
  expect(await screen.findByRole("dialog")).toBeVisible();
  finishRewrite(await fallback(rewriteUrl));
  await screen.findByRole("button", { name: "Keep" });
  expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  fireEvent.click(screen.getByRole("link", { name: /rewrite waiting/i }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  failPut = true;
  click("Keep");
  await screen.findByText("The draft could not be saved.");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["Use saved version", "Keep my draft"])(
  "requires a choice on restore: %s",
  async (choice) => {
    await editor();
    editRich(question().getByLabelText("Question prompt"), "My draft");
    const local = getWorkspace().workingCopies[id]!;
    const presentationProfile = AssessmentPresentationProfileSchema.parse({
      confidentialityLabel: "SULIT",
      headerMeta: { instructions: ["Write clearly."] },
    });
    if (local.kind !== "quiz") throw new Error("Expected a quiz draft");
    act(() => setWorkingCopy({ ...local, presentationProfile }));
    cleanup();
    const user = getWorkspace().userId!;
    setWorkspaceUser(null);
    if (choice === "Use saved version") {
      const key = "paperforge:drafts:v1:" + user;
      const legacy = JSON.parse(sessionStorage.getItem(key)!);
      delete legacy.draftBases;
      sessionStorage.setItem(key, JSON.stringify(legacy));
    }
    draft.title = "Other tab";
    otherTabUpdate();
    setWorkspaceUser(user);
    mount("/quizzes/" + id);
    await screen.findByText("This quiz changed since your draft.");
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    const changes = within(screen.getByRole("region", { name: "Changes" }));
    expect(changes.getByText("Which route is shorter?")).toBeVisible();
    expect(changes.getByText("My draft")).toBeVisible();
    expect(changes.getByText("Write clearly.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Back" })).toBeVisible();
    click(choice);
    if (choice === "Use saved version") {
      expect(question().getByLabelText("Question prompt")).toHaveTextContent(
        "Which route is shorter?",
      );
      expect(getWorkspace().workingCopies[id]).toBeUndefined();
      expect(getWorkspace().bases[id]).not.toHaveProperty("presentationProfile");
    } else {
      expect(question().getByLabelText("Question prompt")).toHaveTextContent("My draft");
      click("Save");
      await waitFor(() =>
        expect(draft.questions[0]).toMatchObject({ prompt: content("My draft") }),
      );
      expect(draft.presentationProfile).toEqual(presentationProfile);
    }
  },
);

it("keeps a page selection in the original history entry and sends exact references", async () => {
  paragraphs = Array.from({ length: 120 }, () => crypto.randomUUID());
  const url = "/quizzes/new?source=" + sourceId;
  const page = mount(url, "scope");
  await screen.findByText("Whole document");
  click("Choose parts");
  click("Clear");
  input("Search this document", "Route 119");
  expect(screen.queryByRole("checkbox", { name: "Page 1" })).toBeNull();
  click("Select results");
  expect(screen.getByRole("checkbox", { name: "Page 12" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Source text/ })).toBePartiallyChecked();
  click("Clear results");
  expect(screen.getByRole("checkbox", { name: "Page 12" })).not.toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: "Page 12" }));
  expect(screen.getByRole("checkbox", { name: /Source text/ })).toBePartiallyChecked();
  click("Use selection");
  page.unmount();
  mount(url, "scope");
  await screen.findByText("1 of 12 pages");
  click("Generate 10 questions");
  await waitFor(() => expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1));
  expect(body(request("POST", "/api/v1/quizzes/generate")!).sourceReferences).toEqual(
    paragraphs.slice(110).map((segmentId) => ({
      documentId: sourceId,
      segmentId,
    })),
  );
});
it("preserves exact line IDs from a draft saved with the older picker", async () => {
  paragraphs = Array.from({ length: 20 }, () => crypto.randomUUID());
  const key =
    "paperforge:view:" + getWorkspace().userId + ":legacy:/quizzes/new:" + "ex" + "cerpts";
  sessionStorage.setItem(key, JSON.stringify({ [sourceId]: [paragraphs[4]] }));
  mount("/quizzes/new?source=" + sourceId, "legacy");
  await screen.findByText("1 of 2 pages (partial)");
  click("Generate 10 questions");
  await waitFor(() => expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(1));
  expect(body(request("POST", "/api/v1/quizzes/generate")!).sourceReferences).toEqual([
    { documentId: sourceId, segmentId: paragraphs[4] },
  ]);
});
it("blocks a total over 64 across question types", async () => {
  mount("/quizzes/new?source=" + sourceId);
  await screen.findByText("Route planning notes");
  count("Multiple choice", 59);
  expect(screen.getByRole("button", { name: "Generate 65 questions" })).toBeDisabled();
  expect(screen.getByText(/at most 64 questions/)).toBeVisible();
  count("Multiple choice", 58);
  expect(screen.getByRole("button", { name: "Generate 64 questions" })).toBeEnabled();
});
it.each(["network", "invalid", "provider"] as const)(
  "distinguishes %s failures before offering another quiz",
  async (failure) => {
    generationFailure = failure;
    mount("/quizzes/new?source=" + sourceId);
    await screen.findByText("Route planning notes");
    click("Generate 10 questions");
    const alert = await screen.findByRole("alert");
    const dialog = within(screen.getByRole("dialog"));
    if (failure === "provider") {
      expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
    } else {
      expect(alert).toHaveTextContent(/may already be saved/i);
      expect(dialog.getByRole("link", { name: "Quizzes" })).toHaveAttribute("href", "/quizzes");
      expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
      generationFailure = "provider";
      click("Generate again");
      await screen.findByText("Provider unavailable");
      expect(requests("POST", "/api/v1/quizzes/generate")).toHaveLength(2);
    }
  },
);

it.each(["unchanged", "edited", "reassigned", "missing", "unavailable"] as const)(
  "handles a saved quiz in state %s when Cancel follows a lost response",
  async (state) => {
    const fallback = fetcher.getMockImplementation()!;
    let created: QuizAssessment | undefined;
    function LibraryProbe() {
      const library = useLibrary();
      return (
        <>
          <button onClick={() => void library.reload()}>Reload documents</button>
          <output aria-label="Documents">
            {library.loading ? "Loading" : library.docs.map((doc) => doc.title).join(", ")}
          </output>
        </>
      );
    }
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "PUT") {
        created = QuizAssessmentSchema.parse(JSON.parse(String(init.body)));
        if (state === "edited") created.title = "Edited in another tab";
        throw new Error("Lost response");
      }
      if (created && url === "/api/v1/assessments/" + created.id) {
        if (init?.method === "DELETE") {
          created = undefined;
          return new Response(null, { status: 204 });
        }
        expect(init?.signal?.aborted).toBe(false);
        if (state === "missing") return new Response(null, { status: 404 });
        if (state === "unavailable") throw new Error("Lost response");
        return documentResponse(created, "2026-12-23T10:00:00.000Z");
      }
      if (created && url === "/api/v1/assessments") {
        const [original] = await (await fallback(url, init)).json();
        return Response.json([
          original,
          {
            ...original,
            id: created.id,
            title: created.title,
            updatedAt: "2026-12-23T10:00:00.000Z",
            courseCode: state === "reassigned" ? "CAT 304" : null,
          },
        ]);
      }
      return fallback(url, init);
    });
    mount("/quizzes/new", undefined, { probe: <LibraryProbe /> });
    click("Start with a blank quiz");
    await screen.findByRole("button", { name: "Retry" });
    const path = "/api/v1/assessments/" + created!.id;
    click("Cancel");
    await waitFor(() => expect(request("GET", path)).toBeDefined());
    if (state === "unchanged") await waitFor(() => expect(request("DELETE", path)).toBeDefined());
    click("Reload documents");
    await waitFor(() =>
      expect(screen.getByLabelText("Documents")).toHaveTextContent(
        state === "edited"
          ? "Transport quiz, Edited in another tab"
          : state === "reassigned"
            ? "Transport quiz, Untitled quiz"
            : /^Transport quiz$/,
      ),
    );
    if (state !== "unchanged") expect(request("DELETE", path)).toBeUndefined();
    expect(request("DELETE", assessmentUrl)).toBeUndefined();
    expect(screen.getByRole("button", { name: "Start with a blank quiz" })).toBeVisible();
  },
);

it("sends custom text verbatim with targets and restores manual edits across pages only for the latest rewrite", async () => {
  await editor();
  render(<Toaster />);
  const start = () => fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  start();
  input("Cognitive level", "analyze");
  input("Or describe the change", "  Make this less formal.  ");
  click("Rewrite for Analyze");
  await screen.findByRole("button", { name: "Keep" });
  expect(body(request("POST", rewriteUrl)!)).toEqual({
    instruction: "  Make this less formal.  ",
    targetCognitiveLevel: "analyze",
  });
  const prompt = () => question().getByRole("textbox", { name: "Question prompt" });
  editRich(prompt(), "Manual edit");
  click("Revert");
  const undo = () =>
    fireEvent.click(
      within(screen.getByText("Rewrite reverted").parentElement!).getByRole("button", {
        name: "Undo",
      }),
    );
  click("Try quiz");
  await screen.findByText("Lecturer preview");
  undo();
  fireEvent.click(await screen.findByRole("link", { name: /rewrite waiting/i }));
  await screen.findByRole("button", { name: "Keep" });
  expect(prompt()).toHaveTextContent("Manual edit");
  click("Revert");
  start();
  click("Reword more clearly");
  await screen.findByRole("button", { name: "Keep" });
  undo();
  expect(prompt()).toHaveTextContent("Which of these routes takes less time?");
});

it("retries the same targets, lets the educator dismiss failure and cancels a running rewrite", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let attempts = 0;
  fetcher.mockImplementation(async (url, init) => {
    if (url !== rewriteUrl) return fallback(url, init);
    if (++attempts <= 2)
      return Response.json(
        { error: { code: "HTTP_ERROR", message: "Temporarily unavailable." } },
        { status: 503 },
      );
    return new Promise<Response>((_, reject) =>
      init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
    );
  });
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  input("Difficulty", "hard");
  click("Rewrite to match Hard");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Dismiss" });
  const sent = requests("POST", rewriteUrl).map(body);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[1].targetDifficulty).toBe("hard");
  click("Dismiss");
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await waitFor(() => expect(attempts).toBe(3));
  const signal = requests("POST", rewriteUrl).at(-1)![1]!.signal!;
  click("Cancel");
  expect(signal.aborted).toBe(true);
  expect(question().getByRole("button", { name: "Rewrite" })).toBeEnabled();
});

it("moves a question both ways from its actions menu", async () => {
  await editor();
  fireEvent.click(question().getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move down" }));
  expect(question(2).getByLabelText("Question prompt")).toHaveTextContent(
    "Which route is shorter?",
  );
  fireEvent.click(question(2).getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move up" }));
  expect(question().getByLabelText("Question prompt")).toHaveTextContent("Which route is shorter?");
});

const uploadModes = [
  "foreground",
  "background",
  "different draft",
  "open picker",
  "later draft",
  "return before completion",
  "return after completion",
  "replaced draft",
];
it.each(uploadModes)(
  "uploads from an empty picker and attaches only to the initiating quiz (%s)",
  async (mode) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    function AnotherDraft() {
      const navigate = useNavigate();
      return (
        <>
          <button onClick={() => navigate("/quizzes/new")}>Another draft</button>
          <button onClick={() => navigate("/quizzes/new", { replace: true })}>Replace draft</button>
          <button onClick={() => navigate(-1)}>Previous draft</button>
          <button onClick={() => navigate(1)}>Next draft</button>
        </>
      );
    }
    const fallback = fetcher.getMockImplementation()!;
    const jobId = crypto.randomUUID();
    let uploaded = false;
    fetcher.mockImplementation(async (url, init) => {
      if (url === "/api/v1/auth/me") {
        const time = "2026-12-01T00:00:00Z";
        return Response.json({
          user: {
            id: getWorkspace().userId,
            displayName: "Dr Tan",
            email: "tan@example.test",
            role: "educator",
            disabled: false,
            createdAt: time,
            updatedAt: time,
          },
        });
      }
      if (url === "/api/v1/sources" && !uploaded)
        return Response.json({
          sources: [
            {
              id: sourceId,
              title: "Scanned notes",
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 1,
              unresolvedVisualCount: 0,
              generationEligible: false,
            },
          ],
        });
      if (url === "/api/v1/sources/ingestion-capabilities")
        return Response.json({ defaultMode: "native-only", hybridAvailable: false });
      if (url === "/api/v1/sources/upload")
        return Response.json({ status: "queued", jobId }, { status: 202 });
      if (url === "/api/v1/ingestion-jobs/" + jobId) {
        if (mode !== "foreground") await pending;
        uploaded = true;
        return Response.json({ status: "completed", jobId, sourceId });
      }
      if (url === "/api/v1/sources/" + sourceId && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ title: "routes" });
        return Response.json({
          source: {
            id: sourceId,
            title: "routes",
            courseCode: null,
            category: null,
            draftStatus: "draft",
            createdAt: null,
            updatedAt: null,
          },
        });
      }
      return fallback(url, init);
    });
    render(
      <MemoryRouter initialEntries={[{ pathname: "/quizzes/new", key: "initiating-draft" }]}>
        <AnotherDraft />
        <AppRouter />
      </MemoryRouter>,
    );
    await screen.findByLabelText("Title");
    input("Title", "Saved title");
    input("Topic focus", "Route costs");
    click("Add sources");
    fireEvent.click(await screen.findByRole("button", { name: "Upload document" }));
    expect(screen.queryByText("Scanned notes")).toBeNull();
    fireEvent.change(screen.getByLabelText("Documents"), {
      target: { files: [new File(["test"], "routes.pdf")] },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled());
    click("Upload");
    if (mode === "foreground") {
      fireEvent.click(await screen.findByRole("button", { name: "Use this source" }));
    } else {
      await screen.findByText("Reading text and structure");
      click("Continue in background");
      const returns = mode === "return before completion" || mode === "return after completion";
      if (mode === "different draft" || returns) click("Another draft");
      if (mode === "return before completion") click("Previous draft");
      if (mode === "replaced draft") click("Replace draft");
      if (mode === "open picker") click("Add sources");
      await act(async () => finish());
      await screen.findByText("1 document added.");
      if (mode === "return after completion") {
        expect(screen.queryByText("Route planning notes")).toBeNull();
        click("Dismiss");
        click("Previous draft");
      }
      if (mode === "replaced draft") {
        expect(screen.queryByText("Route planning notes")).toBeNull();
        click("Open");
        const result = within(screen.getByRole("dialog", { name: "Upload documents" }));
        for (const kind of ["exam", "quiz", "slides"]) {
          expect(result.getByRole("link", { name: "Create " + kind })).toBeVisible();
        }
        return;
      }
      if (mode === "open picker") {
        const picker = within(screen.getByRole("dialog", { name: "Add sources" }));
        expect(await picker.findByRole("checkbox", { name: /Route planning notes/ })).toBeChecked();
        click("Use selected (1)");
      }
      if (mode === "later draft") {
        await screen.findByText("Route planning notes");
        click("Another draft");
      }
      if (mode === "different draft" || mode === "later draft") {
        expect(screen.queryByText("Route planning notes")).toBeNull();
        expect(
          screen.getByRole("button", { name: "Choose material from your Source Library" }),
        ).toBeVisible();
        return;
      }
    }
    expect(await screen.findByText("Route planning notes")).toBeVisible();
    expect(screen.getByLabelText("Title")).toHaveValue("Saved title");
    expect(screen.getByLabelText("Topic focus")).toHaveValue("Route costs");
    expect(screen.queryByRole("dialog")).toBeNull();
    if (mode.startsWith("return")) {
      click("Remove Route planning notes");
      click("Next draft");
      click("Previous draft");
      expect(screen.queryByText("Route planning notes")).toBeNull();
    }
  },
);

it("lists unfinished fields with the outline hidden and counts suggestions separately", async () => {
  await editor();
  click("Hide outline");
  fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
  click("Reword more clearly");
  await screen.findByRole("button", { name: "Keep" });
  editRich(question(2).getByLabelText("Explanation"), "");
  expect(screen.getByRole("link", { name: "1 suggestion to review" })).toBeVisible();
  click("1 to finish");
  fireEvent.click(screen.getByRole("link", { name: /Question 2 needs an explanation/ }));
  await waitFor(() => expect(question(2).getByLabelText("Explanation")).toHaveFocus());
  editRich(question(2).getByLabelText("Explanation"), "Because.");
  expect(screen.queryByRole("button", { name: /to finish/ })).toBeNull();
});

it("follows the visible question without navigating and yields to an outline click", async () => {
  function LocationProbe() {
    return <output aria-label="Location">{useLocation().search}</output>;
  }
  mount("/quizzes/" + id, undefined, { probe: <LocationProbe /> });
  const first = await screen.findByRole("region", { name: "Question 1" });
  const second = screen.getByRole("region", { name: "Question 2" });
  const sheet = first.closest(".ed-quiz-sheet")!;
  Object.defineProperties(sheet, { clientHeight: { value: 500 }, scrollHeight: { value: 1600 } });
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -300, 500, 320));
  vi.spyOn(second, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 20, 500, 360));
  fireEvent.scroll(sheet, { target: { scrollTop: 400 } });
  expect(screen.getByRole("button", { current: "step" })).toHaveTextContent("The capital");
  expect(screen.getByLabelText("Location")).toBeEmptyDOMElement();
  fireEvent.click(screen.getByRole("button", { name: /Which route is shorter/ }));
  expect(screen.getByRole("button", { current: "step" })).toHaveTextContent("Which route");
});

it("undoes only the removal and dismisses its toast on keyboard undo, toolbar undo or leaving", async () => {
  await editor();
  render(<Toaster />);
  const remove = () => {
    fireEvent.click(question().getByRole("button", { name: "Question actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  };
  const restore = () =>
    fireEvent.click(
      within(screen.getByText("Question removed").parentElement!).getByRole("button", {
        name: "Undo",
      }),
    );
  remove();
  editRich(question().getByLabelText("Explanation"), "Later edit");
  restore();
  expect(question(2).getByLabelText("Explanation")).toHaveTextContent("Later edit");
  remove();
  act(() => {
    toast("Another notification");
  });
  fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
  expect(screen.queryByText("Question removed")).toBeNull();
  expect(screen.getByText("Another notification")).toBeVisible();
  remove();
  fireEvent.click(screen.getByTitle("Undo"));
  expect(screen.queryByText("Question removed")).toBeNull();
  expect(screen.getAllByRole("region", { name: /Question / })).toHaveLength(3);
  remove();
  click("Back");
  await screen.findByRole("link", { name: "Transport quiz" });
  expect(screen.queryByText("Question removed")).toBeNull();
  expect(screen.getByText("Another notification")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Transport quiz" }));
  await screen.findByLabelText("Document title");
  expect(screen.getAllByRole("region", { name: /Question / })).toHaveLength(2);
});

it("offers Resume or Start again for answers and results and reveals feedback on desktop", async () => {
  draft.questions = [mcq];
  await editor();
  click("Try quiz");
  fireEvent.click(await screen.findByRole("radio", { name: /Route A/ }));
  expect(screen.queryByText(/This tab keeps answers/)).toBeNull();
  click("Back to editor");
  click("Try quiz");
  click("Resume");
  expect(screen.getByRole("radio", { name: /Route A/ })).toBeChecked();
  const scroll = vi.fn();
  screen.getByRole("button", {
    name: "Check answer",
  }).parentElement!.parentElement!.scrollIntoView = scroll;
  click("Check answer");
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: "nearest" }));
  click("View results");
  click("Back to editor");
  click("Try quiz");
  expect(screen.getByText("Resume your results?")).toBeVisible();
  click("Resume");
  expect(screen.getByText("Results")).toBeVisible();
  click("Back to editor");
  click("Try quiz");
  click("Start again");
  expect(screen.getByRole("button", { name: "Check answer" })).toBeDisabled();
});

it("starts a fresh attempt at question 1 and resumes one in progress where it stopped", async () => {
  mount("/quizzes/" + id + "?q=" + model.id);
  await screen.findByRole("heading", { name: "Transport quiz" });
  const editing = () => screen.getByRole("button", { current: "step" });
  expect(editing()).toHaveTextContent("Explain route planning.");

  click("Try quiz");
  expect(await screen.findByText("Which route is shorter?")).toBeVisible();
  click("Back to editor");
  expect(editing()).toHaveTextContent("Explain route planning.");

  click("Try quiz");
  fireEvent.click(await screen.findByRole("radio", { name: /Route A/ }));
  click("Check answer");
  click("Next question");
  input("Your answer", "Oslo");
  click("Back to editor");
  click("Try quiz");
  click("Resume");
  expect(screen.getByLabelText("Your answer")).toHaveValue("Oslo");

  click("Back to editor");
  click("Try quiz");
  click("Start again");
  expect(screen.getByRole("radio", { name: /Route A/ })).not.toBeChecked();
});

it("has nothing to resume after an answer is typed and cleared", async () => {
  draft.questions = [exact, mcq];
  await editor();
  click("Try quiz");
  input("Your answer", "Oslo");
  input("Your answer", "");
  click("Back to editor");
  click("Try quiz");
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(screen.getByLabelText("Your answer")).toHaveValue("");
});

it.each(["composer", "editor"])("selects a new course from the %s", async (mode) => {
  const fallback = fetcher.getMockImplementation()!;
  const time = new Date().toISOString();
  fetcher.mockImplementation(async (url, init) =>
    url === "/api/v1/courses" && init?.method === "POST"
      ? Response.json({
          course: {
            id: crypto.randomUUID(),
            ...JSON.parse(String(init.body)),
            description: "",
            createdAt: time,
            updatedAt: time,
          },
        })
      : fallback(url, init),
  );
  if (mode === "editor") {
    await editor();
    fireEvent.change(screen.getByLabelText("Course"), {
      target: {
        value: screen.getByRole<HTMLOptionElement>("option", { name: "Add course" }).value,
      },
    });
  } else {
    mount("/quizzes/new");
    fireEvent.click(await screen.findByRole("button", { name: "Add course" }));
  }
  const form = within(screen.getByRole("form", { name: "Add course" }));
  fireEvent.change(form.getByLabelText("Course code"), { target: { value: "UX101" } });
  fireEvent.change(form.getByLabelText("Course title"), { target: { value: "Design" } });
  fireEvent.click(form.getByRole("button", { name: "Save course" }));
  await waitFor(() =>
    expect(screen.getByLabelText(mode === "editor" ? "Course" : "Course code")).toHaveValue(
      "UX101",
    ),
  );
});

it("provides Back from a load failure and names the document before permanent deletion", async () => {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) =>
    url === assessmentUrl ? failure("Load failed") : fallback(url, init),
  );
  mount("/quizzes/" + id);
  await screen.findByRole("button", { name: "Retry" });
  click("Back");
  fireEvent.click(await screen.findByRole("button", { name: "Actions for Transport quiz" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(/Transport quiz.*permanently deleted/);
});

it("offers one creation action and a sample cover when the hub is empty", async () => {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) =>
    url === "/api/v1/assessments" ? Response.json([]) : fallback(url, init),
  );
  mount("/quizzes");
  await screen.findByText("No quizzes yet");
  expect(screen.getByText("The water cycle quiz")).toBeInTheDocument();
  click("New quiz");
  expect(await screen.findByLabelText("Title")).toBeVisible();
});

async function orderedQuestions(sequence: string) {
  const labels = sequence.split("");
  draft.questions = labels.map((label) => ({
    ...common,
    kind: "trueFalse",
    id: crypto.randomUUID(),
    prompt: content(label),
    correctAnswer: true,
  }));
  await editor();
  render(<Toaster />);
  function choose(number: number, action: string) {
    fireEvent.click(question(number).getByRole("button", { name: "Question actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: action }));
  }
  const prompt = (number: number) => question(number).getByLabelText("Question prompt");
  return { choose, prompt };
}

const orders = "ABCD".split("").flatMap((first) =>
  "ABCD"
    .split("")
    .filter((second) => second !== first)
    .flatMap((second) => [0, 1].map((undo) => ({ first, second, undo }))),
);
it.each(orders)(
  "restores sibling order after deleting $first then $second, Undo $undo first",
  async ({ first, second, undo }) => {
    const { choose, prompt } = await orderedQuestions("ABCD");
    choose("ABCD".indexOf(first) + 1, "Delete");
    choose("ABCD".replace(first, "").indexOf(second) + 1, "Delete");
    const actions = screen
      .getAllByText("Question removed")
      .map((el) => within(el.parentElement!).getByRole("button", { name: "Undo" }));
    fireEvent.click(actions[undo]!);
    fireEvent.click(actions[1 - undo]!);

    "ABCD".split("").forEach((label, i) => expect(prompt(i + 1)).toHaveTextContent(label));
  },
);

it.each([0, 1])(
  "remembers new siblings when both original anchors vanish, Undo %i first",
  async (first) => {
    const { choose, prompt } = await orderedQuestions("AB");
    choose(1, "Delete");
    choose(1, "Duplicate");
    const appended = prompt(2);
    appended.textContent = "X";
    fireEvent.input(appended);
    choose(1, "Delete");
    const actions = screen
      .getAllByText("Question removed")
      .map((el) => within(el.parentElement!).getByRole("button", { name: "Undo" }));
    fireEvent.click(actions[first]!);
    fireEvent.click(actions[1 - first]!);
    expect(prompt(1)).toHaveTextContent("A");
    expect(prompt(2)).toHaveTextContent("B");
    expect(prompt(3)).toHaveTextContent("X");
  },
);

it("restores a trailing question after adding another sibling", async () => {
  const { choose, prompt } = await orderedQuestions("ABC");
  choose(3, "Delete");
  choose(2, "Duplicate");
  fireEvent.click(
    within(screen.getByText("Question removed").parentElement!).getByRole("button", {
      name: "Undo",
    }),
  );
  expect(prompt(3)).toHaveTextContent("C");
  expect(prompt(4)).toHaveTextContent("B");
});

function otherTabUpdate() {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    const response = await fallback(url, init);
    if (url === assessmentUrl)
      response.headers.set("X-PaperForge-Revision", "2026-12-23T00:00:00.000Z");
    if (url !== "/api/v1/assessments") return response;
    const [entry] = await response.json();
    return Response.json([{ ...entry, updatedAt: "2026-12-23T00:00:00.000Z" }]);
  });
}

it("shows both versions after a stale PUT even if the educator undoes the edit in flight", async () => {
  await editor();
  const fallback = fetcher.getMockImplementation()!;
  let finish!: () => void;
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method !== "PUT") return fallback(url, init);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    draft.title = "Other tab";
    otherTabUpdate();
    return Response.json(
      { error: { code: "REVISION_CONFLICT", message: "Document changed." } },
      { status: 409 },
    );
  });
  input("Document title", "In flight");
  click("Save");
  await waitFor(() => expect(requests("PUT", assessmentUrl)).toHaveLength(1));
  fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
  expect(screen.getByLabelText("Document title")).toHaveValue("Transport quiz");
  await act(async () => finish());
  expect(await screen.findByText("This quiz changed since your draft.")).toBeVisible();
  expect(screen.getByText("Saved version / Other tab")).toBeVisible();
  expect(screen.getByText("Your draft / Transport quiz")).toBeVisible();
  expect(requests("PUT", assessmentUrl)).toHaveLength(1);
});

it("refreshes a clean export and preview before retrying without a PUT", async () => {
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
  await editor();
  click("Export");
  await screen.findByTitle("PDF preview");
  draft.title = "New quiz";
  otherTabUpdate();
  click("Download");
  expect(await screen.findByText(/changed elsewhere/)).toBeVisible();
  expect(screen.getByText("paperforge-New-quiz-questionPaper.pdf")).toBeVisible();
  expect(download).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(body(requests("POST", assessmentUrl + "/preview").at(-1)!).assessment.title).toBe(
      "New quiz",
    ),
  );
  const retry = screen.getByRole("button", { name: "Try again" });
  await waitFor(() => expect(retry).toBeEnabled());
  await act(async () => {
    fireEvent.click(retry, { detail: 2 });
  });
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(retry, { detail: 0 });
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
});

it("ignores a late course selection after the composer popover closes", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  fetcher.mockImplementation(async (url, init) =>
    url === "/api/v1/courses" && init?.method === "POST" ? pending : fallback(url, init),
  );
  mount("/quizzes/new");
  fireEvent.click(await screen.findByRole("button", { name: "Add course" }));
  const form = within(screen.getByRole("form", { name: "Add course" }));
  fireEvent.change(form.getByLabelText("Course code"), { target: { value: "OLD" } });
  fireEvent.change(form.getByLabelText("Course title"), { target: { value: "Old course" } });
  click("Save course");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  input("Course code", "NEW");
  const time = new Date().toISOString();
  await act(async () =>
    respond(
      Response.json({
        course: {
          id: crypto.randomUUID(),
          code: "OLD",
          title: "Old course",
          description: "",
          createdAt: time,
          updatedAt: time,
        },
      }),
    ),
  );
  expect(screen.getByLabelText("Course code")).toHaveValue("NEW");
  expect(document.querySelector('option[value="OLD"]')).not.toBeNull();
});

it("retains undo and redo after the editor's own save", async () => {
  await editor();
  input("Document title", "Saved locally");
  click("Save");
  await screen.findByText("Saved");
  fireEvent.click(screen.getByTitle("Undo"));
  expect(screen.getByLabelText("Document title")).toHaveValue("Transport quiz");
  fireEvent.click(screen.getByTitle("Redo"));
  expect(screen.getByLabelText("Document title")).toHaveValue("Saved locally");
  expect(screen.getByTitle("Undo")).toBeEnabled();
});

it("drops stale history and live removal notices on clean export refresh", async () => {
  await editor();
  render(<Toaster />);
  fireEvent.click(question(3).getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  input("Document title", "Saved locally");
  click("Save");
  await screen.findByText("Saved");
  expect(screen.getByText("Question removed")).toBeVisible();
  input("Document title", "Later");
  fireEvent.click(screen.getByTitle("Undo"));
  expect(screen.getByTitle("Undo")).toBeEnabled();
  expect(screen.getByTitle("Redo")).toBeEnabled();
  expect(screen.getByTitle("Save")).toBeDisabled();
  click("Export");
  await screen.findByTitle("PDF preview");
  draft.questions[0] = { ...mcq, prompt: content("Changed elsewhere") };
  otherTabUpdate();
  click("Download");
  await screen.findByText(/changed elsewhere/);
  click("Cancel");
  expect(question(1).getByLabelText("Question prompt")).toHaveTextContent("Changed elsewhere");
  expect.soft(screen.getByTitle("Undo")).toBeDisabled();
  expect.soft(screen.getByTitle("Redo")).toBeDisabled();
  expect(screen.queryByText("Question removed")).toBeNull();
});

it.each(["success", "failure"])(
  "keeps the scrolled outline selection on delayed rewrite %s off screen",
  async (outcome) => {
    const fallback = fetcher.getMockImplementation()!;
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    fetcher.mockImplementation((url, init) => (url === rewriteUrl ? waiting : fallback(url, init)));
    draft.questions.push(
      ...Array.from({ length: 5 }, (_, i) => ({
        ...model,
        id: crypto.randomUUID(),
        prompt: content("More routes " + (i + 4)),
      })),
    );
    await editor();
    fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
    click("Reword more clearly");
    await waitFor(() => expect(request("POST", rewriteUrl)).toBeDefined());
    const cancel = question().getByRole("button", { name: "Cancel" });
    cancel.focus();
    const strip = cancel.closest(".ed-item-strip")!;
    const sheet = strip.closest<HTMLElement>(".ed-quiz-sheet")!;
    sheet.style.overflowY = "auto";
    Object.defineProperties(sheet, { clientHeight: { value: 500 }, scrollHeight: { value: 3300 } });
    vi.spyOn(sheet, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 500, 500));
    vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -2200, 500, 34));
    fireEvent.scroll(sheet, { target: { scrollTop: 2800 } });
    expect(screen.getByRole("button", { current: "step" })).toHaveTextContent("More routes 8");
    finish(outcome === "success" ? await fallback(rewriteUrl) : failure("No rewrite available."));
    const action = await screen.findByRole("button", {
      name: outcome === "success" ? "Keep" : "Couldn't rewrite",
    });
    expect(action).not.toHaveFocus();
    expect(sheet.scrollTop).toBe(2800);
    expect(screen.getByRole("button", { current: "step" })).toHaveTextContent("More routes 8");
  },
);

it("drops stale history when Save discovers another tab's version", async () => {
  await editor();
  input("Document title", "My draft");
  draft.questions[0] = { ...mcq, prompt: content("Another replacement") };
  otherTabUpdate();
  click("Save");
  fireEvent.click(await screen.findByRole("button", { name: "Keep my draft" }));
  expect(screen.getByLabelText("Document title")).toHaveValue("My draft");
  expect(screen.getByTitle("Undo")).toBeDisabled();
  expect(screen.getByTitle("Redo")).toBeDisabled();
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
});

it("preserves Undo when retrying a lost PUT response finds the saved draft", async () => {
  await editor();
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    const response = await fallback(url, init);
    if (init?.method === "PUT") throw new Error("Lost response");
    return response;
  });
  input("Document title", "Recovered quiz");
  click("Save");
  await screen.findByText("Could not save");
  otherTabUpdate();
  click("Retry");
  await screen.findByText("Saved");
  expect(requests("PUT", assessmentUrl)).toHaveLength(1);
  fireEvent.click(screen.getByTitle("Undo"));
  expect(screen.getByLabelText("Document title")).toHaveValue("Transport quiz");
});

it.each(["local", "external"])(
  "protects the reverted rewrite notice after a question change (%s)",
  async (origin) => {
    await editor();
    render(<Toaster />);
    fireEvent.click(question().getByRole("button", { name: "Rewrite" }));
    click("Reword more clearly");
    fireEvent.click(await screen.findByRole("button", { name: "Revert" }));
    const notice = screen.getByText("Rewrite reverted");
    if (origin === "local") {
      editRich(question().getByLabelText("Question prompt"), "New question");
      fireEvent.click(within(notice.parentElement!).getByRole("button", { name: "Undo" }));
    } else {
      click("Export");
      await screen.findByTitle("PDF preview");
      draft.questions[0] = { ...mcq, prompt: content("New question") };
      otherTabUpdate();
      click("Download");
      await screen.findByText(/changed elsewhere/);
      click("Cancel");
      expect(notice).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
    expect(question().getByLabelText("Question prompt")).toHaveTextContent("New question");
  },
);

it("suggests answer lines and header details on export, and adds the lines in one step", async () => {
  courseCode = "CAT 304";
  await editor();
  click("Export");
  await screen.findByTitle("PDF preview");
  const previews = () => requests("POST", assessmentUrl + "/preview").map(body);
  expect(previews().at(-1)).toMatchObject({ courseCode: "CAT 304" });
  expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
  expect(screen.getByText(/Short-answer questions have no space for answers\./)).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: "Marking scheme PDF" }));
  expect(screen.queryByRole("button", { name: "Add answer lines" })).toBeNull();
  expect(screen.getByRole("button", { name: "Add header details" })).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: "Question paper PDF" }));
  const before = previews().length;
  click("Add answer lines");
  expect(screen.queryByRole("button", { name: "Add answer lines" })).toBeNull();
  await waitFor(() => expect(previews().length).toBeGreaterThan(before));
  expect(previews().at(-1).assessment.presentationProfile.writeInSpace).toBe("ruled");
  await waitFor(() => expect(screen.getByRole("button", { name: "Download" })).toBeEnabled());
  expect(requests("PUT", assessmentUrl)).toHaveLength(0);
  fireEvent.click(screen.getByRole("radio", { name: "Moodle XML" }));
  expect(screen.queryByRole("button", { name: "Add header details" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Question paper PDF" }));
  click("Add header details");
  await waitFor(() => expect(screen.getByLabelText("Institution")).toHaveFocus());
  expect(screen.getByLabelText("Space for answers")).toHaveValue("ruled");
  click("Undo");
  expect(screen.getByLabelText("Space for answers")).toHaveValue("none");
});

it("does not suggest answer lines without a short-answer question", async () => {
  draft.questions = [mcq, exact];
  await editor();
  click("Export");
  await screen.findByTitle("PDF preview");
  expect(screen.queryByRole("button", { name: "Add answer lines" })).toBeNull();
});

it("shows code in the student quiz and leaves accepted answers as written", async () => {
  draft.questions = [
    { ...mcq, prompt: content("What closes `<b>`?") },
    { ...exact, acceptedAnswers: ["`</b>`"] },
  ];
  await editor();
  expect(question().getByLabelText("Question prompt").querySelector("code")).toHaveTextContent(
    "`<b>`",
  );
  click("Try quiz");
  const code = await screen.findByText("<b>");
  expect(code.tagName).toBe("CODE");
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Question navigator" })).getByText("2"),
  );
  input("Your answer", "wrong");
  click("Check answer");
  expect(screen.getByText("`</b>`")).toBeVisible();
});
