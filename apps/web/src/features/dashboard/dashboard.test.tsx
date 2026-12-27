import type {
  AssessmentSummary,
  AuthUser,
  Course,
  SlideDeck,
  SlideDeckSummary,
  SourceList,
} from "@paperforge/shared";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import { AuthProvider, RequireAuth } from "../auth";
import {
  clearWorkingCopy,
  newExam,
  newSlide,
  setReview,
  reload,
  setWorkingCopy,
  setWorkspaceUser,
} from "../../lib/workspace";
import { Toaster, useEditorBack } from "../../components/studio";
import { DashboardPage } from "./index";

const time = "2026-12-01T00:00:00Z";
const later = "2026-12-02T00:00:00.000Z";
const user: AuthUser = {
  id: crypto.randomUUID(),
  email: "lecturer@example.test",
  displayName: "Dr Tan",
  role: "educator",
  disabled: false,
  createdAt: time,
  updatedAt: time,
};
const course: Course = {
  id: crypto.randomUUID(),
  code: "CSC101",
  title: "Computing",
  description: "",
  createdAt: time,
  updatedAt: time,
};
const exam: AssessmentSummary = {
  id: crypto.randomUUID(),
  kind: "exam",
  title: "Data structures exam",
  course: null,
  courseCode: course.code,
  subject: null,
  createdAt: time,
  updatedAt: time,
  totalMarks: 8,
  questionCount: 2,
  status: "draft",
};
const deck: SlideDeckSummary = {
  id: crypto.randomUUID(),
  title: "Graphs lecture",
  courseCode: null,
  status: "ready",
  createdAt: time,
  updatedAt: later,
  slideCount: 7,
  themeId: "academic-clean",
};
const source: SourceList["sources"][number] = {
  id: crypto.randomUUID(),
  title: "Graphs handout",
  fileName: "graphs.pdf",
  format: "pdf",
  status: "partial",
  segmentCount: 2,
  warningCount: 1,
  retainedVisualCount: 0,
  unresolvedVisualCount: 0,
};
let courses: Course[];
let assessments: AssessmentSummary[];
let decks: SlideDeckSummary[];
let sources: SourceList["sources"];
let remove: () => Response;
let deleteAssessment: (id: string) => Response;
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  setWorkspaceUser(null);
  courses = [];
  assessments = [];
  decks = [];
  sources = [];
  deleteAssessment = (id) => {
    assessments = assessments.filter((entry) => entry.id !== id);
    return new Response(null, { status: 204 });
  };
  remove = () =>
    Response.json(
      { error: { code: "HTTP_ERROR", message: "This course is currently in use." } },
      { status: 409 },
    );
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (url, init) => {
      switch (url) {
        case "/api/v1/auth/me":
          return Response.json({ user });
        case "/api/v1/courses":
          if (init?.method === "POST") {
            courses = [{ ...course, ...JSON.parse(String(init.body)) }];
            return Response.json({ course: courses[0] }, { status: 201 });
          }
          return Response.json({ courses });
        case "/api/v1/courses/" + course.id:
          if (init?.method === "DELETE") return remove();
          courses = [{ ...course, ...JSON.parse(String(init?.body)) }];
          return Response.json({ course: courses[0] });
        case "/api/v1/assessments":
          return Response.json(assessments);
        case "/api/v1/slides":
          return Response.json({ decks });
        case "/api/v1/sources":
          return Response.json({ sources });
        default:
          if (
            typeof url === "string" &&
            url.startsWith("/api/v1/assessments/") &&
            init?.method === "DELETE"
          ) {
            return deleteAssessment(url.split("/").at(-1)!);
          }
          throw new Error("Unexpected request: " + String(url));
      }
    }),
  );
});
afterEach(() => {
  setWorkspaceUser(null);
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function Back() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Go back</button>;
}

function ExamBack() {
  const back = useEditorBack("/exams");
  return <button onClick={back}>Go back</button>;
}

function open() {
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/", key: "dashboard" }]}>
      <AuthProvider>
        <RequireAuth>
          <Routes>
            <Route index element={<DashboardPage />} />
            <Route
              path="/slides/:id"
              element={
                <>
                  <h1>Opened saved slides</h1>
                  <Back />
                </>
              }
            />
            <Route path="/exams/:id" element={<ExamBack />} />
            <Route path="/sources" element={<Back />} />
          </Routes>
          <Toaster />
        </RequireAuth>
      </AuthProvider>
    </MemoryRouter>,
  );
}
function button(name: string, container = screen) {
  return fireEvent.click(container.getByRole("button", { name }));
}

it("greets a new lecturer and points to upload after an error can be retried", async () => {
  const retry = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/assessments") {
      fetcher.mockImplementation(retry);
      return Response.json(
        { error: { code: "HTTP_ERROR", message: "The library is temporarily unavailable." } },
        { status: 503 },
      );
    }
    return retry(url, init);
  });
  open();
  expect(await screen.findByRole("heading", { name: /Dr Tan/ })).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The library is temporarily unavailable.",
  );
  button("Retry");
  expect(await screen.findByRole("link", { name: "Upload document" })).toHaveAttribute(
    "href",
    "/sources?upload=1",
  );
});

it("resumes the newest server document and filters recent work by course", async () => {
  courses = [course];
  assessments = [exam];
  addExams(4);
  decks = [deck];
  sources = [source];
  open();
  expect(await screen.findByRole("heading", { name: deck.title })).toBeVisible();
  expect(screen.getByRole("link", { name: /Graphs handout.*Needs check/ })).toHaveAttribute(
    "href",
    "/sources?open=" + source.id,
  );
  const recent = screen.getByRole("heading", { name: "Recent drafts" }).closest("section")!;
  fireEvent.change(within(recent).getByLabelText("Course"), { target: { value: course.code } });
  expect(within(recent).queryByText(deck.title)).toBeNull();
  expect(within(recent).getByText(exam.title)).toBeVisible();
  button("Resume");
  expect(await screen.findByRole("heading", { name: "Opened saved slides" })).toBeVisible();
});

it("creates, renames and confirms removal, keeping the API refusal visible", async () => {
  assessments = [exam];
  sources = [{ ...source, courseCode: course.code }];
  open();
  await screen.findByRole("link", { name: /Graphs handout/ });
  button("Manage courses");
  const dialog = within(screen.getByRole("dialog", { name: "Manage courses" }));
  expect(
    dialog.getByText("A course keeps its chapters, exams, quizzes and slides together."),
  ).toBeVisible();
  expect(dialog.queryByRole("button", { name: "Cancel" })).toBeNull();
  fireEvent.change(dialog.getByLabelText("Course code"), { target: { value: course.code } });
  fireEvent.change(dialog.getByLabelText("Course title"), { target: { value: course.title } });
  fireEvent.click(dialog.getByRole("button", { name: "Save course" }));
  expect(await dialog.findByText(course.title)).toBeVisible();
  expect(dialog.getByText("1 source, 1 draft")).toBeVisible();

  fireEvent.click(dialog.getByRole("button", { name: "Rename " + course.code }));
  fireEvent.change(dialog.getByLabelText("Course title"), {
    target: { value: "Foundations of computing" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save course" }));
  expect(await dialog.findByText("Foundations of computing")).toBeVisible();

  fireEvent.click(dialog.getByRole("button", { name: "Delete " + course.code }));
  expect(dialog.getByText(/1 source and 1 draft will become unassigned/)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Delete course" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("This course is currently in use.");
  remove = () => {
    courses = [];
    return Response.json({ id: course.id, deleted: true });
  };
  fireEvent.click(dialog.getByRole("button", { name: "Delete course" }));
  await waitFor(() => expect(dialog.queryByText("Foundations of computing")).toBeNull());
});

function recent() {
  return within(screen.getByRole("region", { name: "Recent drafts" }));
}

function addExams(count: number, status: AssessmentSummary["status"] = "draft") {
  assessments.push(
    ...Array.from({ length: count }, (_, i) => ({
      ...exam,
      id: crypto.randomUUID(),
      status,
      title: "Extra examination " + (assessments.length + i + 1),
    })),
  );
}

it("surfaces a suggestion without draft edits in Resume, Recent and Needs attention", async () => {
  decks = [deck];
  open();
  const resume = (await screen.findByRole("button", { name: "Resume" })).closest("section")!;
  const item = newSlide("title");
  act(() => setReview(deck.id, item.id, { pending: { item, label: "Improved wording" } }));
  expect(within(resume).getByText("Suggestion waiting")).toBeVisible();
  expect(recent().getByText("Suggestion waiting")).toBeVisible();
  const attention = within(screen.getByRole("region", { name: "Needs attention" }));
  expect(
    attention.getByRole("link", { name: /Graphs lecture.*Suggestion waiting/ }),
  ).toHaveAttribute("href", "/slides/" + deck.id);
  act(() => setReview(deck.id, item.id, {}));
  expect(screen.queryByText("Suggestion waiting")).toBeNull();
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
});

it("shows draft ranges and page numbers and disables paging at the ends", async () => {
  addExams(11);
  open();
  await screen.findByText("1–5 of 11");
  expect(recent().getByRole("button", { name: "Previous page" })).toBeDisabled();
  expect(recent().getByText("Page 1 of 3")).toBeVisible();
  fireEvent.click(recent().getByRole("button", { name: "Next page" }));
  expect(recent().getByText("6–10 of 11")).toBeVisible();
  fireEvent.click(recent().getByRole("button", { name: "Next page" }));
  expect(recent().getByText("11–11 of 11")).toBeVisible();
  expect(recent().getByText("Page 3 of 3")).toBeVisible();
  expect(recent().getByRole("button", { name: "Next page" })).toBeDisabled();
  fireEvent.click(recent().getByRole("button", { name: "Previous page" }));
  expect(recent().getByText("Page 2 of 3")).toBeVisible();
});

it("hides the draft range and both pagers when there is one page", async () => {
  assessments = [exam];
  decks = [deck];
  sources = [source];
  open();
  await screen.findByRole("link", { name: /Graphs lecture/ });
  expect(screen.queryByText("1–2 of 2")).toBeNull();
  expect(recent().queryByText("Page 1 of 1")).not.toBeInTheDocument();
  expect(
    recent().queryByRole("button", { name: /^(Previous|Next) page$/ }),
  ).not.toBeInTheDocument();

  const issues = within(screen.getByRole("region", { name: "Needs attention" }));
  expect(await issues.findByRole("link", { name: /Graphs handout/ })).toBeVisible();
  expect(issues.queryByText("1 / 1")).not.toBeInTheDocument();
  expect(
    issues.queryByRole("button", { name: /^(Previous|Next) issues$/ }),
  ).not.toBeInTheDocument();
});

it("keeps type, course and search across status changes and resets them from the count links", async () => {
  addExams(12);
  addExams(6, "ready");
  courses = [{ ...course, code: "CSC102" }];
  decks = [deck];
  sources = [source];
  open();
  await screen.findByText("1–5 of 19");
  const next = () => fireEvent.click(recent().getByRole("button", { name: "Next page" }));
  const expectFirst = () =>
    expect(recent().getByRole("button", { name: "Previous page" })).toBeDisabled();

  next();
  fireEvent.click(recent().getByRole("radio", { name: /^Exams/ }));
  expectFirst();
  next();
  expect(recent().getByRole("option", { name: "CSC102" })).toBeVisible();
  fireEvent.change(recent().getByRole("combobox", { name: "Course" }), {
    target: { value: course.code },
  });
  expectFirst();
  next();
  fireEvent.change(recent().getByRole("searchbox"), { target: { value: "Extra examination" } });
  expectFirst();
  next();
  fireEvent.change(recent().getByRole("combobox", { name: "Document status" }), {
    target: { value: "ready" },
  });
  expectFirst();
  expect(recent().getByText("1–5 of 6")).toBeVisible();
  expect(recent().getByRole("radio", { name: /^Exams/ })).toBeChecked();
  expect(recent().getByRole("combobox", { name: "Course" })).toHaveValue(course.code);
  expect(recent().getByRole("searchbox")).toHaveValue("Extra examination");

  next();
  const ready = screen.getByRole("link", { name: /^Ready to export\s*7$/ });
  expect(ready).toHaveAttribute("aria-current", "true");
  fireEvent.click(ready);
  expectFirst();
  expect(recent().getByText("1–5 of 7")).toBeVisible();
  expect(recent().getByRole("radio", { name: /^All/ })).toBeChecked();
  expect(recent().getByRole("combobox", { name: "Course" })).toHaveValue("");
  expect(recent().getByRole("searchbox")).toHaveValue("");

  fireEvent.click(screen.getByRole("link", { name: /^Drafts in progress\s*12$/ }));
  expect(recent().getByText("1–5 of 12")).toBeVisible();
  fireEvent.change(recent().getByRole("searchbox"), { target: { value: "Missing title" } });
  expect(recent().getByText("No matching drafts")).toBeVisible();
  expect(recent().queryByRole("button", { name: "Next page" })).toBeNull();
  fireEvent.click(recent().getByRole("button", { name: "Clear filters" }));
  expect(recent().getByRole("combobox", { name: "Document status" })).toHaveValue("");
  expect(recent().getByText("1–5 of 19")).toBeVisible();
});

it("confirms deletion, shows a server refusal, then clamps after deleting the last draft", async () => {
  addExams(11);
  open();
  await screen.findByText("1–5 of 11");
  const next = recent().getByRole("button", { name: "Next page" });
  fireEvent.click(next);
  fireEvent.click(next);
  expect(recent().getByText("11–11 of 11")).toBeVisible();
  const remove = deleteAssessment;
  let requests = 0;
  deleteAssessment = (id) => {
    requests++;
    return requests === 1
      ? Response.json(
          { error: { code: "HTTP_ERROR", message: "Could not delete this draft." } },
          { status: 409 },
        )
      : remove(id);
  };
  function confirmDelete() {
    fireEvent.click(recent().getByRole("button", { name: /^Actions for/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    return within(screen.getByRole("dialog"));
  }
  fireEvent.click(confirmDelete().getByRole("button", { name: "Cancel" }));
  expect(requests).toBe(0);
  fireEvent.click(confirmDelete().getByRole("button", { name: "Delete" }));
  expect(await screen.findByText("Could not delete this draft.")).toBeVisible();
  expect(recent().getByText("11–11 of 11")).toBeVisible();
  fireEvent.click(confirmDelete().getByRole("button", { name: "Delete" }));
  expect(await recent().findByText("6–10 of 10")).toBeVisible();
  expect(recent().getByText("Page 2 of 2")).toBeVisible();
  expect(next).toBeDisabled();
});

it("pages through sources that need a check and restores the page after reviewing one", async () => {
  sources = Array.from({ length: 8 }, (_, i) => ({
    ...source,
    id: crypto.randomUUID(),
    title: "Needs review " + (i + 1),
  }));
  sources.push({
    ...source,
    id: crypto.randomUUID(),
    title: "Ready source",
    status: "ready",
    warningCount: 0,
  });
  open();
  await screen.findByRole("link", { name: /Needs review 1.*Needs check/ });
  const issues = () => within(screen.getByRole("region", { name: "Needs attention" }));
  expect(issues().getByRole("button", { name: "Previous issues" })).toBeDisabled();
  expect(issues().getByText("1–3 of 8")).toBeInTheDocument();
  fireEvent.click(issues().getByRole("button", { name: "Next issues" }));
  expect(issues().getByText("2 / 3")).toBeVisible();
  fireEvent.click(issues().getByRole("button", { name: "Next issues" }));
  expect(issues().getByRole("button", { name: "Next issues" })).toBeDisabled();
  const link = issues().getByRole("link", { name: /Needs review 8/ });
  expect(link).toHaveAttribute("href", "/sources?open=" + sources[7]!.id);
  fireEvent.click(link);
  button("Go back");
  expect(issues().getByText("7–8 of 8")).toBeInTheDocument();
  fireEvent.click(issues().getByRole("button", { name: "Previous issues" }));
  expect(issues().getByText("2 / 3")).toBeVisible();
});

it("remeasures draft capacity in rem and keeps the former first draft visible", async () => {
  addExams(11);
  let height = 260;
  const rootStyle = document.documentElement.style;
  const initialFontSize = rootStyle.fontSize;
  rootStyle.fontSize = "16px";
  const callbacks = new Set<() => void>();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        callbacks.add(this.callback);
      }
      disconnect() {
        callbacks.delete(this.callback);
      }
    },
  );
  const clientHeight = vi
    .spyOn(Element.prototype, "clientHeight", "get")
    .mockImplementation(() => height);
  try {
    const view = open();
    await screen.findByText("1–5 of 11");
    fireEvent.click(recent().getByRole("button", { name: "Next page" }));
    expect(recent().getByText("6–10 of 11")).toBeVisible();
    const firstLink = recent().getAllByRole("link")[0]!.getAttribute("href");

    height = 195;
    rootStyle.fontSize = "20px";
    act(() => callbacks.forEach((callback) => callback()));
    expect(recent().getByText("4–6 of 11")).toBeVisible();
    expect(
      recent()
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toContain(firstLink);
    view.unmount();
    expect(callbacks.size).toBe(0);
  } finally {
    rootStyle.fontSize = initialFontSize;
    clientHeight.mockRestore();
  }
});

it("restores the filtered page after opening an editor and clears it from the sources count", async () => {
  addExams(12);
  assessments.push(exam);
  sources = [source];
  open();
  await screen.findByText("1–5 of 13");
  fireEvent.change(recent().getByRole("combobox", { name: "Document status" }), {
    target: { value: "draft" },
  });
  fireEvent.click(recent().getByRole("radio", { name: /^Exams/ }));
  fireEvent.change(recent().getByRole("searchbox"), { target: { value: "Extra examination" } });
  fireEvent.change(recent().getByRole("combobox", { name: "Course" }), {
    target: { value: course.code },
  });
  fireEvent.click(recent().getByRole("button", { name: "Next page" }));
  fireEvent.click(recent().getAllByRole("link")[0]!);
  button("Go back");
  expect(recent().getByRole("searchbox")).toHaveValue("Extra examination");
  expect(recent().getByRole("combobox", { name: "Document status" })).toHaveValue("draft");
  expect(recent().getByRole("combobox", { name: "Course" })).toHaveValue(course.code);
  expect(recent().getByRole("radio", { name: /^Exams/ })).toBeChecked();
  expect(recent().getByText("6–10 of 12")).toBeVisible();

  fireEvent.click(screen.getByRole("link", { name: /^Sources\s*1$/ }));
  button("Go back");
  expect(recent().getByRole("searchbox")).toHaveValue("");
  expect(recent().getByRole("combobox", { name: "Course" })).toHaveValue("");
  expect(recent().getByRole("radio", { name: /^All/ })).toBeChecked();
  expect(recent().getByText("1–5 of 13")).toBeVisible();
});

it("keeps a duplicated deck in the list until Open is selected", async () => {
  decks = [deck];
  const canonical: SlideDeck = {
    id: deck.id,
    outlineId: crypto.randomUUID(),
    title: deck.title,
    theme: deck.themeId,
    aspectRatio: "16:9",
    sourceReferences: [],
    sections: [
      {
        id: crypto.randomUUID(),
        outlineSectionId: crypto.randomUUID(),
        title: "Graph theory",
        sourceReferences: [],
        slides: [
          {
            id: crypto.randomUUID(),
            outlineSlideId: crypto.randomUUID(),
            title: "Graphs",
            layout: "title",
            sourceReferences: [],
          },
        ],
      },
    ],
  };
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/slides/" + deck.id) return documentResponse(canonical, later);
    if (String(url).startsWith("/api/v1/slides/") && init?.method === "PUT") {
      return documentResponse(JSON.parse(String(init.body)));
    }
    return fallback(url, init);
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Actions for " + deck.title }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(await screen.findByText("Copy created")).toBeVisible();
  expect(recent().getByRole("button", { name: "Actions for Copy of " + deck.title })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Opened saved slides" })).toBeNull();
  button("Open");
  expect(await screen.findByRole("heading", { name: "Opened saved slides" })).toBeVisible();
});

it("keeps the last good slides and reports failed lists once alongside fresh exams", async () => {
  decks = [deck];
  open();
  await screen.findByRole("link", { name: /Graphs lecture/ });
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) =>
    url === "/api/v1/slides" || url === "/api/v1/courses"
      ? Response.json(
          { error: { code: "HTTP_ERROR", message: "Temporarily unavailable." } },
          { status: 503 },
        )
      : fallback(url, init),
  );
  assessments = [exam];
  decks = [];
  await act(reload);
  expect(screen.getByRole("alert")).toHaveTextContent(/slides/);
  expect(screen.getByRole("alert")).toHaveTextContent(/courses/);
  expect(screen.getByRole("link", { name: /Graphs lecture/ })).toBeVisible();
  expect(screen.getByRole("link", { name: /Data structures exam/ })).toBeVisible();
  fetcher.mockImplementation(fallback);
  button("Retry");
  await waitFor(() => expect(screen.queryByRole("link", { name: /Graphs lecture/ })).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows samples and blank starts instead of empty management controls", async () => {
  open();
  await screen.findByRole("link", { name: "Upload document" });
  expect(screen.getAllByText("Sample")).toHaveLength(3);
  expect(screen.getByText("Condensation")).toBeInTheDocument();
  expect(screen.getByText(/Define evaporation/)).toBeInTheDocument();
  for (const [name, path] of [
    ["New exam", "/exams/new"],
    ["New quiz", "/quizzes/new"],
    ["New slides", "/slides/new"],
  ] as const) {
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", path);
  }
  expect(
    screen.queryByRole("heading", { name: /Recent drafts|Needs attention|Start something new/ }),
  ).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(
    screen.queryByRole("link", { name: /Sources|Ready to export|Drafts in progress/ }),
  ).toBeNull();
  expect(screen.queryByRole("article")).toBeNull();
});

it("starts from the newest usable source and retitles all three choices when it changes", async () => {
  const newer = {
    ...source,
    id: crypto.randomUUID(),
    title: "Trees",
    createdAt: later,
    status: "ready" as const,
    warningCount: 0,
  };
  sources = [
    { ...source, createdAt: time },
    newer,
    {
      ...source,
      id: crypto.randomUUID(),
      title: "Visual only",
      generationEligible: false,
      createdAt: "2026-12-04T00:00:00Z",
    },
    {
      ...source,
      id: crypto.randomUUID(),
      title: "Blank file",
      segmentCount: 0,
      createdAt: "2026-12-03T00:00:00Z",
    },
  ];
  open();
  const picker = await screen.findByRole("combobox", { name: "Source" });
  expect(picker).toHaveValue(newer.id);
  expect(screen.getByRole("link", { name: /Visual only.*No selectable text/ })).toBeVisible();
  expect(within(picker).getAllByRole("option")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Make something from “Trees”" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Upload another" })).toHaveAttribute(
    "href",
    "/sources?upload=1",
  );
  expect(screen.getByRole("region", { name: "Needs attention" })).toBeVisible();
  expect(screen.queryByRole("searchbox")).toBeNull();
  const checkLinks = (id: string, title: string) => {
    for (const [kind, path, suffix] of [
      ["exam", "exams", " test"],
      ["quiz", "quizzes", " quiz"],
      ["slides", "slides", ""],
    ] as const) {
      const link = screen.getByRole("link", { name: "Create " + kind });
      expect(link).toHaveAttribute("href", "/" + path + "/new?source=" + id);
      expect(link).toHaveTextContent(title + suffix);
    }
  };
  checkLinks(newer.id, "Trees");
  fireEvent.change(picker, { target: { value: source.id } });
  checkLinks(source.id, "Graphs handout");
});

it("leads with upload when every source is unusable", async () => {
  sources = [{ ...source, status: "unusable" }];
  open();
  await screen.findByRole("link", { name: "Upload document" });
  expect(screen.getByText(/None of your sources/)).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Create/ })).toBeNull();
  expect(screen.getByRole("link", { name: /No usable content/ })).toBeVisible();
});

it("hides empty summary links and shows filters only while active for five drafts", async () => {
  addExams(5);
  sources = [{ ...source, status: "ready", warningCount: 0 }];
  open();
  await screen.findByRole("link", { name: "Create quiz" });
  expect(screen.queryByText("1–5 of 5")).toBeNull();
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  expect(screen.queryByRole("link", { name: /Ready to export/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Create quiz" })).toHaveAttribute(
    "href",
    "/quizzes/new?source=" + source.id,
  );
  expect(recent().queryByRole("searchbox")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /Drafts in progress/ }));
  expect(recent().getByRole("searchbox")).toBeVisible();
  fireEvent.change(recent().getByLabelText("Document status"), { target: { value: "" } });
  expect(recent().queryByRole("searchbox")).toBeNull();
});

it("hides counts while refreshing a populated dashboard", async () => {
  addExams(6);
  open();
  await screen.findByText("1–5 of 6");
  expect(screen.queryByRole("link", { name: /Sources|Ready to export/ })).toBeNull();
  let loading!: Promise<void>;
  act(() => {
    loading = reload();
  });
  expect(screen.getByText("Loading workspace…")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Drafts in progress/ })).toBeNull();
  expect(screen.queryByText("1–5 of 6")).toBeNull();
  await act(() => loading);
});

it("resumes the latest local edit across reload and falls back to saved order on discard", async () => {
  assessments = [exam];
  decks = [deck];
  const view = open();
  await screen.findByRole("heading", { name: deck.title });
  const local = { ...newExam("Updated data structures"), id: exam.id };
  vi.setSystemTime(new Date("2026-12-03T00:00:00Z"));
  try {
    act(() => setWorkingCopy(local));
    expect(screen.getByRole("heading", { name: local.title })).toBeVisible();
    view.unmount();
    setWorkspaceUser(null);
    open();
    await screen.findByRole("heading", { name: local.title });
    expect(recent().getAllByRole("link")[0]).toHaveAttribute("href", "/exams/" + exam.id);
    act(() => clearWorkingCopy(exam.id));
    expect(screen.getByRole("heading", { name: deck.title })).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps drafts from older sessions without inventing a new edit time", async () => {
  assessments = [exam];
  decks = [deck];
  const local = { ...newExam("Old local exam"), id: exam.id };
  sessionStorage.setItem(
    "paperforge:drafts:v1:" + user.id,
    JSON.stringify({ workingCopies: { [exam.id]: local } }),
  );
  open();
  await screen.findByRole("heading", { name: deck.title });
  expect(recent().getByRole("link", { name: /Old local exam/ })).toBeVisible();
});

it.each(["assessments", "slides", "sources", "courses"])(
  "only allows the empty Desk on a courses-only failure (%s)",
  async (resource) => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      url === "/api/v1/" + resource
        ? Response.json({ error: { code: "HTTP_ERROR", message: "Unavailable." } }, { status: 503 })
        : fallback(url, init),
    );
    open();
    await screen.findByRole("alert");
    expect(!!screen.queryByRole("link", { name: "Upload document" })).toBe(resource === "courses");
  },
);

it("shows only sample structure under real source titles", async () => {
  sources = [{ ...source, title: "Energy systems" }];
  open();
  await screen.findByText("Energy systems quiz");
  expect(screen.getAllByText("Sample")).toHaveLength(3);
  expect(screen.getByText("Quick quiz")).toBeInTheDocument();
  expect(screen.getByText(/Section A/)).toBeInTheDocument();
  expect(
    screen.queryAllByText(/condensation|evaporation|water vapour|precipitation|lake/i),
  ).toHaveLength(0);
});
