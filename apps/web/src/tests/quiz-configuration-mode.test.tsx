import { QuizGenerationConfigSchema, SourceDocumentSchema } from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QuizGenerationForm } from "../features/quiz/QuizGenerationForm";
import { QuizPage } from "../features/quiz/QuizPage";

const DOCUMENT_ID = "6eef2381-52bd-49cf-9770-22c5966be001";
const SEGMENT_ID = "6eef2381-52bd-49cf-9770-22c5966be002";
const DEMO_DOCUMENT_ID = "7c1dfad0-3b62-4d89-9d7c-5c82c0886d21";

const source = SourceDocumentSchema.parse({
  id: DOCUMENT_ID,
  fileName: "instructional-notes.pdf",
  format: "pdf",
  status: "ready",
  segments: [
    {
      id: SEGMENT_ID,
      text: "Plants convert light energy into chemical energy.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
  ],
  warnings: [],
});

const MISSING_SOURCE_ERROR =
  "Quiz generation configuration requires at least one instructional source reference";

function mockSourceRequests() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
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

    if (url === `/api/v1/sources/${DOCUMENT_ID}`) {
      return Response.json({ source });
    }

    throw new Error("Unexpected API request");
  });
}

function getForm() {
  return within(screen.getByRole("form", { name: "Quiz configuration" }));
}

function fillBasicSettings() {
  const form = getForm();

  fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
    target: { value: "Biology practice" },
  });

  fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
    target: { value: "2" },
  });
}

function validateSettings() {
  fireEvent.click(getForm().getByRole("button", { name: "Validate settings" }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Module 2 quiz configuration modes", () => {
  it("defaults to demo mode and generates with the synthetic source", () => {
    const fetcher = mockSourceRequests();
    const onGenerateMockQuiz = vi.fn();

    render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

    const form = getForm();

    expect(form.getByRole("radio", { name: "Demo mode" })).toBeChecked();
    expect(form.getByRole("radio", { name: "Real-source mode" })).not.toBeChecked();
    expect(screen.queryByRole("region", { name: "Source library" })).toBeNull();

    fillBasicSettings();
    validateSettings();

    fireEvent.click(form.getByRole("button", { name: "Generate mock quiz" }));

    expect(onGenerateMockQuiz).toHaveBeenCalledOnce();
    expect(onGenerateMockQuiz).toHaveBeenCalledWith({
      title: "Biology practice",
      questionCounts: { mcq: 2 },
      sourceReferences: [{ documentId: DEMO_DOCUMENT_ID }],
    });

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires real references and validates a selected saved document", async () => {
    const fetcher = mockSourceRequests();
    const onGenerateMockQuiz = vi.fn();

    render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

    const form = getForm();

    fillBasicSettings();
    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));
    validateSettings();

    expect(form.getByText(MISSING_SOURCE_ERROR)).toBeVisible();
    expect(form.queryByRole("button", { name: "Generate mock quiz" })).toBeNull();

    const safeParse = vi.spyOn(QuizGenerationConfigSchema, "safeParse");

    fireEvent.click(await form.findByRole("button", { name: "Open instructional-notes.pdf" }));

    fireEvent.click(await form.findByRole("checkbox", { name: "Select the whole source" }));

    expect(form.queryByText(MISSING_SOURCE_ERROR)).not.toBeInTheDocument();

    validateSettings();

    expect(safeParse).toHaveBeenLastCalledWith({
      title: "Biology practice",
      questionCounts: { mcq: 2 },
      sourceReferences: [{ documentId: DOCUMENT_ID }],
    });

    expect(form.getByText("Real-source settings are valid.")).toBeVisible();
    expect(
      form.getByText(/Generate a deterministic quiz draft from saved native instructional text/i),
    ).toBeVisible();
    expect(form.queryByRole("button", { name: "Generate mock quiz" })).toBeNull();
    expect(onGenerateMockQuiz).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("validates an individual segment and invalidates the result after removal", async () => {
    mockSourceRequests();

    render(<QuizGenerationForm />);

    const form = getForm();

    fillBasicSettings();
    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));
    validateSettings();

    const safeParse = vi.spyOn(QuizGenerationConfigSchema, "safeParse");

    fireEvent.click(await form.findByRole("button", { name: "Open instructional-notes.pdf" }));

    await form.findByRole("checkbox", { name: "Select the whole source" });

    fireEvent.click(form.getByText("Choose individual segments"));
    fireEvent.click(form.getByLabelText(/Segment 1.*Plants convert light energy/));

    validateSettings();

    expect(safeParse).toHaveBeenLastCalledWith({
      title: "Biology practice",
      questionCounts: { mcq: 2 },
      sourceReferences: [
        {
          documentId: DOCUMENT_ID,
          segmentId: SEGMENT_ID,
        },
      ],
    });

    expect(form.getByText("Real-source settings are valid.")).toBeVisible();

    const selected = within(
      form.getByRole("region", { name: "Selected instructional references" }),
    );

    fireEvent.click(
      selected.getByRole("button", {
        name: `Remove instructional-notes.pdf, Segment ${SEGMENT_ID}`,
      }),
    );

    expect(form.queryByText("Real-source settings are valid.")).not.toBeInTheDocument();

    validateSettings();

    expect(form.getByText(MISSING_SOURCE_ERROR)).toBeVisible();
  });

  it("preserves educator settings and requires revalidation when switching back to demo", async () => {
    mockSourceRequests();

    const onGenerateMockQuiz = vi.fn();

    render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

    const form = getForm();

    fillBasicSettings();

    fireEvent.click(form.getByRole("checkbox", { name: "remember" }));

    validateSettings();

    expect(form.getByRole("button", { name: "Generate mock quiz" })).toBeEnabled();

    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));

    expect(form.queryByText("Quiz settings are valid.")).not.toBeInTheDocument();

    fireEvent.click(await form.findByRole("button", { name: "Open instructional-notes.pdf" }));

    fireEvent.click(await form.findByRole("checkbox", { name: "Select the whole source" }));

    validateSettings();

    expect(form.getByText("Real-source settings are valid.")).toBeVisible();

    fireEvent.click(form.getByRole("radio", { name: "Demo mode" }));

    expect(form.getByRole("textbox", { name: "Quiz title" })).toHaveValue("Biology practice");
    expect(form.getByRole("textbox", { name: "Multiple choice" })).toHaveValue("2");
    expect(form.getByRole("checkbox", { name: "remember" })).toBeChecked();
    expect(form.queryByText("Real-source settings are valid.")).not.toBeInTheDocument();

    const generate = form.getByRole("button", { name: "Generate mock quiz" });

    expect(generate).toBeDisabled();

    validateSettings();
    fireEvent.click(generate);

    expect(onGenerateMockQuiz).toHaveBeenCalledOnce();
    expect(onGenerateMockQuiz).toHaveBeenCalledWith({
      title: "Biology practice",
      questionCounts: { mcq: 2 },
      cognitiveLevels: ["remember"],
      sourceReferences: [{ documentId: DEMO_DOCUMENT_ID }],
    });
  });

  it("preserves selected real-source references across mode switches but requires revalidation", async () => {
    mockSourceRequests();

    const onGenerateMockQuiz = vi.fn();

    render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

    const form = getForm();

    fillBasicSettings();

    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));

    fireEvent.click(await form.findByRole("button", { name: "Open instructional-notes.pdf" }));

    fireEvent.click(await form.findByRole("checkbox", { name: "Select the whole source" }));

    validateSettings();

    expect(form.getByText("Real-source settings are valid.")).toBeVisible();

    fireEvent.click(form.getByRole("radio", { name: "Demo mode" }));

    expect(form.queryByText("Real-source settings are valid.")).not.toBeInTheDocument();

    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));

    expect(form.getByRole("radio", { name: "Real-source mode" })).toBeChecked();
    expect(form.queryByText("Real-source settings are valid.")).not.toBeInTheDocument();
    expect(form.queryByRole("button", { name: "Generate mock quiz" })).toBeNull();

    const selected = within(
      form.getByRole("region", { name: "Selected instructional references" }),
    );

    expect(selected.getByText(DOCUMENT_ID)).toBeVisible();
    expect(selected.getByText("Whole document")).toBeVisible();

    fireEvent.click(await form.findByRole("button", { name: "Open instructional-notes.pdf" }));

    expect(await form.findByRole("checkbox", { name: "Select the whole source" })).toBeChecked();

    validateSettings();

    expect(form.getByText("Real-source settings are valid.")).toBeVisible();
    expect(form.queryByRole("button", { name: "Generate mock quiz" })).toBeNull();
    expect(onGenerateMockQuiz).not.toHaveBeenCalled();
  });

  it("clears the previous mock review on a mode change and preserves the sample review", async () => {
    mockSourceRequests();

    render(
      <MemoryRouter initialEntries={["/quiz"]}>
        <QuizPage />
      </MemoryRouter>,
    );

    const form = getForm();

    fillBasicSettings();
    validateSettings();

    fireEvent.click(form.getByRole("button", { name: "Generate mock quiz" }));

    expect(screen.getByRole("region", { name: "Mock quiz: Biology practice" })).toBeVisible();

    fireEvent.click(form.getByRole("radio", { name: "Real-source mode" }));

    expect(
      screen.queryByRole("region", { name: "Mock quiz: Biology practice" }),
    ).not.toBeInTheDocument();

    fireEvent.click(await form.findByRole("button", { name: "Open instructional-notes.pdf" }));

    fireEvent.click(await form.findByRole("checkbox", { name: "Select the whole source" }));

    validateSettings();

    expect(form.getByText("Real-source settings are valid.")).toBeVisible();
    expect(form.queryByRole("button", { name: "Generate mock quiz" })).toBeNull();
    expect(screen.queryByRole("region", { name: /^Mock quiz:/ })).toBeNull();

    expect(
      screen.getByRole("heading", { name: "Sample Quiz: Introduction to Biology" }),
    ).toBeVisible();

    expect(screen.getByText("Number of questions: 5")).toBeVisible();
  });
});
