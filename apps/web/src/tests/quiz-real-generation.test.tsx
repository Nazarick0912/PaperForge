import {
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  SourceDocumentSchema,
} from "@paperforge/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as quizApi from "../features/quiz/quiz-api";
import { QuizPage } from "../features/quiz/QuizPage";

const ENDPOINT = "/api/v1/quizzes/generate";
const DOCUMENT_ID = "6eef2381-52bd-49cf-9770-22c5966be001";
const SEGMENT_ID = "6eef2381-52bd-49cf-9770-22c5966be002";

const reference = {
  documentId: DOCUMENT_ID,
  segmentId: SEGMENT_ID,
};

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

function textContent(...texts: string[]) {
  return {
    blocks: texts.map((text) => ({
      type: "paragraph" as const,
      inlines: [{ type: "text" as const, text }],
    })),
  };
}

function draft(title = "Biology practice") {
  return QuizAssessmentSchema.parse({
    id: "6eef2381-52bd-49cf-9770-22c5966be003",
    kind: "quiz",
    title: `[Deterministic mock] ${title}`,
    sourceReferences: [reference],
    questions: [
      {
        id: "6eef2381-52bd-49cf-9770-22c5966be004",
        kind: "mcq",
        prompt: textContent("Which energy is converted in the passage?", source.segments[0]!.text),
        marksHundredths: 100,
        sourceReferences: [reference],
        options: [
          {
            id: "6eef2381-52bd-49cf-9770-22c5966be005",
            content: textContent("Light energy"),
          },
          {
            id: "6eef2381-52bd-49cf-9770-22c5966be006",
            content: textContent("Sound energy"),
          },
        ],
        correctOptionId: "6eef2381-52bd-49cf-9770-22c5966be005",
        explanation: textContent("The selected passage describes light energy conversion."),
      },
    ],
  });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;

  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

function mockRequests(document = source) {
  const health = vi
    .fn<() => Response>()
    .mockImplementation(() => Response.json({ data: { status: "ok" } }));
  const generate = vi.fn<(init?: RequestInit) => Promise<Response>>();
  const request = vi.spyOn(quizApi, "requestQuizGeneration");

  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (url === "/api/v1/health") return health();
    if (url === "/api/v1/sources") {
      return Response.json({
        sources: [
          {
            id: document.id,
            fileName: document.fileName,
            format: document.format,
            status: document.status,
            segmentCount: document.segments.length,
            warningCount: 0,
            retainedVisualCount: 0,
            unresolvedVisualCount: 0,
          },
        ],
      });
    }

    if (url === `/api/v1/sources/${document.id}`) {
      return Response.json({ source: document });
    }

    if (url === ENDPOINT) {
      return generate(init);
    }

    throw new Error("Unexpected API request");
  });

  async function settle(
    index: number,
    pending: ReturnType<typeof deferredResponse>,
    response: Response,
  ) {
    const call = request.mock.results[index];

    if (call?.type !== "return") {
      throw new Error("Expected a generation request.");
    }

    await act(async () => {
      pending.resolve(response);
      await Promise.allSettled([call.value]);
    });
  }

  return { generate, fetcher, health, settle };
}

function getForm() {
  return within(screen.getByRole("form", { name: "Quiz configuration" }));
}

function generateButton() {
  return getForm().getByRole("button", {
    name: "Generate source-based quiz",
  });
}

function validate() {
  fireEvent.click(
    getForm().getByRole("button", {
      name: "Validate settings",
    }),
  );
}

function renderPage() {
  const view = render(
    <MemoryRouter initialEntries={["/quiz"]}>
      <QuizPage />
    </MemoryRouter>,
  );

  fireEvent.change(getForm().getByRole("textbox", { name: "Quiz title" }), {
    target: { value: "Biology practice" },
  });

  fireEvent.change(getForm().getByRole("textbox", { name: "Multiple choice" }), {
    target: { value: "1" },
  });

  return view;
}

async function chooseSource() {
  fireEvent.click(
    getForm().getByRole("radio", {
      name: "Real-source mode",
    }),
  );

  fireEvent.click(
    await getForm().findByRole("button", {
      name: "Open instructional-notes.pdf",
    }),
  );

  fireEvent.click(
    await getForm().findByRole("checkbox", {
      name: "Select the whole source",
    }),
  );
}

function reviewName(title = "Biology practice") {
  return `Source-based quiz: [Deterministic mock] ${title}`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Module 2 real-source quiz generation", () => {
  it("preserves the offline demo with no HTTP requests during generation", async () => {
    const { fetcher } = mockRequests();

    renderPage();
    expect(await screen.findByText("Offline deterministic")).toBeVisible();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/health"]);
    fetcher.mockClear();

    validate();
    fireEvent.click(
      getForm().getByRole("button", {
        name: "Generate mock quiz",
      }),
    );

    expect(screen.getByRole("region", { name: "Mock quiz: Biology practice" })).toBeVisible();
    expect(screen.queryByRole("link", { name: /open in assessment editor/i })).toBeNull();
    expect(screen.queryByText(/under development/i)).toBeNull();

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("blocks generation when the provider check fails and discloses the configured model after retry", async () => {
    const { generate, health } = mockRequests();
    health.mockImplementationOnce(() => Response.json({}, { status: 503 }));
    generate.mockResolvedValue(Response.json({ ...draft(), title: "Biology practice" }));
    renderPage();

    await chooseSource();
    validate();
    expect(
      await screen.findByText("PaperForge could not check which generator is configured."),
    ).toBeVisible();
    expect(generateButton()).toBeDisabled();
    fireEvent.click(generateButton());
    expect(generate).not.toHaveBeenCalled();

    health.mockImplementation(() =>
      Response.json({
        data: { status: "ok", ai: { provider: "openai-compatible", modelId: "lab/teacher" } },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry generator check" }));
    expect(await screen.findByText("lab/teacher")).toBeVisible();
    expect(
      screen.getByText(
        "PaperForge sends the selected source text to your configured AI server (lab/teacher). Check the questions before you use them.",
      ),
    ).toBeVisible();
    expect(screen.queryByText("Offline deterministic")).not.toBeInTheDocument();
    expect(getForm().getByText("Difficulty is advisory.")).toBeVisible();
    expect(
      getForm().queryByText(/Current deterministic questions use fixed templates/),
    ).not.toBeInTheDocument();
    fireEvent.click(generateButton());
    expect(await screen.findByText(/AI generated draft/)).toBeVisible();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(new Headers(generate.mock.calls[0]![0]?.headers).get("X-PaperForge-Generator")).toBe(
      "openai-compatible",
    );
    expect(health).toHaveBeenCalledTimes(2);
  });

  it("requires validation, posts selected references once, and reviews the returned quiz", async () => {
    const pending = deferredResponse();
    const { generate, settle } = mockRequests();

    generate.mockReturnValue(pending.promise);

    renderPage();

    fireEvent.click(
      getForm().getByRole("radio", {
        name: "Real-source mode",
      }),
    );

    validate();

    expect(generateButton()).toBeDisabled();

    fireEvent.click(
      await getForm().findByRole("button", {
        name: "Open instructional-notes.pdf",
      }),
    );

    await getForm().findByRole("checkbox", {
      name: "Select the whole source",
    });

    fireEvent.click(getForm().getByText("Choose individual segments"));
    fireEvent.click(getForm().getByLabelText(/Segment 1.*Plants convert light energy/));

    expect(generateButton()).toBeDisabled();

    validate();

    fireEvent.click(generateButton());
    fireEvent.click(generateButton());

    expect(generate).toHaveBeenCalledTimes(1);

    const init = generate.mock.calls[0]![0];

    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");

    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");

    expect(new Headers(init?.headers).get("X-PaperForge-Intent")).toBe("quiz-generation");
    expect(new Headers(init?.headers).get("X-PaperForge-Generator")).toBe("mock");

    expect(QuizGenerationConfigSchema.parse(JSON.parse(String(init?.body)))).toEqual({
      title: "Biology practice",
      questionCounts: { mcq: 1 },
      sourceReferences: [reference],
    });

    expect(generateButton()).toBeDisabled();
    expect(screen.getByText("Generating source-based quiz…")).toBeVisible();

    await settle(0, pending, Response.json(draft()));

    const review = within(
      screen.getByRole("region", {
        name: reviewName(),
      }),
    );

    expect(review.getByText(/Deterministic backend draft/)).toBeVisible();
    expect(review.getByText("Saved to local storage")).toBeVisible();
    expect(review.getByRole("link", { name: "Open in Assessment Editor" })).toHaveAttribute(
      "href",
      `/editor/${draft().id}`,
    );
    expect(review.getByText("Which energy is converted in the passage?")).toBeVisible();
    expect(review.getByText("Document ID: " + DOCUMENT_ID)).toBeVisible();
    expect(review.getByText("Segment ID: " + SEGMENT_ID)).toBeVisible();
    expect(review.getByText("Correct answer")).toBeVisible();

    expect(generateButton()).toBeEnabled();

    expect(
      screen.getByRole("heading", {
        name: "Sample Quiz: Introduction to Biology",
      }),
    ).toBeVisible();
  });

  it("preserves difficulty and fractional marks across modes and submits canonical values", async () => {
    const { generate } = mockRequests();
    const original = draft();
    const configuredQuiz = QuizAssessmentSchema.parse({
      ...original,
      questions: [
        {
          ...original.questions[0]!,
          difficulty: "medium",
          marksHundredths: 250,
          cognitiveLevel: "remember",
        },
      ],
    });
    generate.mockResolvedValue(Response.json(configuredQuiz));

    renderPage();

    fireEvent.change(getForm().getByRole("combobox", { name: "Target difficulty (optional)" }), {
      target: { value: "medium" },
    });
    fireEvent.change(
      getForm().getByRole("textbox", { name: "Default marks per question (optional)" }),
      { target: { value: "2.5" } },
    );

    await chooseSource();
    const form = getForm();
    const marks = form.getByRole("textbox", { name: "Default marks per question (optional)" });

    expect(form.getByRole("combobox", { name: "Target difficulty (optional)" })).toHaveValue(
      "medium",
    );
    expect(marks).toHaveValue("2.5");

    fireEvent.click(form.getByRole("checkbox", { name: "remember" }));
    validate();
    expect(generateButton()).toBeEnabled();

    fireEvent.change(marks, { target: { value: "0" } });
    validate();
    expect(marks).toBeInvalid();
    expect(generateButton()).toBeDisabled();
    fireEvent.click(generateButton());
    expect(generate).not.toHaveBeenCalled();

    fireEvent.change(marks, { target: { value: "2.5" } });
    validate();
    fireEvent.click(generateButton());

    const reviewRegion = await screen.findByRole("region", { name: reviewName() });

    expect(reviewRegion).toBeVisible();

    const review = within(reviewRegion);

    expect(review.getByText("Number of questions: 1")).toBeVisible();
    expect(review.getByText("Total marks: 2.5")).toBeVisible();

    expect(review.getByRole("heading", { name: "Question 1 — Multiple choice" })).toBeVisible();

    expect(review.getByText("Cognitive level: Remember")).toBeVisible();
    expect(review.getByText("Difficulty: Medium")).toBeVisible();
    expect(review.getByText("Marks: 2.5")).toBeVisible();
    expect(review.getByText("Explanation")).toBeVisible();
    expect(review.getByRole("list", { name: "Source references" })).toBeVisible();
    expect(generate).toHaveBeenCalledOnce();
    expect(
      QuizGenerationConfigSchema.parse(JSON.parse(String(generate.mock.calls[0]![0]?.body))),
    ).toEqual({
      title: "Biology practice",
      sourceReferences: [{ documentId: DOCUMENT_ID }],
      questionCounts: { mcq: 1 },
      cognitiveLevels: ["remember"],
      targetDifficulty: "medium",
      defaultMarksHundredths: 250,
    });

    fireEvent.change(form.getByRole("combobox", { name: "Target difficulty (optional)" }), {
      target: { value: "hard" },
    });
    expect(generateButton()).toBeDisabled();
    expect(screen.queryByRole("region", { name: reviewName() })).toBeNull();
  });

  it("guides the educator after HTTP 422 and recovers with a smaller selection", async () => {
    const largeSource = SourceDocumentSchema.parse({
      ...source,
      segments: [
        ...source.segments,
        ...Array.from({ length: 32 }, (_, index) => ({
          ...source.segments[0]!,
          id: `6eef2381-52bd-49cf-9770-22c5966be${100 + index}`,
        })),
      ],
    });

    const { generate } = mockRequests(largeSource);

    generate
      .mockResolvedValueOnce(
        Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message: "Select at most 32 segments and 24,000 UTF-16 code units.",
            },
          },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(Response.json(draft()));

    renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    const alert = await screen.findByRole("alert");

    expect(alert).toHaveTextContent("32 segments");
    expect(alert).toHaveTextContent("choose fewer individual native-text segments");

    fireEvent.click(
      getForm().getByRole("checkbox", {
        name: "Select the whole source",
      }),
    );

    fireEvent.click(getForm().getByText("Choose individual segments"));

    fireEvent.click(getForm().getByLabelText(/^Segment 1\b.*Plants convert light energy/));

    expect(generateButton()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();

    validate();
    fireEvent.click(generateButton());

    expect(
      await screen.findByRole("region", {
        name: reviewName(),
      }),
    ).toBeVisible();

    expect(JSON.parse(String(generate.mock.calls[1]![0]?.body))).toMatchObject({
      sourceReferences: [reference],
    });
  });

  it("shows standardized HTTP errors and allows retry with unchanged settings", async () => {
    const { generate } = mockRequests();

    generate
      .mockResolvedValueOnce(
        Response.json(
          {
            error: {
              code: "INTERNAL_ERROR",
              message: "Quiz generation failed.",
            },
          },
          { status: 500 },
        ),
      )
      .mockResolvedValueOnce(Response.json(draft()));

    renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("Quiz generation failed.");

    expect(generateButton()).toBeEnabled();

    fireEvent.click(generateButton());

    expect(
      await screen.findByRole("region", {
        name: reviewName(),
      }),
    ).toBeVisible();

    expect(generate).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    {
      body: { kind: "quiz" },
      message: "The backend response did not match the expected contract.",
    },
    {
      body: {
        ...draft(),
        questions: [
          {
            ...draft().questions[0]!,
            marksHundredths: 200,
          },
        ],
      },
      message: "The returned quiz does not match the validated settings.",
    },
  ])("rejects an invalid or nonconforming assessment", async ({ body, message }) => {
    const { generate } = mockRequests();

    generate.mockResolvedValue(Response.json(body));

    renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(message);

    expect(screen.queryByRole("region", { name: /^Source-based quiz:/ })).toBeNull();
  });

  it.each([
    "title",
    "count",
    "cognitive level",
    "difficulty",
    "default marks",
    "source removal",
    "mode",
  ])("invalidates and cancels pending generation after changing %s", async (change) => {
    const pending = deferredResponse();
    const { generate, settle } = mockRequests();

    generate.mockReturnValue(pending.promise);

    renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    switch (change) {
      case "title":
        fireEvent.change(getForm().getByRole("textbox", { name: "Quiz title" }), {
          target: { value: "Updated quiz" },
        });
        break;

      case "count":
        fireEvent.change(getForm().getByRole("textbox", { name: "Multiple choice" }), {
          target: { value: "2" },
        });
        break;

      case "cognitive level":
        fireEvent.click(
          getForm().getByRole("checkbox", {
            name: "remember",
          }),
        );
        break;

      case "difficulty":
        fireEvent.change(
          getForm().getByRole("combobox", { name: "Target difficulty (optional)" }),
          {
            target: { value: "hard" },
          },
        );
        break;

      case "default marks":
        fireEvent.change(
          getForm().getByRole("textbox", { name: "Default marks per question (optional)" }),
          { target: { value: "2.5" } },
        );
        break;

      case "source removal":
        fireEvent.click(
          getForm().getByRole("button", {
            name: "Remove instructional-notes.pdf, Whole document",
          }),
        );
        break;

      case "mode":
        fireEvent.click(
          getForm().getByRole("radio", {
            name: "Demo mode",
          }),
        );

        expect(
          getForm().queryByRole("button", {
            name: "Generate source-based quiz",
          }),
        ).toBeNull();

        fireEvent.click(
          getForm().getByRole("radio", {
            name: "Real-source mode",
          }),
        );
        break;
    }

    expect(generate.mock.calls[0]![0]?.signal?.aborted).toBe(true);
    expect(generateButton()).toBeDisabled();
    expect(screen.queryByText("Generating source-based quiz…")).toBeNull();

    await settle(0, pending, Response.json(draft()));

    expect(screen.queryByRole("region", { name: /^Source-based quiz:/ })).toBeNull();

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores an older result after a newer request succeeds", async () => {
    const first = deferredResponse();
    const second = deferredResponse();

    const { generate, settle } = mockRequests();

    generate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    fireEvent.change(getForm().getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Updated quiz" },
    });

    validate();

    fireEvent.click(generateButton());

    expect(generate.mock.calls[0]![0]?.signal?.aborted).toBe(true);

    await settle(1, second, Response.json(draft("Updated quiz")));

    expect(
      screen.getByRole("region", {
        name: reviewName("Updated quiz"),
      }),
    ).toBeVisible();

    await settle(0, first, Response.json(draft()));

    expect(
      screen.getByRole("region", {
        name: reviewName("Updated quiz"),
      }),
    ).toBeVisible();

    expect(
      screen.queryByRole("region", {
        name: reviewName(),
      }),
    ).toBeNull();
  });

  it("allows explicit cancellation and retry without editing validated settings", async () => {
    const pending = deferredResponse();
    const { generate, settle } = mockRequests();

    generate.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json(draft()));

    renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    fireEvent.click(
      getForm().getByRole("button", {
        name: "Cancel generation",
      }),
    );

    expect(generate.mock.calls[0]![0]?.signal?.aborted).toBe(true);
    expect(screen.getByText("Quiz generation cancelled.")).toBeVisible();
    expect(generateButton()).toBeEnabled();

    await settle(0, pending, Response.json(draft()));

    expect(screen.queryByRole("region", { name: /^Source-based quiz:/ })).toBeNull();

    fireEvent.click(generateButton());

    expect(
      await screen.findByRole("region", {
        name: reviewName(),
      }),
    ).toBeVisible();
  });

  it("aborts pending generation on unmount", async () => {
    const pending = deferredResponse();
    const { generate, settle } = mockRequests();

    generate.mockReturnValue(pending.promise);

    const view = renderPage();

    await chooseSource();
    validate();

    fireEvent.click(generateButton());

    view.unmount();

    expect(generate.mock.calls[0]![0]?.signal?.aborted).toBe(true);

    await settle(0, pending, Response.json(draft()));

    expect(screen.queryByRole("region", { name: /^Source-based quiz:/ })).toBeNull();
  });
});
