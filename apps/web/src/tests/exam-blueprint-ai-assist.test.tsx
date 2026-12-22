import {
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  SourceDocumentSchema,
  createWorkingDraftFromCandidate,
  type ExamBlueprintCandidate,
  type ExamBlueprintConfirmationEligibility,
  type ExamBlueprintDraftRecord,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type SourceDocument,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExamPage } from "../features/exam/ExamPage";

const DOC_E9 = "50000000-0000-4000-8000-000000000009";
const DOC_S7 = "50000000-0000-4000-8000-000000000007";
const SEG_E9 = "51000000-0000-4000-8000-000000000009";
const SEG_S7 = "51000000-0000-4000-8000-000000000007";
const CAND_OFFLINE = "52000000-0000-4000-8000-000000000001";
const CAND_GEMINI_E9 = "52000000-0000-4000-8000-000000000002";
const CAND_GEMINI_S7 = "52000000-0000-4000-8000-000000000003";
const DRAFT_OTHER = "52000000-0000-4000-8000-000000000099";
const SEC_ALPHA = "53000000-0000-4000-8000-000000000001";
const Q_E9_1 = "53000000-0000-4000-8000-000000000101";
const Q_E9_2 = "53000000-0000-4000-8000-000000000102";
const SEC_S7 = "53000000-0000-4000-8000-000000000201";
const Q_S7_1 = "53000000-0000-4000-8000-000000000202";

function makeSource(id: string, segId: string, fileName: string, text: string): SourceDocument {
  return SourceDocumentSchema.parse({
    id,
    fileName,
    format: "pdf",
    status: "ready",
    segments: [{ id: segId, text, locator: { kind: "pdf-page", pageNumber: 1 } }],
    warnings: [],
  });
}

function makeOfflineFailedCandidate(docId: string, segId: string): ExamBlueprintCandidate {
  return ExamBlueprintCandidateSchema.parse({
    id: CAND_OFFLINE,
    title: "Cloud Architecture",
    structuralSourceReferences: [{ documentId: docId }],
    sections: [],
    extractionIssues: [
      {
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        message: "No recognizable exam sections or numbered questions were detected offline.",
        sourceReference: { documentId: docId, segmentId: segId },
        evidenceText: "Part Alpha — Foundations",
      },
    ],
  });
}

function makeGeminiE9Candidate(): ExamBlueprintCandidate {
  return ExamBlueprintCandidateSchema.parse({
    id: CAND_GEMINI_E9,
    title: "Cloud Architecture",
    structuralSourceReferences: [{ documentId: DOC_E9 }],
    statedTotals: [{ marksHundredths: 2000, basis: "required" }],
    sections: [
      {
        id: SEC_ALPHA,
        title: "Part Alpha — Foundations",
        instructions: "Respond to every prompt below.",
        answeringPolicy: { mode: "all" },
        items: [
          { id: Q_E9_1, kind: "question", marksHundredths: 750 },
          { id: Q_E9_2, kind: "question", marksHundredths: 1250 },
        ],
      },
    ],
    extractionIssues: [],
  });
}

function makeGeminiS7Candidate(): ExamBlueprintCandidate {
  return ExamBlueprintCandidateSchema.parse({
    id: CAND_GEMINI_S7,
    title: "Ambiguous Policy Paper",
    structuralSourceReferences: [{ documentId: DOC_S7 }],
    sections: [
      {
        id: SEC_S7,
        title: "Section A",
        instructions: "Answer all questions. Answer any 1 question.",
        items: [{ id: Q_S7_1, kind: "question" }],
      },
    ],
    extractionIssues: [
      {
        code: "INVALID_CHOICE_RULE",
        severity: "blocking",
        message: "Contradictory answering instructions found in Section A.",
        targetId: SEC_S7,
        sourceReference: { documentId: DOC_S7, segmentId: SEG_S7 },
        evidenceText: "Answer all questions. Answer any 1 question.",
      },
      {
        code: "MISSING_MARKS",
        severity: "blocking",
        message: "Question 1 has no printed mark allocation.",
        targetId: Q_S7_1,
        sourceReference: { documentId: DOC_S7, segmentId: SEG_S7 },
        evidenceText: "Q1 Discuss consensus protocols.",
      },
    ],
  });
}

function toSummary(source: SourceDocument) {
  return {
    id: source.id,
    fileName: source.fileName,
    format: source.format,
    status: source.status,
    segmentCount: source.segments.length,
    warningCount: source.warnings.length,
    retainedVisualCount: 0,
    unresolvedVisualCount: 0,
  };
}

function makeEligibility(
  draft: ExamBlueprintDraftRecord,
  eligible: boolean,
  blockers: ExamBlueprintConfirmationEligibility["blockers"] = [],
): ExamBlueprintConfirmationEligibility {
  const mandatoryBlockingCount = draft.originalCandidate.extractionIssues.filter(
    (issue) => issue.severity === "blocking",
  ).length;
  return {
    eligible,
    structuralValid: eligible,
    marksDeterminate: eligible,
    offeredMarksHundredths: eligible ? 2000 : null,
    requiredMarksHundredths: eligible ? 2000 : null,
    mandatoryBlockingCount,
    resolvedBlockingCount: 0,
    outdatedBlockingCount: 0,
    warningCount: 0,
    reviewedWarningCount: 0,
    isCurrentRevisionConfirmed: false,
    blockers,
  };
}

function renderExamPage(initialEntry = "/exam") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ExamPage />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ExamPage — PF-06.3C guarded AI-assisted blueprint extraction", () => {
  it("keeps deterministic extraction default and disables Gemini by default without auto-triggering AI", async () => {
    const e9 = makeSource(
      DOC_E9,
      SEG_E9,
      "irregular-cloud-paper.pdf",
      "Cloud Architecture\nPart Alpha — Foundations",
    );
    const extractBodies: Record<string, unknown>[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(e9)] });
      if (url === `/api/v1/sources/${DOC_E9}`) return Response.json({ source: e9 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        const cap: ExamBlueprintExtractionCapabilitiesResponse = {
          defaultMode: "offline",
          aiAssistEnabled: false,
          aiAssistAvailable: false,
          unavailableCode: "disabled",
          unavailableMessage:
            "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains the default.",
          requiresExternalDisclosure: true,
        };
        return Response.json(cap);
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract") {
        extractBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({
          mode: "offline",
          candidate: makeOfflineFailedCandidate(DOC_E9, SEG_E9),
        });
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage();

    const selectBtn = await screen.findByRole("button", {
      name: "Select irregular-cloud-paper.pdf",
    });
    fireEvent.click(selectBtn);

    const aiSection = await screen.findByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    expect(within(aiSection).getByText(/Disabled by default/i)).toBeInTheDocument();
    expect(
      within(aiSection).queryByRole("button", { name: /Extract with Gemini AI/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Extract blueprint \(offline\)/i }));

    await waitFor(() => {
      expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    });

    // Offline returned 0 sections + blocking finding, yet Gemini was NEVER triggered automatically.
    expect(extractBodies).toHaveLength(1);
    expect(extractBodies[0]).toEqual({ documentId: DOC_E9, mode: "offline" });
    expect(
      screen.getByText(/Offline deterministic parsing could not detect sections/i),
    ).toBeInTheDocument();
  });

  it("discloses the configured model, recovers its staged result and saves it without another extraction", async () => {
    const mode = "openai-compatible";
    const modelId = "lab/teacher";
    const document = makeSource(
      DOC_E9,
      SEG_E9,
      "paper.pdf",
      "Part Alpha\nTask One: Consensus (4.5 marks)",
    );
    const candidate = makeGeminiE9Candidate();
    const extract = vi.fn<(body: unknown) => void>();
    const recover = vi.fn<(body: unknown) => void>();
    const save = vi.fn<(body: unknown) => void>();
    const draft: ExamBlueprintDraftRecord = {
      id: candidate.id,
      sourceDocumentId: document.id,
      sourceFileName: document.fileName,
      extractionMode: mode,
      originalCandidate: candidate,
      workingDraft: createWorkingDraftFromCandidate(candidate),
      reviewDecisions: [],
      revision: 1,
      createdAt: "2026-12-21T09:00:00.000Z",
      updatedAt: "2026-12-21T09:00:00.000Z",
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/v1/health")
        return Response.json({ data: { status: "ok", ai: { provider: mode, modelId } } });
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(document)] });
      if (url === `/api/v1/sources/${document.id}`) return Response.json({ source: document });
      if (String(url).startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        return Response.json({
          defaultMode: "offline",
          aiAssistEnabled: true,
          aiAssistAvailable: true,
          modelId,
          requiresExternalDisclosure: true,
        });
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract") {
        extract(JSON.parse(String(init?.body)));
        throw new TypeError("Response lost");
      }
      if (url === "/api/v1/exams/blueprint-candidates/recover") {
        recover(JSON.parse(String(init?.body)));
        return Response.json({
          mode,
          candidate,
          recovered: true,
          stagedCandidateId: candidate.id,
          provenance: { mode, modelId, promptVersion: "v1", responseSchemaVersion: "v1" },
        });
      }
      if (url === "/api/v1/exams/blueprint-drafts" && init?.method === "POST") {
        save(JSON.parse(String(init.body)));
        return Response.json(
          { draft, eligibility: makeEligibility(draft, true), confirmations: [] },
          { status: 201 },
        );
      }
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      return Response.json({}, { status: 404 });
    });
    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select paper.pdf" }));
    const panel = within(
      await screen.findByRole("region", { name: "Opt-in AI blueprint assistance" }),
    );
    const trigger = await panel.findByRole("button", { name: "Extract with AI" });
    expect(trigger).toBeDisabled();
    expect(panel.getByText(/sends structural evidence/)).toHaveTextContent(
      "your configured AI server (lab/teacher)",
    );
    expect(
      panel.queryByText(/Gemini|expenditure|single-use|allowance|authorized synthetic/i),
    ).not.toBeInTheDocument();
    fireEvent.change(panel.getByRole("textbox", { name: "Optional educator guidance" }), {
      target: { value: "Keep the sections" },
    });
    fireEvent.click(panel.getByRole("checkbox"));
    fireEvent.click(trigger);

    await screen.findByText(/No automatic retry was performed/);
    expect(extract).toHaveBeenCalledExactlyOnceWith({
      mode,
      documentId: document.id,
      requestId: expect.any(String),
      externalProviderAcknowledged: true,
      guidance: "Keep the sections",
    });
    expect(
      panel.getByText(
        /Check whether the server already staged the result without sending another model request\./,
      ),
    ).toBeVisible();
    fireEvent.click(panel.getByRole("button", { name: "Recover staged result" }));
    expect(recover).toHaveBeenCalledExactlyOnceWith({
      documentId: document.id,
      requestId: (extract.mock.calls[0]![0] as { requestId: string }).requestId,
      guidance: "Keep the sections",
    });
    expect(await screen.findByText(/Recovered the staged AI blueprint candidate/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Create saved draft" }));
    expect(await screen.findByText("AI model")).toBeVisible();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      mode,
      documentId: document.id,
      stagedCandidateId: candidate.id,
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it("requires explicit disclosure opt-in, opens Gemini candidate unsaved with provenance, saves without re-calling Gemini, and reflects consumed authorization", async () => {
    const e9 = makeSource(
      DOC_E9,
      SEG_E9,
      "irregular-cloud-paper.pdf",
      "Cloud Architecture\nPart Alpha — Foundations",
    );
    let aiConsumed = false;
    const extractCalls: { headers: Headers; body: Record<string, unknown> }[] = [];
    const draftCreateCalls: Record<string, unknown>[] = [];
    let savedDraft: ExamBlueprintDraftRecord | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      const method = init?.method ?? "GET";
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(e9)] });
      if (url === `/api/v1/sources/${DOC_E9}`) return Response.json({ source: e9 });
      if (url === "/api/v1/exams/blueprint-drafts" && method === "GET") {
        return Response.json({
          drafts: savedDraft
            ? [
                {
                  id: savedDraft.id,
                  sourceDocumentId: savedDraft.sourceDocumentId,
                  sourceFileName: e9.fileName,
                  title: savedDraft.workingDraft.title,
                  extractionMode: savedDraft.extractionMode,
                  revision: savedDraft.revision,
                  sectionCount: savedDraft.workingDraft.sections.length,
                  unresolvedBlockingCount: 0,
                  confirmationCount: 0,
                  createdAt: savedDraft.createdAt,
                  updatedAt: savedDraft.updatedAt,
                },
              ]
            : [],
        });
      }
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        const cap: ExamBlueprintExtractionCapabilitiesResponse = aiConsumed
          ? {
              defaultMode: "offline",
              aiAssistEnabled: true,
              aiAssistAvailable: false,
              unavailableCode: "authorization-already-consumed",
              unavailableMessage:
                "The single-use server-side synthetic authorization for this source has already been used.",
              modelId: "gemini-4-hydrogen",
              maxOutputTokens: 4096,
              conservativeReservationMicroMyr: 7_216_128,
              remainingMonthlyAllowanceMicroMyr: 8_148_629,
              requiresExternalDisclosure: true,
              documentAuthorization: { authorized: false, guidanceMode: "none" },
            }
          : {
              defaultMode: "offline",
              aiAssistEnabled: true,
              aiAssistAvailable: true,
              modelId: "gemini-4-hydrogen",
              maxOutputTokens: 4096,
              conservativeReservationMicroMyr: 7_216_128,
              remainingMonthlyAllowanceMicroMyr: 8_210_000,
              requiresExternalDisclosure: true,
              documentAuthorization: { authorized: true, guidanceMode: "none" },
            };
        return Response.json(cap);
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        extractCalls.push({ headers: new Headers(init?.headers), body });
        if (body.mode === "offline") {
          return Response.json({
            mode: "offline",
            candidate: makeOfflineFailedCandidate(DOC_E9, SEG_E9),
          });
        }
        aiConsumed = true;
        const candidate = makeGeminiE9Candidate();
        return Response.json({
          mode: "live-gemini",
          candidate,
          stagedCandidateId: candidate.id,
          provenance: {
            mode: "live-gemini",
            modelId: "gemini-4-hydrogen",
            promptVersion: "blueprint-extract-prompt-v1",
            responseSchemaVersion: "blueprint-extract-v1",
            measuredMicroMyr: 61_371,
          },
        });
      }
      if (url === "/api/v1/exams/blueprint-drafts" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        draftCreateCalls.push(body);
        const candidate = makeGeminiE9Candidate();
        savedDraft = {
          id: candidate.id,
          sourceDocumentId: DOC_E9,
          sourceFileName: e9.fileName,
          extractionMode: "live-gemini",
          originalCandidate: candidate,
          workingDraft: createWorkingDraftFromCandidate(candidate),
          reviewDecisions: [],
          revision: 1,
          createdAt: "2026-12-21T09:00:00.000Z",
          updatedAt: "2026-12-21T09:00:00.000Z",
        };
        return Response.json(
          {
            draft: savedDraft,
            eligibility: makeEligibility(savedDraft, true),
            confirmations: [],
          },
          { status: 201 },
        );
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Select irregular-cloud-paper.pdf" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Extract blueprint \(offline\)/i }));

    await waitFor(() => {
      expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    });

    const aiSection = screen.getByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    const checkbox = await within(aiSection).findByRole("checkbox");
    expect(
      within(aiSection).getByText(/External provider & expenditure disclosure/i),
    ).toBeInTheDocument();
    expect(within(aiSection).getByText(/RM7\.22/)).toBeInTheDocument();

    const triggerBtn = within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i });
    expect(triggerBtn).toBeDisabled();

    fireEvent.click(checkbox);
    await waitFor(() => {
      expect(triggerBtn).toBeEnabled();
    });

    fireEvent.click(triggerBtn);

    await waitFor(() => {
      expect(screen.getByText(/AI-assisted · Gemini \(gemini-4-hydrogen\)/i)).toBeInTheDocument();
    });

    // Must open unsaved, unconfirmed; zero draft creation calls occurred automatically.
    expect(draftCreateCalls).toHaveLength(0);
    expect(screen.getByText(/Unconfirmed and not saved/i)).toBeInTheDocument();
    expect(screen.getByText(/RM0\.0614/)).toBeInTheDocument();
    expect(extractCalls).toHaveLength(2);
    expect(extractCalls[1]!.headers.get(EXAM_INTENT_HEADER)).toBe(
      EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
    );
    expect(extractCalls[1]!.body).toEqual({
      documentId: DOC_E9,
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      requestId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
    });

    // Capabilities refreshed -> single-use authorization now truthfully reported as consumed.
    await waitFor(() => {
      expect(
        screen.getByText(
          /single-use server-side synthetic authorization for this source has already been used/i,
        ),
      ).toBeInTheDocument();
    });

    // Explicitly saving the Gemini candidate persists Revision 1 without re-calling Gemini!
    fireEvent.click(screen.getByRole("button", { name: /^Create saved draft$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Saved · Rev 1/i)).toBeInTheDocument();
    });
    expect(extractCalls).toHaveLength(2);
    expect(draftCreateCalls).toEqual([
      {
        documentId: DOC_E9,
        mode: "live-gemini",
        stagedCandidateId: CAND_GEMINI_E9,
      },
    ]);
  });

  it("preserves deterministic candidate, source selection, and educator guidance on AI failure with zero automatic or one-click paid retries", async () => {
    const e9 = makeSource(
      DOC_E9,
      SEG_E9,
      "irregular-cloud-paper.pdf",
      "Cloud Architecture\nPart Alpha — Foundations",
    );
    let aiCallCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(e9)] });
      if (url === `/api/v1/sources/${DOC_E9}`) return Response.json({ source: e9 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        return Response.json({
          defaultMode: "offline",
          aiAssistEnabled: true,
          aiAssistAvailable: true,
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 4096,
          conservativeReservationMicroMyr: 7_216_128,
          remainingMonthlyAllowanceMicroMyr: 8_210_000,
          requiresExternalDisclosure: true,
          documentAuthorization: { authorized: true, guidanceMode: "none" },
        });
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body.mode === "offline") {
          return Response.json({
            mode: "offline",
            candidate: makeOfflineFailedCandidate(DOC_E9, SEG_E9),
          });
        }
        aiCallCount += 1;
        return Response.json(
          {
            error: {
              code: "UNPROCESSABLE_ENTITY",
              message: "Gemini returned an invalid or truncated blueprint payload.",
            },
          },
          { status: 422 },
        );
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Select irregular-cloud-paper.pdf" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Extract blueprint \(offline\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    });

    const aiSection = screen.getByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    const guidanceBox = await within(aiSection).findByLabelText(
      /Optional educator guidance for Gemini/i,
    );
    fireEvent.change(guidanceBox, {
      target: { value: "Keep Part Alpha separate from Part Beta." },
    });
    fireEvent.click(within(aiSection).getByRole("checkbox"));
    const triggerBtn = within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i });
    await waitFor(() => {
      expect(triggerBtn).toBeEnabled();
    });
    fireEvent.click(triggerBtn);

    await waitFor(() => {
      expect(screen.getByText(/AI-assisted Gemini extraction failed/i)).toBeInTheDocument();
    });

    // Existing deterministic candidate + guidance preserved; NO Retry extraction button; single call only.
    expect(aiCallCount).toBe(1);
    expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    expect(screen.getByText(/No automatic retry was performed/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry extraction/i })).not.toBeInTheDocument();
    expect(
      (
        within(aiSection).getByLabelText(
          /Optional educator guidance for Gemini/i,
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("Keep Part Alpha separate from Part Beta.");
  });

  it("protects dirty drafts and unrecorded pending review notes before AI replacement, handles cancellation/late responses, and blocks confirmation when Gemini retains mandatory blockers", async () => {
    const s7 = makeSource(
      DOC_S7,
      SEG_S7,
      "ambiguous-s7.pdf",
      "Section A\nAnswer all questions. Answer any 1 question.\nQ1 Discuss consensus protocols.",
    );
    const existingCandidate = makeGeminiS7Candidate();
    const existingDraft: ExamBlueprintDraftRecord = {
      id: DRAFT_OTHER,
      sourceDocumentId: DOC_S7,
      sourceFileName: s7.fileName,
      extractionMode: "offline",
      originalCandidate: { ...existingCandidate, id: DRAFT_OTHER },
      workingDraft: createWorkingDraftFromCandidate({ ...existingCandidate, id: DRAFT_OTHER }),
      reviewDecisions: [],
      revision: 1,
      createdAt: "2026-12-21T08:00:00.000Z",
      updatedAt: "2026-12-21T08:00:00.000Z",
    };

    let aiCallCount = 0;
    let resolveDelayedAi!: (res: Response) => void;
    let delayNextAi = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      const method = init?.method ?? "GET";
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(s7)] });
      if (url === `/api/v1/sources/${DOC_S7}`) return Response.json({ source: s7 });
      if (url === "/api/v1/exams/blueprint-drafts" && method === "GET") {
        return Response.json({ drafts: [] });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_OTHER}` && method === "GET") {
        return Response.json({
          draft: existingDraft,
          eligibility: makeEligibility(existingDraft, false, [
            {
              code: "MISSING_MARKS",
              category: "marks",
              targetId: Q_S7_1,
              message: "Question 1 requires valid positive marks.",
            },
          ]),
          confirmations: [],
        });
      }
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        return Response.json({
          defaultMode: "offline",
          aiAssistEnabled: true,
          aiAssistAvailable: true,
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 4096,
          conservativeReservationMicroMyr: 7_216_128,
          remainingMonthlyAllowanceMicroMyr: 8_210_000,
          requiresExternalDisclosure: true,
          documentAuthorization: { authorized: true, guidanceMode: "none" },
        });
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract" && method === "POST") {
        aiCallCount += 1;
        if (delayNextAi) {
          return new Promise<Response>((resolve) => {
            resolveDelayedAi = resolve;
          });
        }
        return Response.json({
          mode: "live-gemini",
          candidate: makeGeminiS7Candidate(),
          stagedCandidateId: CAND_GEMINI_S7,
          provenance: {
            mode: "live-gemini",
            modelId: "gemini-4-hydrogen",
            measuredMicroMyr: 75_000,
          },
        });
      }
      if (url === "/api/v1/exams/blueprint-drafts" && method === "POST") {
        expect(new Headers(init?.headers).get(EXAM_INTENT_HEADER)).toBe(
          EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
        );
        const s7Cand = makeGeminiS7Candidate();
        const s7Draft: ExamBlueprintDraftRecord = {
          id: s7Cand.id,
          sourceDocumentId: DOC_S7,
          sourceFileName: s7.fileName,
          extractionMode: "live-gemini",
          originalCandidate: s7Cand,
          workingDraft: createWorkingDraftFromCandidate(s7Cand),
          reviewDecisions: [],
          revision: 1,
          createdAt: "2026-12-21T09:05:00.000Z",
          updatedAt: "2026-12-21T09:05:00.000Z",
        };
        return Response.json(
          {
            draft: s7Draft,
            eligibility: makeEligibility(s7Draft, false, [
              {
                code: "MISSING_MARKS",
                category: "marks",
                targetId: Q_S7_1,
                message: "Question 1 requires valid positive marks.",
              },
            ]),
            confirmations: [],
          },
          { status: 201 },
        );
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage(`/exam?draft=${DRAFT_OTHER}`);

    await waitFor(() => {
      expect(screen.getByText(/Saved · Rev 1/i)).toBeInTheDocument();
    });

    // Type ONLY an unrecorded pending review note (do NOT click Acknowledge/Mark resolved).
    const noteInputs = screen.getAllByPlaceholderText(/e\.g\./i);
    fireEvent.change(noteInputs[0]!, {
      target: { value: "Pending note not yet recorded as a decision" },
    });

    // Attempt Gemini AI extraction -> MUST prompt discard confirmation!
    const aiSection = screen.getByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    const checkbox = await within(aiSection).findByRole("checkbox");
    fireEvent.click(checkbox);
    const triggerBtn = within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i });
    await waitFor(() => {
      expect(triggerBtn).toBeEnabled();
    });
    fireEvent.click(triggerBtn);

    const dialog = await screen.findByRole("alertdialog", {
      name: /Confirm discarding unsaved draft edits/i,
    });
    expect(aiCallCount).toBe(0);

    // Keep editing preserves pending note and dispatches zero AI requests.
    fireEvent.click(within(dialog).getByRole("button", { name: /Keep editing/i }));
    expect((noteInputs[0] as HTMLInputElement).value).toBe(
      "Pending note not yet recorded as a decision",
    );
    expect(aiCallCount).toBe(0);

    // Now test cancellation & late-response ownership: confirm discard with delayed AI response.
    delayNextAi = true;
    await waitFor(() => {
      expect(
        within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i }),
      ).toBeEnabled();
    });
    fireEvent.click(within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i }));
    const dialog2 = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(dialog2).getByRole("button", { name: /Discard edits & extract with Gemini/i }),
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Requesting AI-assisted blueprint extraction via Gemini/i),
      ).toBeInTheDocument();
    });
    expect(aiCallCount).toBe(1);

    // Cancel in-flight Gemini extraction -> existing saved draft stays intact.
    fireEvent.click(screen.getByRole("button", { name: /Cancel extraction/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/AI-assisted extraction was cancelled in this workspace/i),
      ).toBeInTheDocument();
    });

    // Resolve delayed response late -> must be ignored and NOT overwrite saved draft!
    resolveDelayedAi(
      Response.json({
        mode: "live-gemini",
        candidate: makeGeminiE9Candidate(),
        stagedCandidateId: CAND_GEMINI_E9,
      }),
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(screen.getByText(/Unsaved changes · Rev 1/i)).toBeInTheDocument();
    expect(screen.queryByText(/Part Alpha — Foundations/i)).not.toBeInTheDocument();

    // Now allow an S7 Gemini extraction to complete, save it as a draft, and confirm blockers prevent confirmation.
    delayNextAi = false;
    const checkboxAfterCancel = await within(aiSection).findByRole("checkbox");
    fireEvent.click(checkboxAfterCancel);
    const triggerAfterCancel = within(aiSection).getByRole("button", {
      name: /Extract with Gemini AI/i,
    });
    await waitFor(() => {
      expect(triggerAfterCancel).toBeEnabled();
    });
    fireEvent.click(triggerAfterCancel);
    const dialog3 = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(dialog3).getByRole("button", { name: /Discard edits & extract with Gemini/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/AI-assisted · Gemini \(gemini-4-hydrogen\)/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /^Create saved draft$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Saved · Rev 1/i)).toBeInTheDocument();
    });

    const confirmBtn = screen.getByRole("button", { name: /Confirm blueprint/i });
    expect(confirmBtn).toBeDisabled();
  });

  it("truthfully surfaces unauthorized source refusal and prevents AI dispatch", async () => {
    const e9 = makeSource(DOC_E9, SEG_E9, "unregistered-paper.pdf", "Unregistered paper text");
    const extractSpy = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(e9)] });
      if (url === `/api/v1/sources/${DOC_E9}`) return Response.json({ source: e9 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        return Response.json({
          defaultMode: "offline",
          aiAssistEnabled: true,
          aiAssistAvailable: false,
          unavailableCode: "authorization-unavailable",
          unavailableMessage:
            "This source does not have a server-side operator authorization for synthetic AI-assisted blueprint extraction.",
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 4096,
          conservativeReservationMicroMyr: 7_216_128,
          remainingMonthlyAllowanceMicroMyr: 8_210_000,
          requiresExternalDisclosure: true,
          documentAuthorization: { authorized: false, guidanceMode: "none" },
        });
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract") {
        extractSpy();
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select unregistered-paper.pdf" }));

    const aiSection = await screen.findByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    await waitFor(() => {
      expect(
        within(aiSection).getByText(/does not have a server-side operator authorization/i),
      ).toBeInTheDocument();
    });
    expect(
      within(aiSection).queryByRole("button", { name: /Extract with Gemini AI/i }),
    ).not.toBeInTheDocument();
    expect(extractSpy).not.toHaveBeenCalled();
  });

  it("PF063C-01, PF063C-02 & PF063C-03: recovers staged result with same requestId after interrupted response, retries failed draft save with same stagedCandidateId, and keeps server-fixed guidance private", async () => {
    const e9 = makeSource(
      DOC_E9,
      SEG_E9,
      "irregular-cloud-paper.pdf",
      "Cloud Architecture\nPart Alpha — Foundations",
    );
    const aiRequests: Record<string, unknown>[] = [];
    const recoverRequests: Record<string, unknown>[] = [];
    const draftSaveRequests: Record<string, unknown>[] = [];
    let draftSaveAttempt = 0;
    let aiConsumed = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      const method = init?.method ?? "GET";
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(e9)] });
      if (url === `/api/v1/sources/${DOC_E9}`) return Response.json({ source: e9 });
      if (url === "/api/v1/exams/blueprint-drafts" && method === "GET") {
        return Response.json({ drafts: [] });
      }
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        return Response.json({
          defaultMode: "offline",
          aiAssistEnabled: true,
          aiAssistAvailable: !aiConsumed,
          ...(aiConsumed
            ? {
                unavailableCode: "authorization-already-consumed",
                unavailableMessage:
                  "The single-use server-side synthetic authorization for this source has already been used.",
              }
            : {}),
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 4096,
          conservativeReservationMicroMyr: 7_216_128,
          remainingMonthlyAllowanceMicroMyr: 8_210_000,
          requiresExternalDisclosure: true,
          documentAuthorization: { authorized: !aiConsumed, guidanceMode: "fixed" },
        });
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body.mode === "offline") {
          return Response.json({
            mode: "offline",
            candidate: makeOfflineFailedCandidate(DOC_E9, SEG_E9),
          });
        }
        aiRequests.push(body);
        aiConsumed = true;
        // Simulate dropped HTTP response / network interruption after server staged the candidate
        throw new TypeError("Failed to fetch");
      }
      if (url === "/api/v1/exams/blueprint-candidates/recover" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        recoverRequests.push(body);
        const candidate = makeGeminiE9Candidate();
        return Response.json({
          mode: "live-gemini",
          candidate,
          stagedCandidateId: candidate.id,
          recovered: true,
          provenance: {
            mode: "live-gemini",
            modelId: "gemini-4-hydrogen",
            measuredMicroMyr: 61_371,
          },
        });
      }
      if (url === "/api/v1/exams/blueprint-drafts" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        draftSaveRequests.push(body);
        draftSaveAttempt += 1;
        if (draftSaveAttempt === 1) {
          return Response.json(
            {
              error: {
                code: "INTERNAL_ERROR",
                message: "Examination blueprint draft could not be created.",
              },
            },
            { status: 500 },
          );
        }
        const candidate = makeGeminiE9Candidate();
        const savedDraft: ExamBlueprintDraftRecord = {
          id: candidate.id,
          sourceDocumentId: DOC_E9,
          sourceFileName: e9.fileName,
          extractionMode: "live-gemini",
          originalCandidate: candidate,
          workingDraft: createWorkingDraftFromCandidate(candidate),
          reviewDecisions: [],
          revision: 1,
          createdAt: "2026-12-21T09:10:00.000Z",
          updatedAt: "2026-12-21T09:10:00.000Z",
        };
        return Response.json(
          {
            draft: savedDraft,
            eligibility: makeEligibility(savedDraft, true),
            confirmations: [],
          },
          { status: 201 },
        );
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Select irregular-cloud-paper.pdf" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Extract blueprint \(offline\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    });

    // PF063C-03: Server-configured fixed guidance notice shown; no browser guidance input rendered.
    const aiSection = screen.getByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    await waitFor(() => {
      expect(
        within(aiSection).getByText(/Operator-configured guidance is bound on the server/i),
      ).toBeInTheDocument();
    });
    expect(
      within(aiSection).queryByLabelText(/Optional educator guidance for Gemini/i),
    ).not.toBeInTheDocument();

    // Dispatch Gemini extraction -> first response is interrupted by network failure
    const checkbox = await within(aiSection).findByRole("checkbox");
    fireEvent.click(checkbox);
    const triggerBtn = within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i });
    await waitFor(() => {
      expect(triggerBtn).toBeEnabled();
    });
    fireEvent.click(triggerBtn);

    // Offline candidate remains intact; recovery action offered explicitly (no automatic retry!)
    await waitFor(() => {
      expect(screen.getByText(/AI-assisted Gemini extraction interrupted/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    expect(aiRequests).toHaveLength(1);
    expect(aiRequests[0]).not.toHaveProperty("guidance");
    const firstRequestId = aiRequests[0]!.requestId;
    expect(typeof firstRequestId).toBe("string");

    // Edit offline title so workspace is dirty -> clicking Recover staged result enforces discard confirmation!
    const titleInput = screen.getByDisplayValue("Cloud Architecture");
    fireEvent.change(titleInput, { target: { value: "Locally edited title" } });

    const recoverBtn = within(aiSection).getByRole("button", { name: /Recover staged result/i });
    expect(
      within(aiSection).getByText(
        /Check whether the server already staged the result for that exact logical request ID without authorizing a new paid Gemini call\./,
      ),
    ).toBeVisible();
    fireEvent.click(recoverBtn);
    const discardDialog = await screen.findByRole("alertdialog", {
      name: /Confirm discarding unsaved draft edits/i,
    });
    fireEvent.click(
      within(discardDialog).getByRole("button", {
        name: /Discard edits & recover staged result/i,
      }),
    );

    await waitFor(() => {
      expect(screen.getByText(/AI-assisted · Gemini \(gemini-4-hydrogen\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Recovered staged Gemini AI blueprint candidate/i)).toBeInTheDocument();
    // Recovery MUST hit /blueprint-candidates/recover ONLY — NEVER /blueprint-candidates/extract!
    expect(aiRequests).toHaveLength(1);
    expect(recoverRequests).toEqual([{ documentId: DOC_E9, requestId: firstRequestId }]);

    // PF063C-01: First Create saved draft returns 500 -> candidate stays available & Retry saving draft succeeds without re-calling Gemini!
    fireEvent.click(screen.getByRole("button", { name: /^Create saved draft$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Could not save staged Gemini blueprint draft/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/AI-assisted · Gemini \(gemini-4-hydrogen\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Retry saving draft/i }));
    await waitFor(() => {
      expect(screen.getByText(/Saved · Rev 1/i)).toBeInTheDocument();
    });
    expect(draftSaveRequests).toHaveLength(2);
    expect(draftSaveRequests[0]).toEqual({
      documentId: DOC_E9,
      mode: "live-gemini",
      stagedCandidateId: CAND_GEMINI_E9,
    });
    expect(draftSaveRequests[1]).toEqual(draftSaveRequests[0]);
    expect(aiRequests).toHaveLength(1);
  });

  it("PF063C-02 (R2): absent-result recovery calls only /recover, never dispatches /extract, and keeps existing offline workspace intact", async () => {
    const e9 = makeSource(
      DOC_E9,
      SEG_E9,
      "irregular-cloud-paper.pdf",
      "Cloud Architecture\nPart Alpha — Foundations",
    );
    let extractAiCalls = 0;
    let recoverCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
      const method = init?.method ?? "GET";
      if (url === "/api/v1/sources") return Response.json({ sources: [toSummary(e9)] });
      if (url === `/api/v1/sources/${DOC_E9}`) return Response.json({ source: e9 });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/assessments") return Response.json({ assessments: [] });
      if (url.startsWith("/api/v1/exams/blueprint-extraction/capabilities")) {
        return Response.json({
          defaultMode: "offline",
          aiAssistEnabled: true,
          aiAssistAvailable: true,
          modelId: "gemini-4-hydrogen",
          maxOutputTokens: 4096,
          conservativeReservationMicroMyr: 7_216_128,
          remainingMonthlyAllowanceMicroMyr: 8_210_000,
          requiresExternalDisclosure: true,
          documentAuthorization: { authorized: true, guidanceMode: "none" },
        });
      }
      if (url === "/api/v1/exams/blueprint-candidates/extract" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body.mode === "offline") {
          return Response.json({
            mode: "offline",
            candidate: makeOfflineFailedCandidate(DOC_E9, SEG_E9),
          });
        }
        extractAiCalls += 1;
        // Simulate request dropped before reaching server
        throw new TypeError("Failed to fetch");
      }
      if (url === "/api/v1/exams/blueprint-candidates/recover" && method === "POST") {
        recoverCalls += 1;
        return Response.json(
          {
            error: {
              code: "NOT_FOUND",
              message:
                "No recoverable staged AI-assisted blueprint result is available for this request ID. No new provider request was sent.",
            },
          },
          { status: 404 },
        );
      }
      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
    });

    renderExamPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Select irregular-cloud-paper.pdf" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Extract blueprint \(offline\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    });

    const aiSection = screen.getByRole("region", {
      name: /Opt-in Gemini AI blueprint assistance/i,
    });
    const checkbox = await within(aiSection).findByRole("checkbox");
    fireEvent.click(checkbox);
    const triggerBtn = within(aiSection).getByRole("button", { name: /Extract with Gemini AI/i });
    await waitFor(() => {
      expect(triggerBtn).toBeEnabled();
    });
    fireEvent.click(triggerBtn);

    await waitFor(() => {
      expect(screen.getByText(/AI-assisted Gemini extraction interrupted/i)).toBeInTheDocument();
    });
    expect(extractAiCalls).toBe(1);

    fireEvent.click(within(aiSection).getByRole("button", { name: /Recover staged result/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/No recoverable staged AI-assisted blueprint result is available/i),
      ).toBeInTheDocument();
    });
    // Zero extra /extract calls; recovery banner cleared; offline workspace remains intact!
    expect(recoverCalls).toBe(1);
    expect(extractAiCalls).toBe(1);
    expect(screen.getByText(/Mode: offline/i)).toBeInTheDocument();
    expect(
      within(aiSection).queryByRole("button", { name: /Recover staged result/i }),
    ).not.toBeInTheDocument();
  });
});
