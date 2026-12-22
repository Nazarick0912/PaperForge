import {
  ExamAssessmentSchema,
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  SourceDocumentSchema,
  type ConfirmedExamBlueprintRecord,
  type ConfirmedExamBlueprintSummary,
  type ExamAssessment,
  type GeneratedExamAssessmentSummary,
  type SourceDocument,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExamPage } from "../features/exam/ExamPage";

const PAST_PAPER_ID = "10000000-0000-4000-8000-000000000301";
const PAST_SEG_ID = "10000000-0000-4000-8000-000000000302";
const LECTURE_ID = "10000000-0000-4000-8000-000000000303";
const LECTURE_SEG_ID = "10000000-0000-4000-8000-000000000304";
const UNUSABLE_ID = "10000000-0000-4000-8000-000000000305";

const DRAFT_ID = "20000000-0000-4000-8000-000000000301";
const CONFIRMED_BP_ID = "30000000-0000-4000-8000-000000000301";
const SEC_A = "20000000-0000-4000-8000-000000000302";
const Q1 = "20000000-0000-4000-8000-000000000303";
const Q2 = "20000000-0000-4000-8000-000000000304";

const ASSESSMENT_ID = "40000000-0000-4000-8000-000000000301";
const ASSESSMENT_SEC_ID = "40000000-0000-4000-8000-000000000302";
const ASSESSMENT_Q1_ID = "40000000-0000-4000-8000-000000000303";
const ASSESSMENT_Q2_ID = "40000000-0000-4000-8000-000000000304";
const CRITERION_ID = "40000000-0000-4000-8000-000000000305";

function makePastPaper(): SourceDocument {
  return SourceDocumentSchema.parse({
    id: PAST_PAPER_ID,
    fileName: "algorithms-past-paper-2025.pdf",
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: PAST_SEG_ID,
        text: "SECTION A — Answer all questions. Q1 (7.5 marks). Q2 (12.5 marks).",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [],
  });
}

function makeLectureNotes(): SourceDocument {
  return SourceDocumentSchema.parse({
    id: LECTURE_ID,
    fileName: "week-04-dynamic-programming.pdf",
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: LECTURE_SEG_ID,
        text: "Dynamic programming solves optimization problems with overlapping subproblems and optimal substructure.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [],
  });
}

function makeConfirmedRecord(): ConfirmedExamBlueprintRecord {
  const candidate = ExamBlueprintCandidateSchema.parse({
    id: DRAFT_ID,
    title: "Algorithms Final Examination",
    structuralSourceReferences: [{ documentId: PAST_PAPER_ID }],
    sections: [
      {
        id: SEC_A,
        title: "Section A",
        instructions: "Answer all questions.",
        answeringPolicy: { mode: "all" },
        items: [
          { id: Q1, kind: "question", marksHundredths: 750, cognitiveLevel: "understand" },
          { id: Q2, kind: "question", marksHundredths: 1250, cognitiveLevel: "analyze" },
        ],
      },
    ],
    extractionIssues: [],
  });
  const blueprint = ExamBlueprintSchema.parse({
    id: CONFIRMED_BP_ID,
    title: "Algorithms Final Examination",
    structuralSourceReferences: [{ documentId: PAST_PAPER_ID }],
    sections: [
      {
        id: SEC_A,
        title: "Section A",
        instructions: "Answer all questions.",
        answeringPolicy: { mode: "all" },
        items: [
          { id: Q1, kind: "question", marksHundredths: 750, cognitiveLevel: "understand" },
          { id: Q2, kind: "question", marksHundredths: 1250, cognitiveLevel: "analyze" },
        ],
      },
    ],
  });
  return {
    blueprintId: CONFIRMED_BP_ID,
    draftId: DRAFT_ID,
    draftRevision: 2,
    sourceDocumentId: PAST_PAPER_ID,
    sourceFileName: "algorithms-past-paper-2025.pdf",
    originalCandidateId: DRAFT_ID,
    blueprint,
    originalCandidate: candidate,
    reviewDecisionsSnapshot: [],
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    confirmedAt: "2026-12-20T03:00:00.000Z",
  };
}

function makeConfirmedSummary(): ConfirmedExamBlueprintSummary {
  return {
    blueprintId: CONFIRMED_BP_ID,
    draftId: DRAFT_ID,
    draftRevision: 2,
    sourceDocumentId: PAST_PAPER_ID,
    sourceFileName: "algorithms-past-paper-2025.pdf",
    originalCandidateId: DRAFT_ID,
    title: "Algorithms Final Examination",
    sectionCount: 1,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    confirmedAt: "2026-12-20T03:00:00.000Z",
  };
}

function makeGeneratedAssessment(): ExamAssessment {
  return ExamAssessmentSchema.parse({
    id: ASSESSMENT_ID,
    kind: "exam",
    title: "[Deterministic mock] Algorithms Final Examination",
    blueprintId: CONFIRMED_BP_ID,
    sourceReferences: [{ documentId: LECTURE_ID, segmentId: LECTURE_SEG_ID }],
    sections: [
      {
        id: ASSESSMENT_SEC_ID,
        blueprintSectionId: SEC_A,
        title: "Section A",
        instructions: {
          blocks: [
            { type: "paragraph", inlines: [{ type: "text", text: "Answer all questions." }] },
          ],
        },
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: ASSESSMENT_Q1_ID,
            kind: "question",
            blueprintSlotId: Q1,
            marksHundredths: 750,
            cognitiveLevel: "understand",
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [
                    {
                      type: "text",
                      text: "Summarize the key points in the selected passage beginning “Dynamic programming solves optimization problems…”.",
                    },
                  ],
                },
              ],
            },
            sourceReferences: [{ documentId: LECTURE_ID, segmentId: LECTURE_SEG_ID }],
            marking: {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [
                      {
                        type: "text",
                        text: "Dynamic programming solves optimization problems with overlapping subproblems and optimal substructure.",
                      },
                    ],
                  },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [
                      { type: "text", text: "Award up to 7.5 marks for accurate summary." },
                    ],
                  },
                ],
              },
            },
          },
          {
            id: ASSESSMENT_Q2_ID,
            kind: "question",
            blueprintSlotId: Q2,
            marksHundredths: 1250,
            cognitiveLevel: "analyze",
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [
                    {
                      type: "text",
                      text: "Analyze optimal substructure in the selected dynamic programming passage.",
                    },
                  ],
                },
              ],
            },
            sourceReferences: [{ documentId: LECTURE_ID, segmentId: LECTURE_SEG_ID }],
            marking: {
              mode: "criteria",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [
                      {
                        type: "text",
                        text: "Dynamic programming solves optimization problems with overlapping subproblems and optimal substructure.",
                      },
                    ],
                  },
                ],
              },
              criteria: [
                {
                  id: CRITERION_ID,
                  description: {
                    blocks: [
                      {
                        type: "paragraph",
                        inlines: [
                          { type: "text", text: "Identifies overlapping subproblems accurately." },
                        ],
                      },
                    ],
                  },
                  marksHundredths: 1250,
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

function makeGeneratedSummary(): GeneratedExamAssessmentSummary {
  return {
    assessmentId: ASSESSMENT_ID,
    blueprintId: CONFIRMED_BP_ID,
    title: "[Deterministic mock] Algorithms Final Examination",
    isMockGenerated: true,
    sectionCount: 1,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    instructionalSourceCount: 1,
  };
}

describe("ExamPage — PF-06.4B Confirmed Blueprint & Examination Generation Integration", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces structural source separation, handles cancellation and failure without losing selection, generates and inspects an offline mock exam draft, and links to Module 3 handoff", async () => {
    const pastPaper = makePastPaper();
    const lecture = makeLectureNotes();
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    const assessment = makeGeneratedAssessment();
    const summary = makeGeneratedSummary();

    let generateCalls = 0;
    let persistedAssessments: GeneratedExamAssessmentSummary[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/sources") {
        return Response.json({
          sources: [
            {
              id: PAST_PAPER_ID,
              fileName: pastPaper.fileName,
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
            {
              id: LECTURE_ID,
              fileName: lecture.fileName,
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
            {
              id: UNUSABLE_ID,
              fileName: "scanned-blank.pdf",
              format: "pdf",
              status: "unusable",
              segmentCount: 0,
              warningCount: 1,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
          ],
        });
      }
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) {
        return Response.json({ source: pastPaper });
      }
      if (url === `/api/v1/sources/${LECTURE_ID}`) {
        return Response.json({ source: lecture });
      }
      if (url === "/api/v1/exams/blueprint-drafts") {
        return Response.json({ drafts: [] });
      }
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${CONFIRMED_BP_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") {
        return Response.json({ assessments: persistedAssessments });
      }
      if (url === `/api/v1/exams/assessments/${ASSESSMENT_ID}`) {
        return Response.json({
          assessment,
          summary,
          confirmation: confirmedSummary,
        });
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        generateCalls += 1;
        // Call 1: hang until cancelled
        if (generateCalls === 1) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        // Call 2: fail with 422
        if (generateCalls === 2) {
          return Response.json(
            {
              error: {
                code: "HTTP_ERROR",
                message: "Simulated generation validation failure.",
              },
            },
            { status: 422 },
          );
        }
        // Call 3: succeed
        persistedAssessments = [summary];
        return Response.json(
          {
            mode: "mock",
            deduplicated: false,
            assessment,
            summary,
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${CONFIRMED_BP_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: /Generate examination draft \(offline mock\)/i }),
    ).toBeVisible();

    // Structural past paper and unusable source MUST be disabled for instructional selection
    const pastPaperCheckbox = await screen.findByLabelText(
      `Select instructional source ${pastPaper.fileName}`,
    );
    const unusableCheckbox = screen.getByLabelText("Select instructional source scanned-blank.pdf");
    const lectureCheckbox = screen.getByLabelText(
      `Select instructional source ${lecture.fileName}`,
    );
    expect(pastPaperCheckbox).toBeDisabled();
    expect(unusableCheckbox).toBeDisabled();
    expect(lectureCheckbox).toBeEnabled();

    const generateButton = screen.getByRole("button", {
      name: /generate examination draft \(offline mock\)/i,
    });
    expect(generateButton).toBeDisabled();

    // Select instructional document
    fireEvent.click(lectureCheckbox);
    expect(generateButton).toBeEnabled();

    // 1. Initiate generation and cancel -> preserves selection and shows truthful cancellation notice
    fireEvent.click(generateButton);
    expect(
      await screen.findByText(/Generating examination draft from confirmed blueprint/i),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /cancel generation/i }));
    expect(await screen.findByText(/Examination generation was cancelled/i)).toBeVisible();
    expect(lectureCheckbox).toBeChecked();

    // 2. Retry and encounter backend error -> shows error and preserves selection
    fireEvent.click(generateButton);
    expect(await screen.findByText(/Simulated generation validation failure/i)).toBeVisible();
    expect(lectureCheckbox).toBeChecked();

    // 3. Final attempt succeeds -> displays generated draft with explicit mock notice, marks, marking scheme, and Module 3 handoff
    fireEvent.click(generateButton);
    expect(await screen.findByText(/Deterministic offline mock output/i)).toBeVisible();
    expect(screen.getByRole("heading", { name: assessment.title })).toBeVisible();
    expect(screen.getAllByText(/Required: 20 marks/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Award up to 7\.5 marks for accurate summary/i)).toBeVisible();
    expect(screen.getByText(/Identifies overlapping subproblems accurately/i)).toBeVisible();
    expect((await screen.findAllByText(new RegExp(lecture.fileName, "i"))).length).toBeGreaterThan(
      0,
    );

    const editorLink = screen.getByRole("link", {
      name: /open in assessment editor \(module 3\)/i,
    });
    expect(editorLink).toHaveAttribute("href", `/editor/${ASSESSMENT_ID}`);
    expect(screen.queryByText(/currently under development/i)).not.toBeInTheDocument();

    // Toggle marking scheme visibility works cleanly
    fireEvent.click(screen.getByRole("button", { name: /hide marking schemes/i }));
    expect(
      screen.queryByText(/Identifies overlapping subproblems accurately/i),
    ).not.toBeInTheDocument();
  });

  it("reloads a persisted generated examination draft directly from ?assessment=<id>", async () => {
    const lecture = makeLectureNotes();
    const confirmedSummary = makeConfirmedSummary();
    const assessment = makeGeneratedAssessment();
    const summary = makeGeneratedSummary();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${LECTURE_ID}`) return Response.json({ source: lecture });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints")
        return Response.json({ blueprints: [confirmedSummary] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [summary] });
      if (url === `/api/v1/exams/assessments/${ASSESSMENT_ID}`) {
        return Response.json({ assessment, summary, confirmation: confirmedSummary });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?assessment=${ASSESSMENT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: assessment.title })).toBeVisible();
    expect(screen.getByText(/Deterministic offline mock output/i)).toBeVisible();
    expect(screen.getByText(ASSESSMENT_ID)).toBeVisible();
    expect(screen.getByText(CONFIRMED_BP_ID)).toBeVisible();

    // Navigating back to directory lists the persisted generated draft
    fireEvent.click(screen.getByRole("button", { name: /all drafts & blueprints/i }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Generated exam drafts" })).toBeVisible();
    });
    expect(screen.getByRole("button", { name: /inspect draft/i })).toBeVisible();
  });

  it("shows the configured exam model, sends the displayed mode and attributes the saved draft", async () => {
    const lecture = makeLectureNotes();
    const assessment = { ...makeGeneratedAssessment(), title: "Algorithms examination" };
    const summary = {
      ...makeGeneratedSummary(),
      title: assessment.title,
      isMockGenerated: false,
      generationProvenance: "openai-compatible",
    };
    const generate = vi.fn((_body: unknown) =>
      Response.json(
        { mode: "openai-compatible", deduplicated: false, assessment, summary },
        { status: 201 },
      ),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/v1/health")
        return Response.json({
          data: { status: "ok", ai: { provider: "openai-compatible", modelId: "lab/teacher" } },
        });
      if (url === "/api/v1/sources")
        return Response.json({
          sources: [
            {
              id: lecture.id,
              fileName: lecture.fileName,
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
          ],
        });
      if (url === `/api/v1/sources/${LECTURE_ID}`) return Response.json({ source: lecture });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints")
        return Response.json({ blueprints: [makeConfirmedSummary()] });
      if (url === `/api/v1/exams/blueprints/${CONFIRMED_BP_ID}`)
        return Response.json({ confirmation: makeConfirmedRecord() });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url === "/api/v1/exams/generate") return generate(JSON.parse(String(init?.body)));
      return Response.json({}, { status: 404 });
    });
    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${CONFIRMED_BP_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText(/selected source text to your configured AI server/),
    ).toHaveTextContent("lab/teacher");
    expect(screen.queryByText(/RM0\.00/)).not.toBeInTheDocument();
    fireEvent.click(
      await screen.findByLabelText(`Select instructional source ${lecture.fileName}`),
    );
    expect(screen.queryByRole("region", { name: /Opt-in live Gemini/ })).not.toBeInTheDocument();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) =>
          String(url).startsWith("/api/v1/exams/generation/capabilities"),
        ),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Generate examination draft" }));
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "openai-compatible",
        instructionalReferences: [{ documentId: lecture.id }],
      }),
    );
    const draft = await screen.findByRole("region", { name: "Generated examination draft" });
    expect(draft).toHaveTextContent("AI generated");
    expect(draft).not.toHaveTextContent(/No generation provenance|Offline mock/);
  });

  it("PF-06.4B-R1: reuses the exact same requestId when retrying after a lost success response (network error) and resets requestId when selection changes", async () => {
    const pastPaper = makePastPaper();
    const lecture = makeLectureNotes();
    const lecture2Id = "10000000-0000-4000-8000-000000000399";
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    const assessment = makeGeneratedAssessment();
    const summary = makeGeneratedSummary();

    const observedRequestIds: Array<string | undefined> = [];
    let attempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/sources") {
        return Response.json({
          sources: [
            {
              id: PAST_PAPER_ID,
              fileName: pastPaper.fileName,
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
            {
              id: LECTURE_ID,
              fileName: lecture.fileName,
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
            {
              id: lecture2Id,
              fileName: "week-06-graphs.pdf",
              format: "pdf",
              status: "ready",
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
          ],
        });
      }
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === `/api/v1/sources/${LECTURE_ID}`) return Response.json({ source: lecture });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${CONFIRMED_BP_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url === "/api/v1/exams/generate" && method === "POST") {
        attempt += 1;
        const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { requestId?: string };
        observedRequestIds.push(parsedBody.requestId);
        // Attempt 1: simulate dropped response after server committed (network error)
        if (attempt === 1) {
          throw new TypeError("Failed to fetch");
        }
        // Attempt 2: server deduplicates same requestId -> 200 OK
        return Response.json(
          {
            mode: "mock",
            deduplicated: true,
            assessment,
            summary,
          },
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${CONFIRMED_BP_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    const lectureCheckbox = await screen.findByLabelText(
      `Select instructional source ${lecture.fileName}`,
    );
    fireEvent.click(lectureCheckbox);

    const generateButton = screen.getByRole("button", {
      name: /generate examination draft \(offline mock\)/i,
    });
    fireEvent.click(generateButton);

    // Network error shown after lost response; selection preserved
    expect(await screen.findByText(/Could not reach the local PaperForge API/i)).toBeVisible();
    expect(lectureCheckbox).toBeChecked();

    // Retry with unchanged selection MUST send the EXACT SAME requestId for backend deduplication
    fireEvent.click(generateButton);
    expect(
      await screen.findByText(/Retrieved previously persisted examination draft/i),
    ).toBeVisible();

    expect(observedRequestIds).toHaveLength(2);
    expect(observedRequestIds[0]).toBeTruthy();
    expect(observedRequestIds[1]).toBe(observedRequestIds[0]);
  });

  it("PF-06.4B-R2 (PF064B-02): renders neutral persisted assessment wording without generation claims for legacy records while preserving mock attribution for generated records", async () => {
    const lecture = makeLectureNotes();
    const confirmedSummary = makeConfirmedSummary();
    const mockAssessment = makeGeneratedAssessment();
    const mockSummary = makeGeneratedSummary();

    const legacyAssessmentId = "50000000-0000-4000-8000-000000000401";
    const legacyAssessment: ExamAssessment = ExamAssessmentSchema.parse({
      id: legacyAssessmentId,
      kind: "exam",
      title: "[Deterministic mock] Legacy Canonical Paper",
      sourceReferences: [],
      sections: [
        {
          id: "50000000-0000-4000-8000-000000000402",
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: "50000000-0000-4000-8000-000000000403",
              kind: "question",
              marksHundredths: 1000,
              prompt: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Define semaphore operations." }],
                  },
                ],
              },
              sourceReferences: [],
              marking: {
                mode: "descriptive",
                modelAnswer: {
                  blocks: [
                    {
                      type: "paragraph",
                      inlines: [
                        { type: "text", text: "Wait decrements and signal increments atomically." },
                      ],
                    },
                  ],
                },
                guidance: {
                  blocks: [
                    {
                      type: "paragraph",
                      inlines: [{ type: "text", text: "Award 10 marks for exact semantics." }],
                    },
                  ],
                },
              },
            },
          ],
        },
      ],
    });
    const legacySummary: GeneratedExamAssessmentSummary = {
      assessmentId: legacyAssessmentId,
      title: legacyAssessment.title,
      isMockGenerated: false,
      sectionCount: 1,
      leafCount: 1,
      offeredMarksHundredths: 1000,
      requiredMarksHundredths: 1000,
      instructionalSourceCount: 0,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${LECTURE_ID}`) return Response.json({ source: lecture });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === "/api/v1/exams/assessments") {
        return Response.json({ assessments: [legacySummary, mockSummary] });
      }
      if (url === `/api/v1/exams/assessments/${legacyAssessmentId}`) {
        return Response.json({ assessment: legacyAssessment, summary: legacySummary });
      }
      if (url === `/api/v1/exams/assessments/${ASSESSMENT_ID}`) {
        return Response.json({
          assessment: mockAssessment,
          summary: mockSummary,
          confirmation: confirmedSummary,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?assessment=${legacyAssessmentId}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    // 1. Legacy assessment detail: neutral wording, NO generation/mock/manual/AI claims, exact 0 citations, handoff intact.
    expect(await screen.findByRole("heading", { name: legacyAssessment.title })).toBeVisible();
    expect(screen.getByText("Persisted examination assessment")).toBeVisible();
    expect(screen.getByText("Examination assessment")).toBeVisible();
    expect(screen.getByText(/0 instructional sources/i)).toBeVisible();
    expect(screen.getByText(/Award 10 marks for exact semantics/i)).toBeVisible();
    expect(
      screen.getByRole("link", { name: /open in assessment editor \(module 3\)/i }),
    ).toHaveAttribute("href", `/editor/${legacyAssessmentId}`);

    expect(screen.queryByText(/Generated examination draft/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/PF-06\.4B generated draft/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Deterministic offline mock output/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Offline mock$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/manually authored/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/AI-generated/i)).not.toBeInTheDocument();

    // 2. Directory with mixed legacy + mock assessments: neutral heading, per-item attribution preserved.
    fireEvent.click(screen.getByRole("button", { name: /all drafts & blueprints/i }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Saved examination assessments" })).toBeVisible();
    });
    expect(
      screen.queryByRole("heading", { name: "Generated examination drafts" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Inspect assessment" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Inspect draft" })).toBeVisible();
    expect(screen.getAllByText("Offline mock")).toHaveLength(1);

    // 3. Inspecting known mock assessment still preserves accurate mock attribution.
    fireEvent.click(screen.getByRole("button", { name: "Inspect draft" }));
    expect(await screen.findByRole("heading", { name: mockAssessment.title })).toBeVisible();
    expect(screen.getByText("Generated examination draft")).toBeVisible();
    expect(screen.getByText(/Deterministic offline mock output/i)).toBeVisible();
    expect(screen.getByText(/1 instructional source/i)).toBeVisible();
  });
});
