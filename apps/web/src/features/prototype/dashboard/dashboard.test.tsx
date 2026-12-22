import "../store/isolateTests";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { expect, it, vi } from "vitest";
import { seedDocs, seedSources } from "../data";
import { Toaster } from "../ui";
import { addDoc, currentDocs } from "../store";
import { needsAttention } from "./selectors";
import { DashboardPage } from "./index";

it("links each issue to the responsible paper, quiz or source", () => {
  const issues = needsAttention(seedDocs, seedSources);
  expect(issues.map((item) => [item.to, item.note])).toEqual([
    ["/prototype/exams/final?field=marks", "12 marks short of 100"],
    ["/prototype/quizzes/transport?q=bq16&field=explanation", "2 questions have no explanation"],
    ["/prototype/sources?open=trees&review=1", expect.stringContaining("Page 11")],
  ]);
});
it("reflects edited marks and explanations and drops resolved or deleted issues", () => {
  const docs = structuredClone(seedDocs);
  const exam = docs.filter((d) => d.kind === "exam").find((d) => d.id === "final")!;
  const quiz = docs.find((d) => d.kind === "quiz")!;
  exam.targetMarks = 87;
  for (const q of quiz.questions) q.explanation ||= "Reviewed.";
  const current = currentDocs({
    docs: seedDocs,
    sources: [],
    workingCopies: { [exam.id]: exam, [quiz.id]: quiz },
  });
  expect(needsAttention(current, [])).toEqual([
    {
      title: exam.title,
      to: "/prototype/exams/final?field=marks",
      note: "1 mark over 87",
      courseCode: exam.courseCode,
    },
  ]);
  exam.targetMarks = 88;
  expect(needsAttention(current, [])).toEqual([]);
  expect(needsAttention([], [])).toEqual([]);
});
function recent() {
  return within(screen.getByRole("region", { name: "Recent drafts" }));
}

function showDashboard() {
  return render(
    <MemoryRouter initialEntries={["/prototype"]}>
      <DashboardPage />
    </MemoryRouter>,
  );
}

function addExams(count: number) {
  const exam = seedDocs.find((doc) => doc.kind === "exam" && doc.id === "final")!;
  for (let i = 0; i < count; i++) {
    addDoc({
      ...exam,
      id: "extra-exam-" + i,
      title: "Extra examination " + i,
      updatedAt: "2026-12-31T12:00:00.000Z",
    });
  }
}

it("filters drafts across studios from the summary links and by course and type", () => {
  showDashboard();
  const list = recent();
  const ready = screen.getByRole("link", { name: /^Ready to export\s*6$/ });
  fireEvent.click(ready);
  expect(ready).toHaveAttribute("aria-current", "true");
  expect(list.getAllByRole("listitem")).toHaveLength(5);
  expect(list.getByText("1–5 of 6")).toBeVisible();
  fireEvent.click(list.getByRole("button", { name: "Next page" }));
  expect(list.getAllByRole("listitem")).toHaveLength(1);
  expect(list.getByText("6–6 of 6")).toBeVisible();
  fireEvent.click(list.getByRole("radio", { name: /Quizzes/ }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  fireEvent.change(list.getByRole("searchbox"), { target: { value: "ECO 1101" } });
  expect(list.getByRole("link")).toHaveAttribute("href", "/prototype/quizzes/demand");
  fireEvent.click(screen.getByRole("link", { name: /Drafts in progress/ }));
  expect(
    list.getByText("1–5 of " + seedDocs.filter((d) => d.status === "draft").length),
  ).toBeVisible();
});

it("shows ranges and page numbers and disables paging at the ends", () => {
  showDashboard();
  const list = recent();
  const previous = list.getByRole("button", { name: "Previous page" });
  const next = list.getByRole("button", { name: "Next page" });
  expect(previous).toBeDisabled();
  expect(next).toBeEnabled();
  expect(list.getByText("Page 1 of 3")).toBeVisible();
  expect(list.getByText("1–5 of 11")).toBeVisible();
  fireEvent.click(next);
  expect(list.getByText("6–10 of 11")).toBeVisible();
  fireEvent.click(next);
  expect(list.getByText("11–11 of 11")).toBeVisible();
  expect(list.getByText("Page 3 of 3")).toBeVisible();
  expect(next).toBeDisabled();
  fireEvent.click(previous);
  expect(list.getByText("Page 2 of 3")).toBeVisible();
});

it("resets paging when type, search, status or the active summary link changes", () => {
  addExams(12);
  showDashboard();
  const list = recent();
  const next = () => fireEvent.click(list.getByRole("button", { name: "Next page" }));
  const expectFirst = () =>
    expect(list.getByRole("button", { name: "Previous page" })).toBeDisabled();
  next();
  fireEvent.click(list.getByRole("radio", { name: /Exams/ }));
  expectFirst();
  next();
  fireEvent.change(list.getByRole("searchbox"), { target: { value: "Extra examination" } });
  expectFirst();
  next();
  fireEvent.change(list.getByRole("combobox"), { target: { value: "draft" } });
  expectFirst();
  expect(list.getByRole("searchbox")).toHaveValue("Extra examination");
  expect(list.getByRole("radio", { name: /^Exams/ })).toBeChecked();
  next();
  const draftPill = screen.getByRole("link", { name: /Drafts in progress/ });
  expect(draftPill).toHaveAttribute("aria-current", "true");
  fireEvent.click(draftPill);
  expectFirst();
  expect(list.getByRole("searchbox")).toHaveValue("");
  expect(list.getByRole("radio", { name: /^All/ })).toBeChecked();
  next();
  fireEvent.change(list.getByRole("searchbox"), { target: { value: "No matching title" } });
  expect(list.getByText("No matching drafts")).toBeVisible();
  expect(list.queryByRole("button", { name: "Next page" })).toBeNull();
  fireEvent.click(list.getByRole("button", { name: "Clear filters" }));
  expect(list.getByRole("combobox")).toHaveValue("");
  expectFirst();
});

it("clamps to the previous page after deleting the only draft on the last page", () => {
  showDashboard();
  const list = recent();
  const next = list.getByRole("button", { name: "Next page" });
  for (let i = 0; i < 2; i++) fireEvent.click(next);
  expect(list.getByText("11–11 of 11")).toBeVisible();
  fireEvent.click(list.getByRole("button", { name: /^Actions for/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(list.getByText("6–10 of 10")).toBeVisible();
  expect(list.getByText("Page 2 of 2")).toBeVisible();
  expect(next).toBeDisabled();
});

it("pages through attention issues and keeps their review links", () => {
  addExams(5);
  showDashboard();
  const issues = within(screen.getByRole("region", { name: "Needs attention" }));
  const previous = issues.getByRole("button", { name: "Previous issues" });
  const next = issues.getByRole("button", { name: "Next issues" });
  const first = issues.getAllByRole("link")[0];
  expect(previous).toBeDisabled();
  expect(issues.getByText("1 / 3")).toBeVisible();
  fireEvent.click(next);
  expect(issues.getByText("2 / 3")).toBeVisible();
  expect(first).not.toBeInTheDocument();
  fireEvent.click(next);
  expect(issues.getByRole("link", { name: /Page 11/ })).toHaveAttribute(
    "href",
    "/prototype/sources?open=trees&review=1",
  );
  expect(next).toBeDisabled();
  fireEvent.click(previous);
  expect(issues.getByText("2 / 3")).toBeVisible();
});

it("remeasures the page size and keeps the former first draft visible", () => {
  let height = 240;
  const rootStyle = document.documentElement.style;
  const originalFontSize = rootStyle.fontSize;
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
    const view = showDashboard();
    const list = recent();
    fireEvent.click(list.getByRole("button", { name: "Next page" }));
    expect(list.getByText("6–10 of 11")).toBeVisible();
    const firstLink = list.getAllByRole("link")[0]!.getAttribute("href");
    height = 180;
    rootStyle.fontSize = "20px";
    act(() => callbacks.forEach((callback) => callback()));
    expect(list.getByText("4–6 of 11")).toBeVisible();
    expect(list.getAllByRole("link").map((link) => link.getAttribute("href"))).toContain(firstLink);
    view.unmount();
    expect(callbacks.size).toBe(0);
  } finally {
    rootStyle.fontSize = originalFontSize;
    clientHeight.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("restores the filtered page after returning from an editor and resets across status history", () => {
  addExams(12);
  function Back() {
    const navigate = useNavigate();
    return <button onClick={() => navigate(-1)}>Go back</button>;
  }
  render(
    <MemoryRouter initialEntries={[{ pathname: "/prototype", key: "dashboard" }]}>
      <Routes>
        <Route
          path="/prototype"
          element={
            <>
              <DashboardPage />
              <Back />
            </>
          }
        />
        <Route path="/prototype/exams/:id" element={<Back />} />
        <Route path="/prototype/sources" element={<Back />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.change(recent().getByRole("searchbox"), { target: { value: "Extra examination" } });
  fireEvent.click(recent().getByRole("button", { name: "Next page" }));
  fireEvent.click(recent().getAllByRole("link")[0]!);
  fireEvent.click(screen.getByRole("button", { name: "Go back" }));
  expect(recent().getByRole("searchbox")).toHaveValue("Extra examination");
  expect(recent().getByText("6–10 of 12")).toBeVisible();
  fireEvent.change(recent().getByRole("combobox"), { target: { value: "ready" } });
  fireEvent.click(screen.getByRole("button", { name: "Go back" }));
  expect(recent().getByText("1–5 of 12")).toBeVisible();
  fireEvent.click(recent().getByRole("button", { name: "Next page" }));
  fireEvent.click(screen.getByRole("link", { name: /^Sources/ }));
  fireEvent.click(screen.getByRole("button", { name: "Go back" }));
  expect(recent().getByRole("searchbox")).toHaveValue("");
  expect(recent().getByText("1–5 of 23")).toBeVisible();
});

it("orders deadlines before severity without changing recent draft order", () => {
  const exam = seedDocs.find((doc) => doc.kind === "exam" && doc.id === "final")!;
  const quiz = seedDocs.find((doc) => doc.kind === "quiz")!;
  const earlier = { ...quiz, dueOn: "2026-12-24" };
  const later = { ...exam, dueOn: "2026-12-25" };
  expect(needsAttention([later, earlier], [])[0]?.title).toBe(quiz.title);
  expect(needsAttention([earlier, { ...later, dueOn: earlier.dueOn }], [])[0]?.title).toBe(
    exam.title,
  );
});

it("keeps a duplicate in the list until Open is selected", () => {
  render(
    <MemoryRouter initialEntries={["/prototype"]}>
      <Routes>
        <Route path="/prototype" element={<DashboardPage />} />
        <Route path="/prototype/exams/:id" element={<p>Editing copy</p>} />
      </Routes>
      <Toaster />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Actions for Final examination" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(screen.getByText("Copy created")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Actions for Copy of Final examination" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByText("Editing copy")).toBeVisible();
});
