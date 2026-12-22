import "../store/isolateTests";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import { expect, it, vi } from "vitest";
import PrototypeApp from "../PrototypeApp";
import { seedDocs } from "../data";
import { Paper } from "../quiz/Paper";
import { Student } from "../quiz/Student";
import { validView } from "./viewState";
import { currentDoc, getWorkspace, outstanding } from "../store";
import { setReview } from "../store/workspace";

function open(path: string, key = crypto.randomUUID()) {
  const url = new URL("/prototype/" + path, "https://example.org");
  const mount = () =>
    render(
      <MemoryRouter initialEntries={[{ pathname: url.pathname, search: url.search, key }]}>
        <Routes>
          <Route path="/prototype/*" element={<PrototypeApp />} />
        </Routes>
      </MemoryRouter>,
    );
  const view = mount();
  return () => {
    view.unmount();
    return mount();
  };
}
const field = (name: string) => screen.getByLabelText(name);
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
it("restores a quiz plan only in its own history entry", () => {
  const reload = open("quizzes/new?source=graphs");
  fill("Title", "Independent work");
  fireEvent.click(screen.getByRole("radio", { name: "Hard" }));
  click("Decrease Multiple choice");
  const amount = (screen.getByRole("spinbutton", { name: "Multiple choice" }) as HTMLInputElement)
    .value;
  const restored = reload();
  expect(field("Title")).toHaveValue("Independent work");
  expect(screen.getByRole("radio", { name: "Hard" })).toBeChecked();
  expect(screen.getByRole("spinbutton", { name: "Multiple choice" })).toHaveValue(Number(amount));
  restored.unmount();
  open("quizzes/new?source=graphs");
  expect(field("Title")).not.toHaveValue("Independent work");
});
it("restores the allocated marks and avoids duplicate names after removing section A", () => {
  const reload = open("exams/new?source=graphs");
  click("Remove section 1");
  click("Add section");
  fireEvent.click(screen.getByRole("menuitem", { name: "Structured questions" }));
  expect(field("Section 2 name")).not.toHaveValue(
    (field("Section 1 name") as HTMLInputElement).value,
  );
  fill("Total marks", "71");
  click("Even out marks");
  reload();
  expect(field("Total marks")).toHaveValue(71);
  expect(screen.getByText("71 of 71 marks")).toBeVisible();
});
it("returns to the chosen print version and zoom", () => {
  const reload = open("exams/final?view=preview");
  fireEvent.click(screen.getByRole("radio", { name: "Marking scheme" }));
  fill("Zoom", "page");
  reload();
  expect(field("Zoom")).toHaveValue("page");
  fireEvent.click(screen.getByRole("radio", { name: "Edit" }));
  fireEvent.click(screen.getByRole("radio", { name: "Print preview" }));
  expect(field("Zoom")).toHaveValue("page");
  expect(screen.getByRole("radio", { name: "Marking scheme" })).toBeChecked();
});
it("keeps the drawer tab and scroll offset", () => {
  const reload = open("sources?open=graphs");
  const tab = () => screen.getByRole("tab", { name: "Figures and tables" });
  fireEvent.click(tab());
  const pane = () => screen.getByRole("dialog").querySelector("div.overflow-y-auto")!;
  pane().scrollTop = 76;
  fireEvent.scroll(pane());
  reload();
  expect(tab()).toHaveAttribute("aria-selected", "true");
  expect(pane().scrollTop).toBe(76);
});
it.each(["quizzes", "exams"])("restores a %s search", (kind) => {
  const reload = open(kind);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "CSC" } });
  reload();
  expect(screen.getByRole("searchbox")).toHaveValue("CSC");
});
it("preserves recent draft filters", () => {
  const reload = open("");
  fill("Search drafts", "CSC");
  fireEvent.click(screen.getByRole("radio", { name: /^Exams/ }));
  reload();
  expect(field("Search drafts")).toHaveValue("CSC");
  expect(screen.getByRole("radio", { name: /^Exams/ })).toBeChecked();
});
it("uses singular totals in the printed and interactive quiz", () => {
  const quiz = seedDocs.find((d) => d.kind === "quiz")!;
  const doc = { ...quiz, questions: [{ ...quiz.questions[0]!, marks: 1 }] };
  render(
    <MemoryRouter>
      <Paper doc={doc} answers={false} />
      <Student doc={doc} leave={() => {}} />
    </MemoryRouter>,
  );
  expect(screen.getAllByText("1 question")).toHaveLength(2);
  expect(screen.queryByText("1 marks")).toBeNull();
});
it("duplicates the displayed proposal while leaving its original pending", () => {
  const quiz = seedDocs.find((d) => d.kind === "quiz")!;
  const q = quiz.questions[0]!;
  setReview(quiz.id, q.id, {
    seen: [],
    pending: { item: { ...q, prompt: "My proposed prompt" }, label: "New question" },
  });
  open("quizzes/" + quiz.id);
  fireEvent.click(
    within(screen.getByRole("region", { name: "Question 1" })).getByRole("button", {
      name: "Question actions",
    }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(
    within(screen.getByRole("region", { name: "Question 2" })).getByLabelText("Question prompt"),
  ).toHaveTextContent("My proposed prompt");
  click("Revert");
  expect(
    within(screen.getByRole("region", { name: "Question 1" })).getByLabelText("Question prompt"),
  ).toHaveTextContent(q.prompt);
});

it("returns to a student-safe sheet after printing the answer key", async () => {
  vi.useFakeTimers();
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  try {
    open("quizzes/search");
    click("Export");
    fireEvent.click(screen.getByRole("radio", { name: /Answer key PDF/ }));
    click("Prepare export");
    act(() => vi.advanceTimersByTime(1000));
    await act(async () => click("Print"));
    expect(print).toHaveBeenCalled();
    expect(screen.getByText("Answer key")).toBeInTheDocument();
    fireEvent(window, new Event("afterprint"));
    expect(screen.queryByText("Answer key")).toBeNull();
  } finally {
    print.mockRestore();
    vi.useRealTimers();
  }
});

it("prints and reveals a shared short-answer solution once per view", () => {
  const quiz = seedDocs.find((d) => d.kind === "quiz")!;
  const q = quiz.questions.find((item) => item.type === "shortAnswer")!;
  const solution = "One complete worked answer.";
  const doc = {
    ...quiz,
    id: "repeated-example",
    questions: [{ ...q, modelAnswer: solution, explanation: solution }],
  };
  render(
    <MemoryRouter>
      <Paper doc={doc} answers />
      <Student doc={doc} leave={() => {}} />
    </MemoryRouter>,
  );
  expect(screen.getAllByText(solution)).toHaveLength(1);
  fill("Your answer", "My response");
  click("Check answer");
  expect(screen.getAllByText(solution)).toHaveLength(2);
});

it("falls back for null composer ids and malformed nested view state", () => {
  const reload = open("quizzes/new?source=graphs");
  const key = Object.keys(sessionStorage).find((k) => k.endsWith(":ids"))!;
  sessionStorage.setItem(key, "null");
  reload();
  expect(sessionStorage.getItem(key)).toBe('["graphs"]');
  expect(
    validView(
      "outline",
      [{ id: "1", layout: "diagram", title: "x", notes: "", points: [null] }],
      undefined,
    ),
  ).toBe(false);
  expect(validView("customCounts", {}, undefined)).toBe(false);
  expect(validView("editedRows", [null], undefined)).toBe(false);
  expect(validView("filters", { kind: "all", query: 5 }, {})).toBe(false);
  expect(validView("presenting", { slide: 1, notes: false }, undefined)).toBe(false);
  expect(validView("scroll", { top: 5, left: null }, null)).toBe(false);
});

it.each(["midterm", "demand"])(
  "links a pending rewrite to its original in %s and restores readiness",
  (id) => {
    const doc = seedDocs.find((d) => d.id === id)!;
    const item =
      doc.kind === "exam"
        ? doc.sections[0]!.questions[0]!
        : doc.kind === "quiz"
          ? doc.questions[0]!
          : doc.slides[1]!;
    const name = doc.kind === "slides" ? "Slide 2" : "Question 1";
    const text = name + " has a rewrite waiting.";
    const link = text + " This shows the original.";
    setReview(id, item.id, { seen: [], pending: { item, label: "Reworded" } });
    const current = () => currentDoc(getWorkspace(), id)!;
    expect(current().status).toBe("draft");
    expect(outstanding(current())).toEqual([{ itemId: item.id, field: "rewrite", text }]);
    open({ exam: "exams", quiz: "quizzes", slides: "slides" }[doc.kind] + "/" + id);
    click("Draft");
    expect(screen.getByRole("menuitem", { name: text })).toBeVisible();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    click("Export");
    fireEvent.click(screen.getByRole("link", { name: link }));
    if (doc.kind === "exam") fireEvent.click(screen.getByRole("radio", { name: "Print preview" }));
    else click(doc.kind === "quiz" ? "Student preview" : "Present");
    fireEvent.click(screen.getByRole("link", { name: link }));
    click("Revert");
    expect(current().status).toBe("ready");
  },
);

it.each(["Cancel", "unmount"])("cancels printing on %s while fonts are loading", async (action) => {
  vi.useFakeTimers();
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  const previous = Object.getOwnPropertyDescriptor(document, "fonts");
  let done!: () => void;
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: new Promise<void>((resolve) => (done = resolve)) },
  });
  try {
    const view = open("quizzes/search")();
    click("Export");
    fireEvent.click(screen.getByRole("radio", { name: /Answer key PDF/ }));
    click("Prepare export");
    act(() => vi.advanceTimersByTime(1000));
    click("Print");
    if (action === "Cancel") click("Cancel");
    else view.unmount();
    await act(async () => done());
    expect(print).not.toHaveBeenCalled();
    expect(screen.queryByText("Answer key")).toBeNull();
  } finally {
    if (previous) Object.defineProperty(document, "fonts", previous);
    else Reflect.deleteProperty(document, "fonts");
    print.mockRestore();
    vi.useRealTimers();
  }
});
