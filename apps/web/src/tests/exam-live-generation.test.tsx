import {
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamAssessmentSchema,
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  SourceDocumentSchema,
  type ConfirmedExamBlueprintRecord,
  type ConfirmedExamBlueprintSummary,
  type ExamAssessment,
  type ExamGenerationCapabilitiesResponse,
  type ExamGenerationExecutionMetadata,
  type GeneratedExamAssessmentSummary,
  type SourceDocument,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExamPage } from "../features/exam/ExamPage";

const PAST_PAPER_ID = "11000000-0000-4000-8000-000000000601";
const PAST_SEG_ID = "11000000-0000-4000-8000-000000000602";
const LECTURE_1_ID = "11000000-0000-4000-8000-000000000603";
const LECTURE_1_SEG_ID = "11000000-0000-4000-8000-000000000604";
const LECTURE_2_ID = "11000000-0000-4000-8000-000000000605";

const DRAFT_ID = "22000000-0000-4000-8000-000000000601";
const BP_A_ID = "33000000-0000-4000-8000-000000000601";
const BP_B_ID = "33000000-0000-4000-8000-000000000699";
const SEC_A = "22000000-0000-4000-8000-000000000602";
const Q1 = "22000000-0000-4000-8000-000000000603";
const Q2 = "22000000-0000-4000-8000-000000000604";

const LIVE_ASSESSMENT_ID = "44000000-0000-4000-8000-000000000601";
const MOCK_ASSESSMENT_ID = "44000000-0000-4000-8000-000000000602";
const LEGACY_ASSESSMENT_ID = "44000000-0000-4000-8000-000000000603";
const ATTEMPT_ID = "55000000-0000-4000-8000-000000000601";

function makeSourceDoc(id: string, segId: string, fileName: string, text: string): SourceDocument {
  return SourceDocumentSchema.parse({
    id,
    fileName,
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: segId,
        text,
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [],
  });
}

function makeConfirmedRecord(
  blueprintId = BP_A_ID,
  title = "Operating Systems Final",
): ConfirmedExamBlueprintRecord {
  const candidate = ExamBlueprintCandidateSchema.parse({
    id: DRAFT_ID,
    title,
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
    id: blueprintId,
    title,
    structuralSourceReferences: [{ documentId: PAST_PAPER_ID }],
    sections: candidate.sections,
  });
  return {
    blueprintId,
    draftId: DRAFT_ID,
    draftRevision: 1,
    sourceDocumentId: PAST_PAPER_ID,
    sourceFileName: "os-past-paper-2025.pdf",
    originalCandidateId: DRAFT_ID,
    blueprint,
    originalCandidate: candidate,
    reviewDecisionsSnapshot: [],
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    confirmedAt: "2026-12-22T01:00:00.000Z",
  };
}

function makeConfirmedSummary(
  blueprintId = BP_A_ID,
  title = "Operating Systems Final",
): ConfirmedExamBlueprintSummary {
  return {
    blueprintId,
    draftId: DRAFT_ID,
    draftRevision: 1,
    sourceDocumentId: PAST_PAPER_ID,
    sourceFileName: "os-past-paper-2025.pdf",
    originalCandidateId: DRAFT_ID,
    title,
    sectionCount: 1,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    confirmedAt: "2026-12-22T01:00:00.000Z",
  };
}

function makeExamAssessment(
  id: string,
  title: string,
  blueprintId?: string,
  includeSourceRef = true,
): ExamAssessment {
  const refs = includeSourceRef ? [{ documentId: LECTURE_1_ID, segmentId: LECTURE_1_SEG_ID }] : [];
  return ExamAssessmentSchema.parse({
    id,
    kind: "exam",
    title,
    ...(blueprintId !== undefined ? { blueprintId } : {}),
    sourceReferences: refs,
    sections: [
      {
        id: "66000000-0000-4000-8000-000000000601",
        ...(blueprintId !== undefined ? { blueprintSectionId: SEC_A } : {}),
        title: "Section A",
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: "66000000-0000-4000-8000-000000000602",
            kind: "question",
            ...(blueprintId !== undefined ? { blueprintSlotId: Q1 } : {}),
            marksHundredths: 750,
            cognitiveLevel: "understand",
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [{ type: "text", text: "Explain round-robin CPU scheduling." }],
                },
              ],
            },
            sourceReferences: refs,
            marking: {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Each process receives a fixed quantum." }],
                  },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Award 7.5 marks for complete explanation." }],
                  },
                ],
              },
            },
          },
          {
            id: "66000000-0000-4000-8000-000000000603",
            kind: "question",
            ...(blueprintId !== undefined ? { blueprintSlotId: Q2 } : {}),
            marksHundredths: 1250,
            cognitiveLevel: "analyze",
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [{ type: "text", text: "Compare SRTF with non-preemptive SJF." }],
                },
              ],
            },
            sourceReferences: refs,
            marking: {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [
                      {
                        type: "text",
                        text: "SRTF preempts when a shorter remaining burst arrives.",
                      },
                    ],
                  },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Award 12.5 marks for accurate contrast." }],
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  });
}

function makeLiveSummary(assessment: ExamAssessment): GeneratedExamAssessmentSummary {
  return {
    assessmentId: assessment.id,
    blueprintId: assessment.blueprintId,
    title: assessment.title,
    isMockGenerated: false,
    generationProvenance: "live-gemini",
    sectionCount: 1,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    instructionalSourceCount: 1,
  };
}

function makeMockSummary(assessment: ExamAssessment): GeneratedExamAssessmentSummary {
  return {
    assessmentId: assessment.id,
    blueprintId: assessment.blueprintId,
    title: assessment.title,
    isMockGenerated: true,
    generationProvenance: "mock",
    sectionCount: 1,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    instructionalSourceCount: 1,
  };
}

function makeLegacySummary(
  assessment: ExamAssessment,
  includeExplicitUnknown = true,
): GeneratedExamAssessmentSummary {
  return {
    assessmentId: assessment.id,
    title: assessment.title,
    isMockGenerated: false,
    ...(includeExplicitUnknown ? { generationProvenance: "unknown" as const } : {}),
    sectionCount: 1,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    instructionalSourceCount: 0,
  };
}

const LIVE_EXECUTION: ExamGenerationExecutionMetadata = {
  mode: "live-gemini",
  modelId: "gemini-4-hydrogen",
  promptVersion: "pf05-exam-prompt-v1",
  responseSchemaVersion: "pf05-exam-response-v1",
  attemptId: ATTEMPT_ID,
  measuredMicroMyr: 42_500,
};

function makeAuthorizedCapabilities(): ExamGenerationCapabilitiesResponse {
  return {
    defaultMode: "mock",
    liveEnabled: true,
    liveAvailable: true,
    modelId: "gemini-4-hydrogen",
    maxOutputTokens: 4_096,
    conservativeReservationMicroMyr: 7_216_128,
    remainingMonthlyAllowanceMicroMyr: 22_500_000,
    requiresExternalDisclosure: true,
    selectionAuthorization: {
      authorized: true,
    },
  };
}

function makeSourceListPayload() {
  return {
    sources: [
      {
        id: PAST_PAPER_ID,
        fileName: "os-past-paper-2025.pdf",
        format: "pdf",
        status: "ready",
        segmentCount: 1,
        warningCount: 0,
        retainedVisualCount: 0,
        unresolvedVisualCount: 0,
      },
      {
        id: LECTURE_1_ID,
        fileName: "week-03-scheduling.pdf",
        format: "pdf",
        status: "ready",
        segmentCount: 1,
        warningCount: 0,
        retainedVisualCount: 0,
        unresolvedVisualCount: 0,
      },
      {
        id: LECTURE_2_ID,
        fileName: "week-05-virtual-memory.pdf",
        format: "pdf",
        status: "ready",
        segmentCount: 1,
        warningCount: 0,
        retainedVisualCount: 0,
        unresolvedVisualCount: 0,
      },
    ],
  };
}

describe("ExamPage — PF-06.4C.3 Live Gemini Examination Generation Frontend Integration", () => {
  const pastPaper = makeSourceDoc(
    PAST_PAPER_ID,
    PAST_SEG_ID,
    "os-past-paper-2025.pdf",
    "SECTION A — Q1 (7.5 marks), Q2 (12.5 marks).",
  );
  const lecture1 = makeSourceDoc(
    LECTURE_1_ID,
    LECTURE_1_SEG_ID,
    "week-03-scheduling.pdf",
    "Round-robin CPU scheduling assigns a fixed time quantum.",
  );

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps offline mock default when live Gemini is disabled or unauthorized, and displays backend-reported budget without inventing monetary values", async () => {
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    const mockAssessment = makeExamAssessment(
      MOCK_ASSESSMENT_ID,
      "[Deterministic mock] Operating Systems Final",
      BP_A_ID,
    );
    const mockSummary = makeMockSummary(mockAssessment);

    let capabilitiesMode: "disabled" | "unauthorized" = "disabled";
    const observedCapUrls: string[] = [];
    const generatePayloads: Record<string, unknown>[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === `/api/v1/sources/${LECTURE_1_ID}`) return Response.json({ source: lecture1 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/generation/capabilities")) {
        observedCapUrls.push(url);
        if (capabilitiesMode === "disabled") {
          return Response.json({
            defaultMode: "mock",
            liveEnabled: false,
            liveAvailable: false,
            unavailableCode: "disabled",
            unavailableMessage:
              "Live Gemini examination generation is disabled on this server. Offline deterministic mock generation remains the default.",
            requiresExternalDisclosure: true,
          } satisfies ExamGenerationCapabilitiesResponse);
        }
        return Response.json({
          defaultMode: "mock",
          liveEnabled: true,
          liveAvailable: false,
          unavailableCode: "authorization-unavailable",
          unavailableMessage:
            "This confirmed blueprint and instructional source selection does not have a server-side synthetic authorization.",
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 4_096,
          conservativeReservationMicroMyr: 7_216_128,
          remainingMonthlyAllowanceMicroMyr: 18_450_000,
          requiresExternalDisclosure: true,
          selectionAuthorization: {
            authorized: false,
            reason: "No server-side synthetic authorization matches this selection.",
          },
        } satisfies ExamGenerationCapabilitiesResponse);
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        generatePayloads.push(body);
        return Response.json(
          {
            mode: "mock",
            deduplicated: false,
            assessment: mockAssessment,
            summary: mockSummary,
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    // 1. Disabled by default: shows truthful disabled notice, no live trigger button, no invented RM values
    expect(
      await screen.findByText(/Live Gemini examination generation is disabled on this server/i),
    ).toBeVisible();
    expect(screen.getByText("Disabled by default")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /generate with gemini ai/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/RM7\.22/i)).not.toBeInTheDocument();

    // 2. Switch backend to enabled-but-unauthorized and select Lecture 1 -> exact query contract & truthful budget display
    capabilitiesMode = "unauthorized";
    fireEvent.click(
      await screen.findByLabelText("Select instructional source week-03-scheduling.pdf"),
    );
    expect(
      await screen.findByText(/does not have a server-side synthetic authorization/i),
    ).toBeVisible();
    expect(screen.getByText(/Remaining monthly allowance: RM18\.45/i)).toBeVisible();
    expect(screen.getByText(/Conservative reservation per attempt: RM7\.22/i)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /generate with gemini ai/i }),
    ).not.toBeInTheDocument();
    expect(
      observedCapUrls.some(
        (u) =>
          u === `/api/v1/exams/generation/capabilities?blueprintId=${BP_A_ID}&ref=${LECTURE_1_ID}`,
      ),
    ).toBe(true);

    // 3. Default offline mock generation still works cleanly
    fireEvent.click(
      screen.getByRole("button", { name: /generate examination draft \(offline mock\)/i }),
    );
    expect(await screen.findByText(/Deterministic offline mock output/i)).toBeVisible();
    expect(generatePayloads).toHaveLength(1);
    expect(generatePayloads[0]).toMatchObject({
      blueprintId: BP_A_ID,
      mode: "mock",
      instructionalReferences: [{ documentId: LECTURE_1_ID }],
    });
  });

  it("requires explicit disclosure acknowledgment, invalidates acknowledgment on selection change, and ignores stale late capability responses", async () => {
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();

    let resolveStaleAuthorized!: (res: Response) => void;
    let lecture1CapCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url === `/api/v1/exams/generation/capabilities?blueprintId=${BP_A_ID}`) {
        return Response.json({
          defaultMode: "mock",
          liveEnabled: true,
          liveAvailable: false,
          unavailableCode: "selection-required",
          unavailableMessage: "Select 1 to 32 persisted instructional source references.",
          requiresExternalDisclosure: true,
        } satisfies ExamGenerationCapabilitiesResponse);
      }
      if (
        url === `/api/v1/exams/generation/capabilities?blueprintId=${BP_A_ID}&ref=${LECTURE_1_ID}`
      ) {
        lecture1CapCount += 1;
        if (lecture1CapCount === 1) {
          return Response.json(makeAuthorizedCapabilities());
        }
        // Second time Lecture 1 alone is selected, hold response so it resolves LATE (stale)
        return new Promise<Response>((resolve) => {
          resolveStaleAuthorized = resolve;
        });
      }
      if (
        url ===
        `/api/v1/exams/generation/capabilities?blueprintId=${BP_A_ID}&ref=${LECTURE_1_ID}&ref=${LECTURE_2_ID}`
      ) {
        return Response.json({
          defaultMode: "mock",
          liveEnabled: true,
          liveAvailable: false,
          unavailableCode: "authorization-unavailable",
          unavailableMessage: "Combined selection is not authorized on the server.",
          requiresExternalDisclosure: true,
          selectionAuthorization: {
            authorized: false,
            reason: "Combined selection is not authorized.",
          },
        } satisfies ExamGenerationCapabilitiesResponse);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    const lecture1Box = await screen.findByLabelText(
      "Select instructional source week-03-scheduling.pdf",
    );
    const lecture2Box = screen.getByLabelText(
      "Select instructional source week-05-virtual-memory.pdf",
    );

    // 1. Select authorized Lecture 1 -> disclosure shows exact backend model, tokens, reservation & allowance
    fireEvent.click(lecture1Box);
    expect(await screen.findByText(/External provider & expenditure disclosure/i)).toBeVisible();
    expect(screen.getByText(/server-authorized conservative reservation: RM7\.22/i)).toBeVisible();
    expect(screen.getByText(/RM22\.50 remaining this month/i)).toBeVisible();

    const liveButton = screen.getByRole("button", { name: /generate with gemini ai/i });
    const ackCheckbox = screen.getByRole("checkbox", {
      name: /i understand that authorized instructional evidence/i,
    });
    expect(ackCheckbox).not.toBeChecked();
    expect(liveButton).toBeDisabled();

    // Checking acknowledgment enables live trigger
    fireEvent.click(ackCheckbox);
    expect(ackCheckbox).toBeChecked();
    expect(liveButton).toBeEnabled();

    // 2. Selecting Lecture 2 invalidates acknowledgment and removes authorized controls
    fireEvent.click(lecture2Box);
    expect(
      await screen.findByText(/Combined selection is not authorized on the server/i),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /generate with gemini ai/i }),
    ).not.toBeInTheDocument();

    // 3. Deselect Lecture 2 (triggers held Lecture 1 capability fetch), then immediately re-select Lecture 2
    //    so Lecture 2's unauthorized response resolves FIRST, and Lecture 1's stale authorized response arrives LATER!
    fireEvent.click(lecture2Box);
    await waitFor(() => {
      expect(lecture1CapCount).toBe(2);
    });
    fireEvent.click(lecture2Box);
    expect(
      await screen.findByText(/Combined selection is not authorized on the server/i),
    ).toBeVisible();

    // Deliver stale authorized response for Lecture 1 AFTER Lecture 2 is active
    resolveStaleAuthorized(Response.json(makeAuthorizedCapabilities()));
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Stale authorized capabilities MUST be ignored; live trigger remains absent!
    expect(screen.getByText(/Combined selection is not authorized on the server/i)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /generate with gemini ai/i }),
    ).not.toBeInTheDocument();
  });

  it("executes live Gemini generation, renders truthful live provenance and safe execution metadata, links to /editor/:id, and distinguishes live, mock, and legacy assessments", async () => {
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    const liveAssessment = makeExamAssessment(
      LIVE_ASSESSMENT_ID,
      "Operating Systems Final — Live Gemini",
      BP_A_ID,
    );
    const liveSummary = makeLiveSummary(liveAssessment);
    const mockAssessment = makeExamAssessment(
      MOCK_ASSESSMENT_ID,
      "[Deterministic mock] Operating Systems Final",
      BP_A_ID,
    );
    const mockSummary = makeMockSummary(mockAssessment);
    const legacyAssessment = makeExamAssessment(
      LEGACY_ASSESSMENT_ID,
      "Legacy Operating Systems Paper",
      undefined,
      false,
    );
    // Deliberately omit `generationProvenance` with `isMockGenerated: false` to prove UI NEVER infers live Gemini!
    const legacySummary = makeLegacySummary(legacyAssessment, false);

    let persistedAssessments: GeneratedExamAssessmentSummary[] = [mockSummary, legacySummary];
    let capturedGenerateBody: Record<string, unknown> | undefined;
    let capturedIntentHeader: string | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === `/api/v1/sources/${LECTURE_1_ID}`) return Response.json({ source: lecture1 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") {
        return Response.json({ assessments: persistedAssessments });
      }
      if (url === `/api/v1/exams/assessments/${LEGACY_ASSESSMENT_ID}`) {
        return Response.json({ assessment: legacyAssessment, summary: legacySummary });
      }
      if (url.startsWith("/api/v1/exams/generation/capabilities")) {
        if (url.includes(`ref=${LECTURE_1_ID}`)) {
          return Response.json(makeAuthorizedCapabilities());
        }
        return Response.json({
          defaultMode: "mock",
          liveEnabled: true,
          liveAvailable: false,
          unavailableCode: "selection-required",
          unavailableMessage: "Select instructional materials.",
          requiresExternalDisclosure: true,
        } satisfies ExamGenerationCapabilitiesResponse);
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        const headers = new Headers(init?.headers);
        capturedIntentHeader = headers.get(EXAM_INTENT_HEADER);
        capturedGenerateBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        persistedAssessments = [liveSummary, mockSummary, legacySummary];
        return Response.json(
          {
            mode: "live-gemini",
            deduplicated: false,
            assessment: liveAssessment,
            summary: liveSummary,
            execution: LIVE_EXECUTION,
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByLabelText("Select instructional source week-03-scheduling.pdf"),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /i understand that authorized instructional evidence/i,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate with gemini ai/i }));

    // 1. Live generation succeeded with exact payload & headers (no unauthorized model/auth/budget fields)
    expect(
      await screen.findByText(/Live Gemini examination draft — persisted canonical assessment/i),
    ).toBeVisible();
    expect(screen.getByText("Live Gemini AI output")).toBeVisible();
    expect(screen.getByText("Live Gemini")).toBeVisible();
    expect(screen.queryByText(/Deterministic offline mock output/i)).not.toBeInTheDocument();

    // Safe backend execution metadata rendered accurately
    expect(screen.getByText("gemini-4-hydrogen")).toBeVisible();
    expect(screen.getByText("pf05-exam-prompt-v1")).toBeVisible();
    expect(screen.getByText("pf05-exam-response-v1")).toBeVisible();
    expect(screen.getByText(ATTEMPT_ID)).toBeVisible();
    expect(screen.getByText(/Measured expenditure: RM0\.0425/i)).toBeVisible();

    // Exact Module 3 /editor/:assessmentId handoff link
    expect(
      screen.getByRole("link", { name: /open in assessment editor \(module 3\)/i }),
    ).toHaveAttribute("href", `/editor/${LIVE_ASSESSMENT_ID}`);

    expect(capturedIntentHeader).toBe(EXAM_GENERATION_INTENT_VALUE);
    expect(capturedGenerateBody).toEqual({
      blueprintId: BP_A_ID,
      instructionalReferences: [{ documentId: LECTURE_1_ID }],
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    });

    // 2. Navigate to directory -> distinguishes Live Gemini, Offline mock, and Legacy truthfully
    fireEvent.click(screen.getByRole("button", { name: /all drafts & blueprints/i }));
    const directoryRegion = await screen.findByRole("region", {
      name: "Saved examination assessments",
    });
    expect(within(directoryRegion).getAllByText("Live Gemini")).toHaveLength(1);
    expect(within(directoryRegion).getAllByText("Offline mock")).toHaveLength(1);
    expect(within(directoryRegion).getAllByRole("button", { name: "Inspect draft" })).toHaveLength(
      2,
    );
    expect(
      within(directoryRegion).getAllByRole("button", { name: "Inspect assessment" }),
    ).toHaveLength(1);

    // 3. Open legacy assessment -> neutral presentation, NEVER inferred as Live Gemini!
    fireEvent.click(within(directoryRegion).getByRole("button", { name: "Inspect assessment" }));
    expect(await screen.findByRole("heading", { name: legacyAssessment.title })).toBeVisible();
    expect(screen.getByText("Persisted examination assessment")).toBeVisible();
    expect(screen.queryByText(/Live Gemini/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Offline mock/i)).not.toBeInTheDocument();
  });

  it("preserves instructional selection on invalid provider output (422) without offering recovery or auto-retrying, and updates consumed authorization status", async () => {
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    let authConsumed = false;
    let generateCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/generation/capabilities")) {
        if (!url.includes(`ref=${LECTURE_1_ID}`)) {
          return Response.json({
            defaultMode: "mock",
            liveEnabled: true,
            liveAvailable: false,
            unavailableCode: "selection-required",
            unavailableMessage: "Select instructional materials.",
            requiresExternalDisclosure: true,
          } satisfies ExamGenerationCapabilitiesResponse);
        }
        if (authConsumed) {
          return Response.json({
            defaultMode: "mock",
            liveEnabled: true,
            liveAvailable: false,
            unavailableCode: "authorization-already-consumed",
            unavailableMessage:
              "The single-use server-side synthetic authorization for this blueprint and instructional selection has already been used.",
            requiresExternalDisclosure: true,
          } satisfies ExamGenerationCapabilitiesResponse);
        }
        return Response.json(makeAuthorizedCapabilities());
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        generateCalls += 1;
        authConsumed = true;
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message:
                "Gemini returned an invalid or non-conformant examination response. No assessment was persisted and no automatic retry was performed.",
            },
          },
          { status: 422 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    const lecture1Box = await screen.findByLabelText(
      "Select instructional source week-03-scheduling.pdf",
    );
    fireEvent.click(lecture1Box);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /i understand that authorized instructional evidence/i,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate with gemini ai/i }));

    expect(
      await screen.findByText(/Gemini returned an invalid or non-conformant examination response/i),
    ).toBeVisible();
    // Selection preserved, zero recovery card for non-committed 422, consumed auth refreshed, 0 retries
    expect(lecture1Box).toBeChecked();
    expect(
      screen.queryByRole("button", { name: /recover committed draft/i }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByText(/single-use server-side synthetic authorization.*already been used/i),
    ).toBeVisible();
    expect(generateCalls).toBe(1);
  });

  it("recovers committed live drafts strictly via /generate/recover after interrupted responses and transient 500s without ever calling /generate", async () => {
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    const liveAssessment = makeExamAssessment(
      LIVE_ASSESSMENT_ID,
      "Operating Systems Final — Recovered",
      BP_A_ID,
    );
    const liveSummary = makeLiveSummary(liveAssessment);

    let generateCalls = 0;
    let recoverCalls = 0;
    let initialRequestId = "";
    const recoveredRequestIds: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === `/api/v1/sources/${LECTURE_1_ID}`) return Response.json({ source: lecture1 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") {
        return Response.json({ assessments: recoverCalls >= 2 ? [liveSummary] : [] });
      }
      if (url.startsWith("/api/v1/exams/generation/capabilities")) {
        return Response.json(
          url.includes(`ref=${LECTURE_1_ID}`)
            ? makeAuthorizedCapabilities()
            : {
                defaultMode: "mock",
                liveEnabled: true,
                liveAvailable: false,
                unavailableCode: "selection-required",
                unavailableMessage: "Select instructional materials.",
                requiresExternalDisclosure: true,
              },
        );
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        generateCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { requestId?: string };
        initialRequestId = body.requestId ?? "";
        // Simulate dropped network connection after server committed!
        throw new TypeError("Failed to fetch");
      }
      if (url === "/api/v1/exams/generate/recover" && method === "POST") {
        recoverCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { requestId?: string };
        recoveredRequestIds.push(body.requestId ?? "");
        // First recovery encounters transient SQLite 500 -> must preserve recovery UI!
        if (recoverCalls === 1) {
          return Response.json(
            {
              error: {
                code: "INTERNAL_ERROR",
                message:
                  "The previously committed live examination draft could not be loaded. Retry recovery; no new provider request was sent.",
              },
            },
            { status: 500 },
          );
        }
        // Second recovery succeeds -> 200 OK with exact committed assessment
        return Response.json(
          {
            mode: "live-gemini",
            deduplicated: true,
            assessment: liveAssessment,
            summary: liveSummary,
            execution: LIVE_EXECUTION,
          },
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    const lecture1Box = await screen.findByLabelText(
      "Select instructional source week-03-scheduling.pdf",
    );
    fireEvent.click(lecture1Box);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /i understand that authorized instructional evidence/i,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate with gemini ai/i }));

    // 1. Ambiguous interruption offers recovery-only action without auto-retrying
    const recoverBtn = await screen.findByRole("button", { name: /recover committed draft/i });
    expect(recoverBtn).toBeVisible();
    expect(lecture1Box).toBeChecked();
    expect(generateCalls).toBe(1);

    // 2. First recovery click hits transient 500 -> error shown, recovery button retained, ZERO /generate calls
    fireEvent.click(recoverBtn);
    expect(
      await screen.findByText(/previously committed live examination draft could not be loaded/i),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /recover committed draft/i })).toBeVisible();
    expect(generateCalls).toBe(1);
    expect(recoverCalls).toBe(1);

    // 3. Second recovery click succeeds -> opens exact recovered live assessment & /editor/:id handoff
    fireEvent.click(screen.getByRole("button", { name: /recover committed draft/i }));
    expect(
      await screen.findByText(
        /Recovered previously committed live Gemini examination draft without sending a new provider request/i,
      ),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: liveAssessment.title })).toBeVisible();
    expect(
      screen.getByRole("link", { name: /open in assessment editor \(module 3\)/i }),
    ).toHaveAttribute("href", `/editor/${LIVE_ASSESSMENT_ID}`);

    expect(generateCalls).toBe(1);
    expect(recoverCalls).toBe(2);
    expect(recoveredRequestIds).toEqual([initialRequestId, initialRequestId]);
  });

  it("handles missing recovery record (404) with zero new generation requests and allows navigating to the persisted examination directory", async () => {
    const confirmedRecord = makeConfirmedRecord();
    const confirmedSummary = makeConfirmedSummary();
    const existingMock = makeExamAssessment(
      MOCK_ASSESSMENT_ID,
      "[Deterministic mock] Previously Saved Exam",
      BP_A_ID,
    );
    const existingMockSummary = makeMockSummary(existingMock);

    let generateCalls = 0;
    let recoverCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [confirmedSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: confirmedRecord });
      }
      if (url === "/api/v1/exams/assessments") {
        return Response.json({ assessments: [existingMockSummary] });
      }
      if (url.startsWith("/api/v1/exams/generation/capabilities")) {
        return Response.json(
          url.includes(`ref=${LECTURE_1_ID}`)
            ? makeAuthorizedCapabilities()
            : {
                defaultMode: "mock",
                liveEnabled: true,
                liveAvailable: false,
                unavailableCode: "selection-required",
                unavailableMessage: "Select instructional materials.",
                requiresExternalDisclosure: true,
              },
        );
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        generateCalls += 1;
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message: "Live Gemini examination generation timed out before completion.",
            },
          },
          { status: 408 },
        );
      }
      if (url === "/api/v1/exams/generate/recover" && method === "POST") {
        recoverCalls += 1;
        return Response.json(
          {
            error: {
              code: "NOT_FOUND",
              message:
                "No recoverable committed live Gemini examination draft is available for this request ID. No new provider request was sent.",
            },
          },
          { status: 404 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByLabelText("Select instructional source week-03-scheduling.pdf"),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /i understand that authorized instructional evidence/i,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /generate with gemini ai/i }));

    fireEvent.click(await screen.findByRole("button", { name: /recover committed draft/i }));

    expect(await screen.findByText(/No recoverable committed draft found/i)).toBeVisible();
    expect(
      screen.getByText(/Starting a new live generation requires a separate explicit action/i),
    ).toBeVisible();
    expect(generateCalls).toBe(1);
    expect(recoverCalls).toBe(1);

    // Direct action opens persisted examination directory
    fireEvent.click(
      screen.getByRole("button", { name: /inspect persisted examination directory/i }),
    );
    expect(await screen.findByRole("region", { name: "Generated exam drafts" })).toBeVisible();
    expect(screen.getByText(existingMock.title)).toBeVisible();
    expect(generateCalls).toBe(1);
  });

  it("prevents duplicate submissions, handles cancellation, and blocks late live responses from replacing a different active blueprint workspace", async () => {
    const bpARecord = makeConfirmedRecord(BP_A_ID, "Operating Systems Final");
    const bpBRecord = makeConfirmedRecord(BP_B_ID, "Computer Networks Final");
    const bpASummary = makeConfirmedSummary(BP_A_ID, "Operating Systems Final");
    const bpBSummary = makeConfirmedSummary(BP_B_ID, "Computer Networks Final");
    const lateBpAAssessment = makeExamAssessment(
      LIVE_ASSESSMENT_ID,
      "Late Blueprint A Draft",
      BP_A_ID,
    );
    const lateBpASummary = makeLiveSummary(lateBpAAssessment);

    let generateCalls = 0;
    let resolveLateGenerate!: (res: Response) => void;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json(makeSourceListPayload());
      if (url === `/api/v1/sources/${PAST_PAPER_ID}`) return Response.json({ source: pastPaper });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [bpASummary, bpBSummary] });
      }
      if (url === `/api/v1/exams/blueprints/${BP_A_ID}`) {
        return Response.json({ confirmation: bpARecord });
      }
      if (url === `/api/v1/exams/blueprints/${BP_B_ID}`) {
        return Response.json({ confirmation: bpBRecord });
      }
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/generation/capabilities")) {
        return Response.json(
          url.includes(`ref=${LECTURE_1_ID}`)
            ? makeAuthorizedCapabilities()
            : {
                defaultMode: "mock",
                liveEnabled: true,
                liveAvailable: false,
                unavailableCode: "selection-required",
                unavailableMessage: "Select instructional materials.",
                requiresExternalDisclosure: true,
              },
        );
      }
      if (url === "/api/v1/exams/generate" && method === "POST") {
        generateCalls += 1;
        // Intentionally ignore abortSignal so we can test late resolution after cancel / workspace switch!
        return new Promise<Response>((resolve) => {
          resolveLateGenerate = resolve;
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${BP_A_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    const lecture1Box = await screen.findByLabelText(
      "Select instructional source week-03-scheduling.pdf",
    );
    fireEvent.click(lecture1Box);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /i understand that authorized instructional evidence/i,
      }),
    );

    const liveBtn = screen.getByRole("button", { name: /generate with gemini ai/i });
    // Rapid double click MUST dispatch only ONCE and lock controls while in flight
    fireEvent.click(liveBtn);
    fireEvent.click(liveBtn);
    expect(generateCalls).toBe(1);
    expect(lecture1Box).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /generate examination draft \(offline mock\)/i }),
    ).toBeDisabled();

    // Cancel in-flight live request -> preserves selection and offers recovery
    fireEvent.click(screen.getByRole("button", { name: /cancel generation/i }));
    expect(
      await screen.findByText(/Live Gemini examination generation was cancelled/i),
    ).toBeVisible();
    expect(lecture1Box).toBeChecked();

    // Navigate away to Blueprint B BEFORE the earlier Blueprint A fetch resolves!
    fireEvent.click(screen.getByRole("button", { name: /all drafts & blueprints/i }));
    const inspectButtons = await screen.findAllByRole("button", { name: /inspect confirmed/i });
    fireEvent.click(inspectButtons[1]!);
    expect(await screen.findByRole("heading", { name: "Computer Networks Final" })).toBeVisible();

    // Deliver the late Blueprint A response now that Blueprint B is active
    resolveLateGenerate(
      Response.json(
        {
          mode: "live-gemini",
          deduplicated: false,
          assessment: lateBpAAssessment,
          summary: lateBpASummary,
          execution: LIVE_EXECUTION,
        },
        { status: 201 },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Blueprint B MUST remain active; late Blueprint A response MUST NOT hijack the workspace!
    expect(screen.getByRole("heading", { name: "Computer Networks Final" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Late Blueprint A Draft" }),
    ).not.toBeInTheDocument();
  });
});
