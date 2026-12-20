import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, it, expect, vi } from "vitest";
import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentSchema,
  PortableContentSchema,
  type Assessment,
  type ExamAssessment,
  type QuizAssessment,
  type PortableContent,
} from "@paperforge/shared";
import { edit, outline, newQuestion, newSection, newQuiz, newGroup, content, id } from "./model";
import { ContentEditor } from "./ContentEditor";
import { EditorPage } from "./EditorPage";

afterEach(() => vi.restoreAllMocks());
function examDraft(): ExamAssessment {
  const leaf = {
    ...newQuestion(),
    prompt: content("Find x"),
    sourceReferences: [{ documentId: id() }],
    blueprintSlotId: id(),
    marking: {
      mode: "descriptive" as const,
      modelAnswer: content("x = 4"),
      guidance: content("Show steps"),
    },
  };
  return {
    kind: "exam",
    id: id(),
    sourceReferences: [],
    title: "Midterm",
    blueprintId: id(),
    sections: [
      {
        ...newSection(),
        items: [
          {
            ...newGroup(),
            children: [{ ...newGroup(), children: [{ ...leaf, id: id(), blueprintSlotId: id() }] }],
          },
          leaf,
        ],
      },
    ],
  };
}
function quizDraft(): QuizAssessment {
  const base = {
    ...newQuiz("trueFalse"),
    prompt: content("Is this true?"),
    explanation: content("Because"),
    kind: "trueFalse" as const,
    correctAnswer: true,
  };
  return {
    kind: "quiz",
    id: id(),
    sourceReferences: [],
    title: "Warm up",
    questions: [base, { ...base, id: id(), prompt: content("Second"), correctAnswer: false }],
  };
}
it("preserves references, keys and slot identities when moving between levels", () => {
  const original = examDraft();
  const leaf = original.sections[0]!.items[1]!;
  expect(outline(original).map((r) => r.label)).toEqual(["Section A", "1", "(a)", "(i)", "2"]);
  const nested = edit(original, leaf.id, "indent");
  expect(outline(nested).at(-1)).toMatchObject({ label: "(b)", node: leaf });
  expect(edit(nested, leaf.id, "outdent")).toEqual(original);
  const deep = edit(nested, leaf.id, "indent");
  expect(outline(deep).at(-1)).toMatchObject({ label: "(ii)", node: leaf });
  expect(edit(deep, leaf.id, "indent")).toEqual(deep);
  expect(AssessmentSchema.parse(deep)).toEqual(deep);
  expect(original.sections[0]!.items).toHaveLength(2);
});
it("reorders sections and quiz answers without mutating the original", () => {
  const a = examDraft();
  a.sections.push(examDraft().sections[0]!);
  const section = a.sections[1]!;
  expect(outline(edit(a, section.id, "up"))[0]).toMatchObject({
    label: "Section A",
    node: section,
  });
  const quiz = quizDraft();
  expect(outline(edit(quiz, quiz.questions[0]!.id, "down"))[1]).toMatchObject({
    label: "Q2",
    node: quiz.questions[0],
  });
});
it("edits PortableContent losslessly and renders invalid TeX as inert text", () => {
  const rich: PortableContent = {
    blocks: [
      {
        type: "paragraph",
        inlines: [
          { type: "text", text: " Original ", marks: ["bold", "italic"] },
          { type: "inlineMath", latex: "x^2" },
        ],
      },
      { type: "blockMath", latex: "\\bad{<script>" },
      { type: "orderedList", items: [{ inlines: [{ type: "text", text: "number" }] }] },
      { type: "unorderedList", items: [{ inlines: [{ type: "text", text: "bullet" }] }] },
    ],
  };
  let result = rich;
  function Harness() {
    const [value, set] = useState(rich);
    return (
      <ContentEditor
        label="Test"
        value={value}
        onChange={(v) => {
          result = v;
          set(v);
        }}
      />
    );
  }
  const { container } = render(<Harness />);
  expect(container.querySelector(".katex")).toBeTruthy();
  expect(container.querySelector("script")).toBeNull();
  expect(screen.getByText(/Invalid LaTeX/)).toBeInTheDocument();
  const input = screen.getByLabelText("Test text 1");
  fireEvent.change(input, { target: { value: "Changed" } });
  expect(result).not.toEqual(rich);
  fireEvent.change(input, { target: { value: " Original " } });
  expect(PortableContentSchema.parse(result)).toEqual(rich);
});
function open(draft: Assessment, picker = false) {
  let stored = draft;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (path, options) => {
    if (String(path).endsWith("/assessments"))
      return Response.json([
        {
          id: draft.id,
          kind: draft.kind,
          title: draft.title,
          createdAt: null,
          updatedAt: null,
          course: null,
          subject: null,
          totalMarks: 2,
          questionCount: 2,
        },
      ]);
    if (String(path).endsWith("/preview"))
      return Response.json({ html: "<p>" + JSON.parse(String(options?.body)).view + "</p>" });
    if (String(path).endsWith("/preflight"))
      return Response.json({ warnings: [{ blocking: true, message: "Review answers" }] });
    if (options?.method === "PUT")
      stored = AssessmentSchema.parse(JSON.parse(String(options.body)));
    return Response.json(stored);
  });
  render(
    <MemoryRouter initialEntries={[picker ? "/editor" : "/editor/" + draft.id]}>
      <Routes>
        <Route path="/editor" element={<EditorPage />} />
        <Route path="/editor/:assessmentId" element={<EditorPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return { fetch, read: () => stored };
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
it("opens an exam directly, edits guidance, previews both views and saves", async () => {
  const exam = examDraft();
  const { fetch, read } = open(exam);
  await screen.findByDisplayValue("Midterm");
  click("Answers & Marking Scheme");
  fireEvent.change(screen.getByLabelText("Marking guidance text 1"), {
    target: { value: "Check steps" },
  });
  expect(screen.getByRole("button", { name: "PDF Question Paper" })).toBeDisabled();
  click("A4 Print Preview");
  expect(await screen.findByTitle("A4 preview")).toHaveAttribute("srcdoc", "<p>questionPaper</p>");
  click("Marking Scheme");
  await waitFor(() =>
    expect(screen.getByTitle("A4 preview")).toHaveAttribute("srcdoc", "<p>markingScheme</p>"),
  );
  click("Save");
  await screen.findByText("Saved");
  expect(JSON.stringify(read())).toContain("Check steps");
  const mutations = fetch.mock.calls.filter(
    ([, request]) => request?.method === "POST" || request?.method === "PUT",
  );
  expect(mutations.length).toBeGreaterThan(0);
  for (const [, request] of mutations) {
    expect(new Headers(request?.headers).get(ASSESSMENT_INTENT_HEADER)).toBe(
      ASSESSMENT_INTENT_VALUE,
    );
  }
  expect(
    fetch.mock.calls.every(
      ([path, o]) => String(path).startsWith("/api/v1/assessments/") && o?.redirect === "error",
    ),
  ).toBe(true);
});
it("filters drafts and links to the selected quiz", async () => {
  const quiz = quizDraft();
  open(quiz, true);
  await screen.findByText("Warm up");
  click("Exams");
  expect(screen.queryByText("Warm up")).toBeNull();
  click("Quizzes");
  expect(screen.getByRole("link", { name: /Warm up/ })).toHaveAttribute(
    "href",
    "/editor/" + quiz.id,
  );
});
it("edits, reorders and saves a quiz with the original answer and shows preflight", async () => {
  const quiz = quizDraft();
  const { read } = open(quiz);
  const prompt = await screen.findByLabelText("Prompt text 1");
  fireEvent.change(prompt, { target: { value: "" } });
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.change(prompt, { target: { value: "Edited" } });
  click("Move down");
  expect(screen.getByLabelText("Prompt text 1")).toHaveValue("Edited");
  click("Save");
  await screen.findByText("Saved");
  expect(read()).toMatchObject({
    questions: [quiz.questions[1], { ...quiz.questions[0], prompt: content("Edited") }],
  });
  click("Moodle XML");
  expect(await screen.findByText(/Review answers/)).toBeInTheDocument();
  expect(screen.queryByText("Download XML")).toBeNull();
});

it("finds a hidden nested model answer, keeps save and preview available, and enables PDF after repair", async () => {
  const exam = examDraft();
  const group = exam.sections[0]!.items[0]!;
  if (group.kind !== "group" || group.children[0]?.kind !== "group")
    throw new Error("Expected nested question group");
  const leaf = group.children[0].children[0]!;
  leaf.marking = {
    ...leaf.marking,
    modelAnswer: { blocks: [{ type: "blockMath", latex: "\\bad{" }] },
  };
  const { fetch, read } = open(exam);
  const warning = "Section A, question 1(a)(i) · Model answer";
  await screen.findByRole("button", { name: warning });
  expect(screen.queryByLabelText("Model answer block LaTeX")).toBeNull();
  expect(screen.getByRole("button", { name: "PDF Question Paper" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "PDF Marking Scheme" })).toBeDisabled();

  fireEvent.change(screen.getByLabelText("Assessment title"), { target: { value: "Updated" } });
  click("Save");
  await screen.findByText("Saved");
  expect(JSON.stringify(read())).toContain("bad{");
  click("A4 Print Preview");
  expect(await screen.findByTitle("A4 preview")).toBeInTheDocument();
  click(warning);
  expect(screen.getByRole("button", { name: "Answers & Marking Scheme" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const input = screen.getByLabelText("Model answer block LaTeX");
  expect(input).toHaveValue("\\bad{");
  fireEvent.change(input, { target: { value: "x^2=4" } });
  expect(screen.queryByRole("button", { name: warning })).toBeNull();
  expect(screen.getByRole("button", { name: "PDF Question Paper" })).toBeDisabled();
  click("Save");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "PDF Question Paper" })).toBeEnabled(),
  );
  expect(screen.getByRole("button", { name: "PDF Marking Scheme" })).toBeEnabled();
  expect(fetch.mock.calls.some(([path]) => String(path).includes("/export/"))).toBe(false);
});

it("locates an unsupported macro in a quiz explanation and re-enables exports after repair", async () => {
  const quiz = quizDraft();
  const latex = "\\def\\link{\\href{https://example.invalid/}{x}}\\html@mathml{\\link}{y}";
  quiz.questions[1]!.explanation = {
    blocks: [{ type: "orderedList", items: [{ inlines: [{ type: "inlineMath", latex }] }] }],
  };
  open(quiz);
  const warning = "Q2 · Explanation";
  await screen.findByRole("button", { name: warning });
  expect(screen.getByRole("button", { name: "Moodle XML" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "PDF Question Paper" })).toBeDisabled();
  click(warning);
  const input = screen.getByLabelText("Explanation item 1 inline LaTeX 1");
  expect(input).toHaveValue(latex);
  expect(screen.getByText("Invalid LaTeX — " + latex)).toBeInTheDocument();
  expect(document.querySelector('a[href="https://example.invalid/"]')).toBeNull();
  fireEvent.change(input, { target: { value: "\\textcolor{#cc0000}{x^2}" } });
  click("Save");
  await waitFor(() => expect(screen.getByRole("button", { name: "Moodle XML" })).toBeEnabled());
  expect(screen.getByRole("button", { name: "PDF Question Paper" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: warning })).toBeNull();
  click("Moodle XML");
  expect(await screen.findByText(/Review answers/)).toBeInTheDocument();
});
