import "../store/isolateTests";
import { expect, it } from "vitest";
import { render, fireEvent, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { ExamComposer } from "../exam/Composer";
import { ExamEditor } from "../exam/Editor";
import { SlidesComposer } from "../slides/Composer";
import { QuizComposer } from "../quiz/Composer";
import { seedDocs, seedSources } from "../data";
import { addDoc, addSource } from "../store";
import { sourceFor } from "../sources/uploads";
import { durationText } from "./format";
import { outlineText } from "./OutlineItem";

it.each([
  { kind: "exam", Composer: ExamComposer, suffix: " test" },
  { kind: "quiz", Composer: QuizComposer, suffix: " quiz" },
  { kind: "slides", Composer: SlidesComposer, suffix: "" },
])(
  "updates $kind details on source selection while preserving manual edits",
  ({ Composer, suffix }) => {
    render(
      <MemoryRouter initialEntries={["/?source=graphs&source=membrane"]}>
        <Composer />
      </MemoryRouter>,
    );
    const graph = seedSources.find((s) => s.id === "graphs")!;
    const membrane = seedSources.find((s) => s.id === "membrane")!;
    const title = screen.getByLabelText("Title");
    const course = screen.getByLabelText("Course code");
    expect(title).toHaveValue(graph.title + suffix);
    fireEvent.click(screen.getByRole("button", { name: "Remove " + graph.title }));
    expect(title).toHaveValue(membrane.title + suffix);
    expect(course).toHaveValue(membrane.courseCode);
    fireEvent.change(title, { target: { value: "My assessment" } });
    fireEvent.change(course, { target: { value: "GEN 2345" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove " + membrane.title }));
    expect(title).toHaveValue("My assessment");
    expect(course).toHaveValue("GEN 2345");
  },
);

it("gives uploaded material distinct titles and checks collisions across the workspace", () => {
  const source = sourceFor(
    { name: "MTH1204 Eigenvalues lecture.pdf", size: 100 },
    "",
    "Lecture notes",
  );
  addSource({ ...source, status: "ready" });
  addDoc({
    ...seedDocs[0]!,
    id: "title-collision",
    title: " eigenvalues QUIZ ",
    courseCode: "OTH 1234",
  });
  render(
    <MemoryRouter initialEntries={[`/?source=${source.id}`]}>
      <section aria-label="Exam">
        <ExamComposer />
      </section>
      <section aria-label="Quiz">
        <QuizComposer />
      </section>
      <section aria-label="Deck">
        <SlidesComposer />
      </section>
    </MemoryRouter>,
  );
  for (const [region, title] of [
    ["Exam", "Eigenvalues test"],
    ["Quiz", "Eigenvalues quiz (2)"],
    ["Deck", "Eigenvalues"],
  ]) {
    expect(
      within(screen.getByRole("region", { name: region })).getByLabelText("Title"),
    ).toHaveValue(title);
  }
});

it("starts all composers with a usable plan for a source with little material", () => {
  const source = seedSources.find((s) => s.id === "graphs")!;
  addSource({
    ...source,
    id: "limited-source",
    sections: source.sections.slice(0, 1),
    topics: [source.sections[0]!.heading],
  });
  render(
    <MemoryRouter initialEntries={["/?source=limited-source"]}>
      <section aria-label="Exam">
        <ExamComposer />
      </section>
      <section aria-label="Quiz">
        <QuizComposer />
      </section>
      <section aria-label="Slides">
        <SlidesComposer />
      </section>
    </MemoryRouter>,
  );
  const exam = within(screen.getByRole("region", { name: "Exam" }));
  expect(exam.getByRole("button", { name: /^Generate \d+ questions?$/ })).toBeEnabled();
  expect(exam.getByLabelText("Total marks")).not.toHaveValue(60);
  const quiz = within(screen.getByRole("region", { name: "Quiz" }));
  expect(quiz.getByRole("button", { name: /^Generate \d+ questions?$/ })).toBeEnabled();
  expect(quiz.getByText("Total questions")).not.toHaveTextContent("10");
  const slides = within(screen.getByRole("region", { name: "Slides" }));
  const count = slides.getByRole<HTMLInputElement>("spinbutton", { name: "Slide count" });
  expect(Number(count.value)).toBeLessThan(8);
  const draft = slides.getByRole("button", { name: /^Draft \d+ slides?$/ });
  expect(draft).toBeEnabled();
  fireEvent.click(draft);
  expect(slides.getByRole("heading", { name: "Edit outline" })).toBeInTheDocument();
  expect(slides.getByRole("button", { name: "Create slides" })).toBeEnabled();
});

it("updates all three action counts as the plan changes", () => {
  render(
    <MemoryRouter initialEntries={["/?source=graphs"]}>
      <ExamComposer />
      <QuizComposer />
      <SlidesComposer />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove section 2" }));
  fireEvent.change(screen.getByLabelText("Questions in section 1"), { target: { value: "2" } });
  expect(screen.getByRole("button", { name: "Generate 2 questions" })).toBeVisible();

  for (const label of ["Multiple choice", "True or false", "Fill in the blank", "Short answer"]) {
    const field = screen.getByRole("spinbutton", { name: label });
    fireEvent.change(field, {
      target: { value: label === "Multiple choice" ? "1" : "0" },
    });
    fireEvent.blur(field);
  }
  expect(screen.getByRole("button", { name: "Generate 1 question" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Increase Multiple choice" }));
  expect(screen.getAllByRole("button", { name: "Generate 2 questions" })).toHaveLength(2);

  const slides = screen.getByRole("spinbutton", { name: "Slide count" });
  fireEvent.change(slides, {
    target: { value: "6" },
  });
  fireEvent.blur(slides);
  expect(screen.getByRole("button", { name: "Draft 6 slides" })).toBeEnabled();
});

it("suggests a distinct final examination title and keeps a title the lecturer entered", () => {
  render(
    <MemoryRouter initialEntries={["/?source=graphs"]}>
      <ExamComposer />
    </MemoryRouter>,
  );
  const title = screen.getByLabelText("Title");
  const past = screen.getByLabelText("Past paper for structure (optional)");
  fireEvent.change(past, { target: { value: "past" } });
  expect(title).toHaveValue("Final examination (2)");
  expect(screen.getByLabelText("Duration (minutes)")).toHaveValue(180);
  expect(screen.getByLabelText("Total marks")).toHaveValue(100);
  fireEvent.change(title, { target: { value: "My final paper" } });
  fireEvent.change(past, { target: { value: "" } });
  fireEvent.change(past, { target: { value: "past" } });
  expect(title).toHaveValue("My final paper");
});
it("blocks ready for a short exam and links to marks from the menu and export", () => {
  render(
    <MemoryRouter initialEntries={["/exams/final"]}>
      <Routes>
        <Route path="/exams/:id" element={<ExamEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Draft");
  const menu = within(screen.getByRole("menu", { name: "Document status" }));
  expect(menu.getByRole("menuitem", { name: "Ready to export" })).toBeDisabled();
  fireEvent.click(menu.getByText("12 marks short of 100."));
  expect(screen.getByLabelText("Target marks")).toHaveFocus();
  click("Export");
  expect(screen.getByRole("button", { name: "Prepare export" })).toBeEnabled();
  fireEvent.click(screen.getByRole("link", { name: "12 marks short of 100." }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Target marks")).toHaveFocus();
});
it("shows hours and remaining minutes and strips maths markup from outline snippets", () => {
  expect([1, 45, 60, 61, 90, 180].map(durationText)).toEqual([
    "1 minute",
    "45 minutes",
    "1 hour",
    "1 hour 1 minute",
    "1 hour 30 minutes",
    "3 hours",
  ]);
  expect(outlineText("Find $\\lambda$ when $x\\geq 3$")).toBe("Find λ when x≥ 3");
});

it("lists the first three outstanding items and opens the marking scheme on the linked part", () => {
  render(
    <MemoryRouter initialEntries={["/exams/final"]}>
      <Routes>
        <Route path="/exams/:id" element={<ExamEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const question = within(screen.getByRole("region", { name: "Question 1 and tools" }));
  for (let i = 0; i < 2; i++) {
    fireEvent.click(question.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Part" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Draft" }));
  const menu = within(screen.getByRole("menu", { name: "Document status" }));
  expect(menu.getByText("+2 more")).toBeVisible();
  fireEvent.click(menu.getByText("Question 1 (c) needs marking points."));
  expect(screen.getByLabelText("Marking scheme")).toBeChecked();
  expect(document.activeElement).toHaveTextContent("Add point");
});
