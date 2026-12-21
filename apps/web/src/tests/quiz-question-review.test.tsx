import { QuizQuestionSchema, type PortableContent } from "@paperforge/shared";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { QuizContentView } from "../features/quiz/QuizContentView";
import { QuizQuestionReview } from "../features/quiz/QuizQuestionReview";

const DOCUMENT_ID = "6eef2381-52bd-49cf-9770-22c5966bc001";
const SEGMENT_ID = "6eef2381-52bd-49cf-9770-22c5966bc002";

function textParagraphs(...texts: string[]): PortableContent {
  return {
    blocks: texts.map((text) => ({
      type: "paragraph",
      inlines: [{ type: "text", text }],
    })),
  };
}

const COMMON_FIELDS = {
  id: "6eef2381-52bd-49cf-9770-22c5966bc003",
  marksHundredths: 100,
  sourceReferences: [{ documentId: DOCUMENT_ID, segmentId: SEGMENT_ID }],
  explanation: textParagraphs(
    "Stacks follow the last-in, first-out principle.",
    "This behavior is described in the selected excerpt.",
  ),
};

describe("Module 2 quiz question review", () => {
  it("displays the question number, readable type, cognitive level, difficulty and fractional marks", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "trueFalse",
      prompt: textParagraphs("A stack follows last-in, first-out ordering."),
      correctAnswer: true,
      cognitiveLevel: "analyze",
      difficulty: "medium",
      marksHundredths: 125,
    });

    render(<QuizQuestionReview question={question} questionNumber={3} />);

    expect(
      screen.getByRole("heading", {
        level: 3,
        name: "Question 3 — True/False",
      }),
    ).toBeVisible();

    expect(screen.getByText("Cognitive level: Analyze")).toBeVisible();
    expect(screen.getByText("Difficulty: Medium")).toBeVisible();
    expect(screen.getByText("Marks: 1.25")).toBeVisible();

    expect(screen.getByText("Correct answer").parentElement).toHaveTextContent(
      "Correct answer True",
    );
    expect(screen.getByText("Explanation")).toBeVisible();
    expect(screen.getByRole("list", { name: "Source references" })).toBeVisible();
  });

  it("omits unavailable cognitive level and difficulty while preserving whole marks", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "trueFalse",
      prompt: textParagraphs("A stack is a data structure."),
      correctAnswer: true,
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    expect(screen.getByRole("heading", { name: "Question 1 — True/False" })).toBeVisible();
    expect(screen.getByText("Marks: 1")).toBeVisible();
    expect(screen.queryByText(/^Cognitive level:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Difficulty:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined/i)).not.toBeInTheDocument();
  });

  it("displays a cognitive level independently of difficulty", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "trueFalse",
      prompt: textParagraphs("A stack is a data structure."),
      correctAnswer: true,
      cognitiveLevel: "apply",
    });

    render(<QuizQuestionReview question={question} questionNumber={2} />);

    expect(screen.getByText("Cognitive level: Apply")).toBeVisible();
    expect(screen.queryByText(/^Difficulty:/i)).not.toBeInTheDocument();
  });

  it("displays difficulty independently of cognitive level", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "trueFalse",
      prompt: textParagraphs("A stack is a data structure."),
      correctAnswer: true,
      difficulty: "hard",
    });

    render(<QuizQuestionReview question={question} questionNumber={2} />);

    expect(screen.getByText("Difficulty: Hard")).toBeVisible();
    expect(screen.queryByText(/^Cognitive level:/i)).not.toBeInTheDocument();
  });

  it("displays every paragraph of a backend-shaped MCQ, its correct option, explanation and citation", () => {
    const correctOptionId = "6eef2381-52bd-49cf-9770-22c5966bc004";

    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "mcq",
      prompt: textParagraphs(
        "Which word follows the phrase?",
        "A stack is a last-in, first-out data structure.",
      ),
      options: [
        {
          id: correctOptionId,
          content: textParagraphs("stack", "A data structure"),
        },
        {
          id: "6eef2381-52bd-49cf-9770-22c5966bc005",
          content: textParagraphs("queue"),
        },
      ],
      correctOptionId,
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    expect(screen.getByRole("heading", { name: "Question 1 — Multiple choice" })).toBeVisible();

    expect(screen.getByText("Which word follows the phrase?")).toBeVisible();
    expect(screen.getByText("A stack is a last-in, first-out data structure.")).toBeVisible();
    expect(screen.getByText("A data structure")).toBeVisible();

    const correctOption = screen.getByText("stack", { exact: true }).closest("li");

    expect(correctOption).toHaveTextContent("Correct answer");
    expect(screen.getByText("queue").closest("li")).not.toHaveTextContent("Correct answer");

    expect(screen.getByText("Stacks follow the last-in, first-out principle.")).toBeVisible();
    expect(screen.getByText("This behavior is described in the selected excerpt.")).toBeVisible();

    const citations = within(screen.getByRole("list", { name: "Source references" }));

    expect(citations.getByText(`Document ID: ${DOCUMENT_ID}`)).toBeVisible();
    expect(citations.getByText(`Segment ID: ${SEGMENT_ID}`)).toBeVisible();
  });

  it("displays both paragraphs of a True/False question and preserves a false answer", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "trueFalse",
      prompt: textParagraphs(
        "A stack follows first-in, first-out ordering.",
        "The selected material describes stack behavior.",
      ),
      correctAnswer: false,
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    expect(screen.getByRole("heading", { name: "Question 1 — True/False" })).toBeVisible();

    expect(screen.getByText("A stack follows first-in, first-out ordering.")).toBeVisible();
    expect(screen.getByText("The selected material describes stack behavior.")).toBeVisible();
    expect(screen.getByText("Correct answer").parentElement).toHaveTextContent(
      "Correct answer False",
    );
  });

  it("displays fill-in-the-blank context, both sides of the blank and accepted answers", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "fillInBlank",
      context: textParagraphs(
        "Review the following instructional excerpt.",
        "Stacks are used to store items in a last-in, first-out order.",
      ),
      blankSentence: {
        before: [
          { type: "text", text: "A stack uses " },
          { type: "text", text: "the " },
        ],
        after: [{ type: "text", text: " principle." }],
      },
      acceptedAnswers: ["last-in, first-out", "LIFO"],
      matchingPolicy: {
        caseSensitive: false,
        trimWhitespace: true,
      },
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    expect(screen.getByRole("heading", { name: "Question 1 — Fill-in-the-blank" })).toBeVisible();

    expect(screen.getByText("Review the following instructional excerpt.")).toBeVisible();
    expect(
      screen.getByText("Stacks are used to store items in a last-in, first-out order."),
    ).toBeVisible();

    expect(screen.getByText("[blank]").parentElement).toHaveTextContent(
      "A stack uses the [blank] principle.",
    );

    expect(screen.getByText("Accepted answers").parentElement).toHaveTextContent(
      "Accepted answers last-in, first-out, LIFO",
    );
  });

  it("displays a multi-paragraph model answer and its optional guidance", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "shortAnswer",
      prompt: textParagraphs(
        "Summarize the excerpt in one sentence.",
        "Stacks are commonly used to manage function calls.",
      ),
      answer: {
        mode: "modelAnswer",
        modelAnswer: textParagraphs(
          "Stacks manage function calls.",
          "They also support returning from nested calls.",
        ),
        guidance: textParagraphs(
          "Credit an accurate summary.",
          "Mention the ordering principle if relevant.",
        ),
      },
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    expect(screen.getByRole("heading", { name: "Question 1 — Short answer" })).toBeVisible();

    expect(screen.getByText("Model answer")).toBeVisible();
    expect(screen.getByText("Stacks manage function calls.")).toBeVisible();
    expect(screen.getByText("They also support returning from nested calls.")).toBeVisible();

    expect(screen.getByText("Guidance")).toBeVisible();
    expect(screen.getByText("Credit an accurate summary.")).toBeVisible();
    expect(screen.getByText("Mention the ordering principle if relevant.")).toBeVisible();
  });

  it("preserves exact answers and hides the citation section when references are empty", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "shortAnswer",
      prompt: textParagraphs("Name a last-in, first-out data structure."),
      answer: {
        mode: "exact",
        acceptedAnswers: ["stack", "LIFO stack"],
        matchingPolicy: {
          caseSensitive: false,
          trimWhitespace: true,
        },
      },
      sourceReferences: [],
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    expect(screen.getByText("Accepted answers").parentElement).toHaveTextContent(
      "Accepted answers stack, LIFO stack",
    );
    expect(screen.queryByText("Guidance")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Source references" })).not.toBeInTheDocument();
  });

  it("displays a document-only source reference without inventing a segment ID", () => {
    const question = QuizQuestionSchema.parse({
      ...COMMON_FIELDS,
      kind: "trueFalse",
      prompt: textParagraphs("A stack is a data structure."),
      correctAnswer: true,
      sourceReferences: [{ documentId: DOCUMENT_ID }],
    });

    render(<QuizQuestionReview question={question} questionNumber={1} />);

    const citations = within(screen.getByRole("list", { name: "Source references" }));

    expect(citations.getByText(`Document ID: ${DOCUMENT_ID}`)).toBeVisible();
    expect(citations.queryByText(/segment id/i)).not.toBeInTheDocument();
  });

  it("renders HTML-like source text as literal text", () => {
    const text = '<img src="example.png" onerror="alert(1)">';

    const { container } = render(<QuizContentView content={textParagraphs(text)} />);

    expect(screen.getByText(text)).toBeVisible();
    expect(container.querySelector("img")).toBeNull();
  });

  it("preserves text marks, native lists and explicitly labeled LaTeX", () => {
    const content: PortableContent = {
      blocks: [
        {
          type: "paragraph",
          inlines: [
            { type: "text", text: "Bold text", marks: ["bold"] },
            { type: "text", text: " " },
            { type: "text", text: "Italic text", marks: ["italic"] },
            { type: "inlineMath", latex: "x+1" },
          ],
        },
        {
          type: "orderedList",
          items: [{ inlines: [{ type: "text", text: "First item" }] }],
        },
        {
          type: "blockMath",
          latex: "x^2",
        },
      ],
    };

    render(<QuizContentView content={content} />);

    expect(screen.getByText("Bold text").tagName).toBe("STRONG");
    expect(screen.getByText("Italic text").tagName).toBe("EM");
    expect(screen.getByRole("listitem")).toHaveTextContent("First item");
    expect(screen.getByText("[LaTeX: x+1]")).toBeVisible();
    expect(screen.getByText("[LaTeX: x^2]")).toBeVisible();
  });
});
