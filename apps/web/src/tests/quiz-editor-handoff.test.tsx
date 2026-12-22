import {
  AssessmentSchema,
  QuizAssessmentSchema,
  SourceDocumentSchema,
  type Assessment,
  type QuizAssessment,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppRouter } from "../app/router";

const SOURCE_ID = "10000000-0000-4000-8000-000000000001";
const SEG_1_ID = "10000000-0000-4000-8000-000000000002";
const QUIZ_ID = "20000000-0000-4000-8000-000000000001";
const Q_MCQ_ID = "20000000-0000-4000-8000-000000000011";
const Q_TF_ID = "20000000-0000-4000-8000-000000000012";
const Q_BLANK_ID = "20000000-0000-4000-8000-000000000013";
const Q_EXACT_ID = "20000000-0000-4000-8000-000000000014";
const Q_MODEL_ID = "20000000-0000-4000-8000-000000000015";
const OPT_A_ID = "20000000-0000-4000-8000-000000000021";
const OPT_B_ID = "20000000-0000-4000-8000-000000000022";

const source = SourceDocumentSchema.parse({
  id: SOURCE_ID,
  fileName: "lecture-algorithms.pdf",
  format: "pdf",
  status: "ready",
  segments: [
    {
      id: SEG_1_ID,
      text: "Binary search divides a sorted array in half at each comparison step.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
  ],
  warnings: [],
});

const reference = { documentId: SOURCE_ID, segmentId: SEG_1_ID };

function paragraph(text: string) {
  return { blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, text }] }] };
}

function makeGeneratedQuiz(): QuizAssessment {
  return QuizAssessmentSchema.parse({
    id: QUIZ_ID,
    kind: "quiz",
    title: "[Deterministic mock] Algorithms Check",
    sourceReferences: [reference],
    questions: [
      {
        id: Q_MCQ_ID,
        kind: "mcq",
        marksHundredths: 125,
        cognitiveLevel: "remember",
        difficulty: "medium",
        prompt: paragraph("Which property is required for binary search?"),
        sourceReferences: [reference],
        options: [
          { id: OPT_A_ID, content: paragraph("Sorted array") },
          { id: OPT_B_ID, content: paragraph("Linked list") },
        ],
        correctOptionId: OPT_A_ID,
        explanation: paragraph("Binary search requires sorted random-access data."),
      },
      {
        id: Q_TF_ID,
        kind: "trueFalse",
        marksHundredths: 125,
        cognitiveLevel: "understand",
        difficulty: "medium",
        prompt: paragraph("Binary search halves the search interval at each step."),
        sourceReferences: [reference],
        correctAnswer: true,
        explanation: paragraph("Each comparison discards half of the remaining range."),
      },
      {
        id: Q_BLANK_ID,
        kind: "fillInBlank",
        marksHundredths: 125,
        cognitiveLevel: "remember",
        difficulty: "medium",
        context: paragraph("Binary search operates on ordered collections."),
        blankSentence: {
          before: [{ type: "text", text: "Binary search divides a " }],
          after: [{ type: "text", text: " array in half." }],
        },
        sourceReferences: [reference],
        acceptedAnswers: ["sorted"],
        matchingPolicy: { caseSensitive: false, trimWhitespace: true },
        explanation: paragraph("The input array must be sorted."),
      },
      {
        id: Q_EXACT_ID,
        kind: "shortAnswer",
        marksHundredths: 125,
        cognitiveLevel: "understand",
        difficulty: "medium",
        prompt: paragraph("Name the comparison step reduction factor."),
        sourceReferences: [reference],
        answer: {
          mode: "exact",
          acceptedAnswers: ["half"],
          matchingPolicy: { caseSensitive: false, trimWhitespace: true },
        },
        explanation: paragraph("The interval is reduced by half."),
      },
      {
        id: Q_MODEL_ID,
        kind: "shortAnswer",
        marksHundredths: 125,
        cognitiveLevel: "apply",
        difficulty: "medium",
        prompt: paragraph("Summarize why binary search is faster than linear scan."),
        sourceReferences: [reference],
        answer: {
          mode: "modelAnswer",
          modelAnswer: paragraph("Eliminating half the elements yields logarithmic time."),
          guidance: paragraph("Credit mention of halving and logarithmic complexity."),
        },
        explanation: paragraph("Halving yields O(log n) worst-case comparisons."),
      },
    ],
  });
}

function installBackend(options: { failGenerationPersistence?: boolean } = {}) {
  const store = new Map<string, Assessment>();
  let generateCalls = 0;

  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url === "/api/v1/sources") {
      return Response.json({
        sources: [
          {
            id: source.id,
            fileName: source.fileName,
            format: source.format,
            status: source.status,
            segmentCount: source.segments.length,
            warningCount: 0,
            retainedVisualCount: 0,
            unresolvedVisualCount: 0,
          },
        ],
      });
    }
    if (url === `/api/v1/sources/${SOURCE_ID}`) {
      return Response.json({ source });
    }
    if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
    if (url === "/api/v1/quizzes/generate" && method === "POST") {
      generateCalls += 1;
      if (options.failGenerationPersistence) {
        return Response.json(
          {
            error: {
              code: "INTERNAL_ERROR",
              message: "The generated quiz could not be saved.",
            },
          },
          { status: 500 },
        );
      }
      const quiz = makeGeneratedQuiz();
      store.set(quiz.id.toLowerCase(), quiz);
      return Response.json(quiz);
    }
    if (url === "/api/v1/assessments" && method === "GET") {
      return Response.json(
        [...store.values()].map((item) => ({
          id: item.id,
          title: item.title,
          kind: item.kind,
          course: null,
          subject: null,
          createdAt: null,
          updatedAt: null,
          totalMarks: 6.25,
          questionCount: item.kind === "quiz" ? item.questions.length : item.sections.length,
        })),
      );
    }
    if (url.startsWith("/api/v1/assessments/")) {
      const remainder = url.slice("/api/v1/assessments/".length);
      if (remainder.endsWith("/preview") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { assessment: Assessment; view: string };
        return Response.json({ html: `<p>${body.view}: ${body.assessment.title}</p>` });
      }
      if (remainder.endsWith("/export/moodle-xml/preflight") && method === "GET") {
        return Response.json({
          warnings: [
            {
              questionId: Q_BLANK_ID,
              message: "Fractional marks export with visible blank.",
              blocking: false,
            },
          ],
        });
      }
      const id = remainder.toLowerCase();
      if (method === "GET") {
        const found = store.get(id);
        if (!found) {
          return Response.json(
            { error: { code: "NOT_FOUND", message: "Assessment not found." } },
            { status: 404 },
          );
        }
        return Response.json(found);
      }
      if (method === "PUT") {
        const parsed = AssessmentSchema.parse(JSON.parse(String(init?.body)));
        store.set(parsed.id.toLowerCase(), parsed);
        return Response.json(parsed);
      }
    }

    throw new Error(`Unexpected fetch ${method} ${url}`);
  });

  return { store, fetchMock, getGenerateCalls: () => generateCalls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Module 2 -> Module 3 quiz handoff and unified editor integration (INT-006 / INT-007)", () => {
  it("generates a persisted 4-type fractional-mark quiz, hands off to /editor/<id> without duplication, edits/reorders/saves, reloads, previews A4, and reopens from the draft picker", async () => {
    const { store, getGenerateCalls } = installBackend();

    const firstMount = render(
      <MemoryRouter initialEntries={["/quiz"]}>
        <AppRouter />
      </MemoryRouter>,
    );

    expect(screen.queryByText(/under development/i)).toBeNull();
    const form = within(screen.getByRole("form", { name: "Quiz configuration" }));

    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));
    fireEvent.click(await form.findByRole("button", { name: "Open lecture-algorithms.pdf" }));
    fireEvent.click(await form.findByRole("checkbox", { name: "Select the whole source" }));

    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Algorithms Check" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "1" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "True/False" }), {
      target: { value: "1" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Fill-in-the-blank" }), {
      target: { value: "1" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Short answer" }), {
      target: { value: "2" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Default marks per question (optional)" }), {
      target: { value: "1.25" },
    });
    fireEvent.change(form.getByRole("combobox", { name: "Target difficulty (optional)" }), {
      target: { value: "medium" },
    });

    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));
    fireEvent.click(form.getByRole("button", { name: "Generate source-based quiz" }));

    const reviewRegion = await screen.findByRole("region", {
      name: "Source-based quiz: [Deterministic mock] Algorithms Check",
    });
    expect(within(reviewRegion).getByText("Saved to local storage")).toBeVisible();
    expect(within(reviewRegion).getByText("Total marks: 6.25")).toBeVisible();

    const handoffLink = within(reviewRegion).getByRole("link", {
      name: "Open in Assessment Editor",
    });
    expect(handoffLink).toHaveAttribute("href", `/editor/${QUIZ_ID}`);

    // Navigate directly to Module 3 editor -> opens exact persisted quiz without creating duplicates
    fireEvent.click(handoffLink);
    const titleInput = await screen.findByLabelText("Assessment title");
    expect(titleInput).toHaveValue("[Deterministic mock] Algorithms Check");
    expect(screen.getByText("6.25 marks")).toBeVisible();
    expect(store.size).toBe(1);
    expect(getGenerateCalls()).toBe(1);

    // Edit title, reorder Q1 down, save, and verify IDs/citations/fractional marks preserved
    fireEvent.change(titleInput, { target: { value: "Algorithms Check — Edited" } });
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");

    const persisted = store.get(QUIZ_ID);
    expect(persisted?.kind).toBe("quiz");
    if (persisted?.kind === "quiz") {
      expect(persisted.id).toBe(QUIZ_ID);
      expect(persisted.sourceReferences).toEqual([reference]);
      expect(persisted.questions.map((q) => q.id)).toEqual([
        Q_TF_ID,
        Q_MCQ_ID,
        Q_BLANK_ID,
        Q_EXACT_ID,
        Q_MODEL_ID,
      ]);
      expect(persisted.questions.every((q) => q.marksHundredths === 125)).toBe(true);
    }

    // A4 preview renders the saved quiz
    fireEvent.click(screen.getByRole("button", { name: "A4 Print Preview" }));
    expect(await screen.findByTitle("A4 preview")).toHaveAttribute(
      "srcdoc",
      "<p>questionPaper: Algorithms Check — Edited</p>",
    );

    // Moodle XML preflight shows non-blocking warning and allows Download XML
    fireEvent.click(screen.getByRole("button", { name: "Moodle XML" }));
    expect(await screen.findByText(/Fractional marks export with visible blank/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Download XML" })).toBeEnabled();

    // Direct page reload at /editor/<quizId> loads updated title
    firstMount.unmount();
    const reloadMount = render(
      <MemoryRouter initialEntries={[`/editor/${QUIZ_ID}`]}>
        <AppRouter />
      </MemoryRouter>,
    );
    expect(await screen.findByDisplayValue("Algorithms Check — Edited")).toBeVisible();

    // Reopening from the /editor draft picker shows the quiz with no duplicates
    fireEvent.click(screen.getByRole("link", { name: /all drafts/i }));
    const pickerLink = await screen.findByRole("link", { name: /Algorithms Check — Edited/ });
    expect(pickerLink).toHaveAttribute("href", `/editor/${QUIZ_ID}`);
    expect(store.size).toBe(1);
    reloadMount.unmount();
  });

  it("handles persistence failure cleanly without displaying an unsaved quiz or editor handoff link", async () => {
    installBackend({ failGenerationPersistence: true });

    render(
      <MemoryRouter initialEntries={["/quiz"]}>
        <AppRouter />
      </MemoryRouter>,
    );

    const form = within(screen.getByRole("form", { name: "Quiz configuration" }));
    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));
    fireEvent.click(await form.findByRole("button", { name: "Open lecture-algorithms.pdf" }));
    fireEvent.click(await form.findByRole("checkbox", { name: "Select the whole source" }));
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Algorithms Check" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "1" },
    });
    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));
    fireEvent.click(form.getByRole("button", { name: "Generate source-based quiz" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The generated quiz could not be saved.",
    );
    expect(screen.queryByRole("link", { name: /open in assessment editor/i })).toBeNull();
    expect(screen.queryByRole("region", { name: /^Source-based quiz:/ })).toBeNull();
  });
});
