import type {
  AssessmentSummary,
  AuthUser,
  Course,
  SlideDeckSummary,
  SourceList,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider, RequireAuth } from "../auth";
import { setWorkspaceUser } from "../../lib/workspace";
import { DashboardPage } from "./index";

const time = "2026-12-01T00:00:00Z";
const later = "2026-12-02T00:00:00Z";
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
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  setWorkspaceUser(null);
  courses = [];
  assessments = [];
  decks = [];
  sources = [];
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
          throw new Error("Unexpected request");
      }
    }),
  );
});
afterEach(() => {
  setWorkspaceUser(null);
  vi.unstubAllGlobals();
});

function open() {
  render(
    <MemoryRouter initialEntries={["/"]}>
      <AuthProvider>
        <RequireAuth>
          <Routes>
            <Route index element={<DashboardPage />} />
            <Route path={"/slides/" + deck.id} element={<h1>Opened saved slides</h1>} />
          </Routes>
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
  open();
  await screen.findByRole("link", { name: "Upload document" });
  button("Manage courses");
  const dialog = within(screen.getByRole("dialog", { name: "Manage courses" }));
  fireEvent.click(dialog.getByRole("button", { name: "Add course" }));
  fireEvent.change(dialog.getByLabelText("Course code"), { target: { value: course.code } });
  fireEvent.change(dialog.getByLabelText("Course title"), { target: { value: course.title } });
  fireEvent.click(dialog.getByRole("button", { name: "Save course" }));
  expect(await dialog.findByText(course.title)).toBeVisible();

  fireEvent.click(dialog.getByRole("button", { name: "Rename " + course.code }));
  fireEvent.change(dialog.getByLabelText("Course title"), {
    target: { value: "Foundations of computing" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save course" }));
  expect(await dialog.findByText("Foundations of computing")).toBeVisible();

  fireEvent.click(dialog.getByRole("button", { name: "Delete " + course.code }));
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
