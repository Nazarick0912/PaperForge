import {
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  SourceDocumentSchema,
  calculateExamBlueprintMarks,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  createWorkingDraftFromCandidate,
  type ConfirmedExamBlueprintRecord,
  type ConfirmedExamBlueprintSummary,
  type ExamBlueprintCandidate,
  type ExamBlueprintConfirmationEligibility,
  type ExamBlueprintDraftRecord,
  type ExamBlueprintReviewDecision,
  type ExamBlueprintWorkingDraft,
  type SourceDocument,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExamPage } from "../features/exam/ExamPage";

const DOC_ID = "30000000-0000-4000-8000-000000000001";
const SEG_1 = "31000000-0000-4000-8000-000000000001";
const DRAFT_ID = "32000000-0000-4000-8000-000000000001";
const SEC_A = "32000000-0000-4000-8000-000000000010";
const Q1 = "32000000-0000-4000-8000-000000000101";
const Q2 = "32000000-0000-4000-8000-000000000102";
const CONFIRMED_BP_ID = "33000000-0000-4000-8000-000000000001";

function makeSource(): SourceDocument {
  return SourceDocumentSchema.parse({
    id: DOC_ID,
    fileName: "algorithms-final-2026.pdf",
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: SEG_1,
        text: "Algorithms Final\nSection A\nAnswer all questions.\nQ1 Explain dynamic programming [7.5 marks]\nQ2 Prove greedy choice [-2 marks]",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [],
  });
}

function makeCandidate(): ExamBlueprintCandidate {
  return ExamBlueprintCandidateSchema.parse({
    id: DRAFT_ID,
    title: "Algorithms Final",
    structuralSourceReferences: [{ documentId: DOC_ID }],
    statedTotals: [{ marksHundredths: 2000, basis: "required" }],
    sections: [
      {
        id: SEC_A,
        title: "Section A",
        instructions: "Answer all questions.",
        answeringPolicy: { mode: "all" },
        items: [
          { id: Q1, kind: "question", marksHundredths: 750 },
          { id: Q2, kind: "question" },
        ],
      },
    ],
    extractionIssues: [
      {
        code: "INVALID_MARKS",
        severity: "blocking",
        message: "The printed allocation is invalid.",
        targetId: Q2,
        sourceReference: { documentId: DOC_ID, segmentId: SEG_1 },
        evidenceText: "Q2 Prove greedy choice [-2 marks]",
      },
    ],
  });
}

interface StatefulMockServer {
  source: SourceDocument;
  draft: ExamBlueprintDraftRecord | null;
  confirmations: ConfirmedExamBlueprintRecord[];
  failNextSaveStatus?: number;
  failNextSaveMessage?: string;
  confirmDelayMs?: number;
  confirmCallCount: number;
}

function computeMockEligibility(
  draft: ExamBlueprintDraftRecord,
  confirmations: readonly ConfirmedExamBlueprintRecord[],
): ExamBlueprintConfirmationEligibility {
  const blockers: ExamBlueprintConfirmationEligibility["blockers"] = [];
  const isCurrentRevisionConfirmed = confirmations.some((c) => c.draftRevision === draft.revision);
  if (isCurrentRevisionConfirmed) {
    blockers.push({
      code: "ALREADY_CONFIRMED_REVISION",
      category: "lifecycle",
      targetId: draft.id,
      message: `Revision ${draft.revision} has already been confirmed.`,
    });
  }

  let offered = 0;
  let allValid = true;
  for (const sec of draft.workingDraft.sections) {
    for (const item of sec.items) {
      if (item.kind === "question") {
        const parsed = Number(item.rawMarks);
        if (!item.rawMarks.trim() || !Number.isFinite(parsed) || parsed <= 0) {
          allValid = false;
          blockers.push({
            code: item.rawMarks.trim() ? "INVALID_MARKS" : "MISSING_MARKS",
            category: "marks",
            targetId: item.id,
            message: "Enter valid marks.",
          });
        } else {
          offered += Math.round(parsed * 100);
        }
      }
    }
  }

  let resolvedBlockingCount = 0;
  let outdatedBlockingCount = 0;
  const decisionsByKey = new Map(draft.reviewDecisions.map((d) => [d.findingKey, d]));

  draft.originalCandidate.extractionIssues.forEach((issue, index) => {
    const key = computeExamBlueprintFindingKey(issue, index);
    const currentFp = computeExamBlueprintFindingContextFingerprint(
      draft.workingDraft,
      issue.targetId,
    );
    const decision = decisionsByKey.get(key);
    if (issue.severity === "blocking") {
      if (!decision || decision.status !== "resolved" || decision.note.trim().length < 3) {
        blockers.push({
          code: "UNRESOLVED_BLOCKING_FINDING",
          category: "review",
          findingKey: key,
          ...(issue.targetId ? { targetId: issue.targetId } : {}),
          message: `Resolve blocking finding: ${issue.message}`,
        });
      } else if (decision.contextFingerprint !== currentFp) {
        outdatedBlockingCount += 1;
        blockers.push({
          code: "OUTDATED_FINDING_DECISION",
          category: "review",
          findingKey: key,
          ...(issue.targetId ? { targetId: issue.targetId } : {}),
          message: "Re-verify blocking finding after draft edit.",
        });
      } else {
        resolvedBlockingCount += 1;
      }
    }
  });

  const mandatoryBlockingCount = draft.originalCandidate.extractionIssues.filter(
    (i) => i.severity === "blocking",
  ).length;

  return {
    eligible: blockers.length === 0 && allValid,
    structuralValid: allValid,
    marksDeterminate: allValid,
    offeredMarksHundredths: allValid ? offered : null,
    requiredMarksHundredths: allValid ? offered : null,
    mandatoryBlockingCount,
    resolvedBlockingCount,
    outdatedBlockingCount,
    warningCount: 0,
    reviewedWarningCount: 0,
    isCurrentRevisionConfirmed,
    blockers,
  };
}

function toSummary(record: ConfirmedExamBlueprintRecord): ConfirmedExamBlueprintSummary {
  return {
    blueprintId: record.blueprintId,
    draftId: record.draftId,
    draftRevision: record.draftRevision,
    sourceDocumentId: record.sourceDocumentId,
    sourceFileName: record.sourceFileName,
    originalCandidateId: record.originalCandidateId,
    title: record.blueprint.title,
    sectionCount: record.blueprint.sections.length,
    leafCount: record.blueprint.sections.reduce((acc, s) => acc + s.items.length, 0),
    offeredMarksHundredths: record.offeredMarksHundredths,
    requiredMarksHundredths: record.requiredMarksHundredths,
    confirmedAt: record.confirmedAt,
  };
}

function installStatefulMock(server: StatefulMockServer) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url === "/api/v1/sources") {
      return Response.json({
        sources: [
          {
            id: server.source.id,
            fileName: server.source.fileName,
            format: server.source.format,
            status: server.source.status,
            segmentCount: server.source.segments.length,
            warningCount: 0,
            retainedVisualCount: 0,
            unresolvedVisualCount: 0,
          },
        ],
      });
    }
    if (url === `/api/v1/sources/${server.source.id}`) {
      return Response.json({ source: server.source });
    }
    if (url === "/api/v1/exams/blueprint-drafts" && method === "GET") {
      if (!server.draft) return Response.json({ drafts: [] });
      const eligibility = computeMockEligibility(server.draft, server.confirmations);
      return Response.json({
        drafts: [
          {
            id: server.draft.id,
            sourceDocumentId: server.draft.sourceDocumentId,
            sourceFileName: server.draft.sourceFileName,
            title: server.draft.workingDraft.title,
            extractionMode: "offline",
            revision: server.draft.revision,
            blockingFindingCount: eligibility.mandatoryBlockingCount,
            unresolvedBlockingCount:
              eligibility.mandatoryBlockingCount - eligibility.resolvedBlockingCount,
            warningCount: 0,
            confirmationCount: server.confirmations.length,
            ...(server.confirmations[0]
              ? {
                  latestConfirmedBlueprintId: server.confirmations[0].blueprintId,
                  latestConfirmedRevision: server.confirmations[0].draftRevision,
                }
              : {}),
            isCurrentRevisionConfirmed: eligibility.isCurrentRevisionConfirmed,
            isEligibleForConfirmation: eligibility.eligible,
            createdAt: server.draft.createdAt,
            updatedAt: server.draft.updatedAt,
          },
        ],
      });
    }
    if (url === "/api/v1/exams/blueprint-drafts" && method === "POST") {
      const headers = new Headers(init?.headers);
      expect(headers.get(EXAM_INTENT_HEADER)).toBe(EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE);
      const candidate = makeCandidate();
      const now = "2026-12-19T14:00:00.000Z";
      server.draft = {
        id: candidate.id,
        sourceDocumentId: server.source.id,
        sourceFileName: server.source.fileName,
        extractionMode: "offline",
        revision: 1,
        originalCandidate: candidate,
        workingDraft: createWorkingDraftFromCandidate(candidate),
        reviewDecisions: [],
        createdAt: now,
        updatedAt: now,
      };
      return Response.json(
        {
          draft: server.draft,
          eligibility: computeMockEligibility(server.draft, server.confirmations),
          confirmations: server.confirmations.map(toSummary),
        },
        { status: 201 },
      );
    }
    if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "GET") {
      if (!server.draft) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Draft not found." } },
          { status: 404 },
        );
      }
      return Response.json({
        draft: server.draft,
        eligibility: computeMockEligibility(server.draft, server.confirmations),
        confirmations: server.confirmations.map(toSummary),
      });
    }
    if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "PUT") {
      if (server.failNextSaveStatus !== undefined) {
        const status = server.failNextSaveStatus;
        const message = server.failNextSaveMessage ?? "Save failed.";
        server.failNextSaveStatus = undefined;
        server.failNextSaveMessage = undefined;
        return Response.json({ error: { code: "HTTP_ERROR", message } }, { status });
      }
      const body = JSON.parse(String(init?.body)) as {
        expectedRevision: number;
        workingDraft: ExamBlueprintWorkingDraft;
        reviewDecisions: Array<{
          findingKey: string;
          status: "resolved" | "acknowledged";
          note: string;
          contextFingerprint: string;
        }>;
      };
      if (!server.draft || body.expectedRevision !== server.draft.revision) {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message: `This draft has a newer saved revision (revision ${server.draft?.revision ?? 0}).`,
            },
          },
          { status: 409 },
        );
      }
      const nextDecisions: ExamBlueprintReviewDecision[] = body.reviewDecisions.map((d) => ({
        ...d,
        findingIndex: 0,
        decidedAt: "2026-12-19T14:05:00.000Z",
      }));
      server.draft = {
        ...server.draft,
        revision: server.draft.revision + 1,
        workingDraft: body.workingDraft,
        reviewDecisions: nextDecisions,
        updatedAt: "2026-12-19T14:05:00.000Z",
      };
      return Response.json({
        draft: server.draft,
        eligibility: computeMockEligibility(server.draft, server.confirmations),
        confirmations: server.confirmations.map(toSummary),
      });
    }
    if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}/confirm` && method === "POST") {
      server.confirmCallCount += 1;
      if (server.confirmDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, server.confirmDelayMs));
      }
      if (!server.draft) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Draft not found." } },
          { status: 404 },
        );
      }
      const eligibility = computeMockEligibility(server.draft, server.confirmations);
      if (!eligibility.eligible) {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message: eligibility.blockers[0]?.message ?? "Ineligible.",
            },
          },
          { status: 422 },
        );
      }
      const bp = ExamBlueprintSchema.parse({
        id: CONFIRMED_BP_ID,
        title: server.draft.workingDraft.title.trim(),
        structuralSourceReferences: server.draft.originalCandidate.structuralSourceReferences,
        sections: server.draft.workingDraft.sections.map((s) => ({
          id: s.id,
          title: s.title.trim(),
          ...(s.instructions.trim() ? { instructions: s.instructions.trim() } : {}),
          answeringPolicy: { mode: "all" as const },
          items: s.items.map((item) =>
            item.kind === "question"
              ? {
                  id: item.id,
                  kind: "question" as const,
                  marksHundredths: Math.round(Number(item.rawMarks) * 100),
                }
              : item,
          ),
        })),
      });
      const marks = calculateExamBlueprintMarks(bp);
      const issue = server.draft.originalCandidate.extractionIssues[0]!;
      const record: ConfirmedExamBlueprintRecord = {
        blueprintId: CONFIRMED_BP_ID,
        draftId: server.draft.id,
        draftRevision: server.draft.revision,
        sourceDocumentId: server.draft.sourceDocumentId,
        sourceFileName: server.draft.sourceFileName,
        originalCandidateId: server.draft.originalCandidate.id,
        blueprint: bp,
        originalCandidate: server.draft.originalCandidate,
        reviewDecisionsSnapshot: server.draft.reviewDecisions.map((d) => ({
          findingKey: d.findingKey,
          findingIndex: d.findingIndex,
          findingCode: issue.code,
          findingSeverity: issue.severity,
          findingMessage: issue.message,
          ...(issue.targetId ? { targetId: issue.targetId } : {}),
          ...(issue.sourceReference ? { sourceReference: issue.sourceReference } : {}),
          ...(issue.evidenceText ? { evidenceText: issue.evidenceText } : {}),
          status: d.status,
          note: d.note,
          contextFingerprint: d.contextFingerprint,
          decidedAt: d.decidedAt,
        })),
        offeredMarksHundredths: marks.offeredMarksHundredths,
        requiredMarksHundredths: marks.requiredMarksHundredths,
        confirmedAt: "2026-12-19T14:10:00.000Z",
      };
      server.confirmations = [record, ...server.confirmations];
      return Response.json(
        {
          confirmation: record,
          draft: server.draft,
          eligibility: computeMockEligibility(server.draft, server.confirmations),
          confirmations: server.confirmations.map(toSummary),
        },
        { status: 201 },
      );
    }
    if (url === "/api/v1/exams/blueprints" && method === "GET") {
      return Response.json({ blueprints: server.confirmations.map(toSummary) });
    }
    if (url === `/api/v1/exams/blueprints/${CONFIRMED_BP_ID}` && method === "GET") {
      const found = server.confirmations.find((c) => c.blueprintId === CONFIRMED_BP_ID);
      if (!found) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Blueprint not found." } },
          { status: 404 },
        );
      }
      return Response.json({ confirmation: found });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ExamPage — PF-06.4A durable drafts, review decisions, and confirmation", () => {
  it("creates a saved draft, preserves unsaved edits after a failed save, reloads saved edits/decisions, and confirms a reviewed blueprint", async () => {
    const server: StatefulMockServer = {
      source: makeSource(),
      draft: null,
      confirmations: [],
      confirmCallCount: 0,
    };
    installStatefulMock(server);

    const firstRender = render(
      <MemoryRouter initialEntries={["/exam"]}>
        <ExamPage />
      </MemoryRouter>,
    );

    // Select source and create a durable draft
    const selectBtn = await screen.findByRole("button", {
      name: /select algorithms-final-2026\.pdf/i,
    });
    fireEvent.click(selectBtn);
    const createDraftBtn = await screen.findByRole("button", {
      name: /create saved draft \(offline\)/i,
    });
    fireEvent.click(createDraftBtn);

    // Loaded at Rev 1 with blocking finding unresolved and Confirm disabled
    expect(await screen.findByText(/Saved · Rev 1/i)).toBeVisible();
    const confirmButton = screen.getByRole("button", { name: /confirm blueprint \(rev 1\)/i });
    expect(confirmButton).toBeDisabled();

    // Edit Q2 marks to exact fractional 12.5 -> marks become 7.5 + 12.5 = 20 and state becomes unsaved
    const q2MarksInput = screen.getByLabelText(/Marks for Q2/i);
    fireEvent.change(q2MarksInput, { target: { value: "12.5" } });
    expect(screen.getByText(/Unsaved changes · Rev 1/i)).toBeVisible();

    // Resolve the blocking finding with an educator resolution note
    const noteInput = screen.getByLabelText(/educator resolution note/i);
    fireEvent.change(noteInput, {
      target: { value: "Verified Q2 marks on page 1 and corrected to 12.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: /mark resolved/i }));

    // Simulate a failed save (409 stale conflict) -> local edits & note MUST remain intact!
    server.failNextSaveStatus = 409;
    server.failNextSaveMessage = "This draft has a newer saved revision (revision 2).";
    const workspaceBar = screen.getByRole("region", { name: "Active blueprint workspace bar" });
    fireEvent.click(within(workspaceBar).getByRole("button", { name: /save draft/i }));

    expect(await screen.findByText(/Save conflict — newer revision exists/i)).toBeVisible();
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("12.5");
    expect(
      (screen.getByLabelText(/educator resolution note/i) as HTMLInputElement).value,
    ).toContain("corrected to 12.5");

    // Save succeeds cleanly -> Rev 2 saved, eligible for confirmation
    fireEvent.click(within(workspaceBar).getByRole("button", { name: /save draft/i }));
    expect(await screen.findByText(/Saved · Rev 2/i)).toBeVisible();

    // Simulate browser reload via ?draft=<DRAFT_ID> -> restores Q2 marks (12.5), original findings & review note
    firstRender.unmount();
    const reloadedRender = render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 2/i)).toBeVisible();
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("12.5");
    expect(screen.getByText(/The printed allocation is invalid\./i)).toBeVisible();
    expect(
      (screen.getByLabelText(/educator resolution note/i) as HTMLInputElement).value,
    ).toContain("corrected to 12.5");

    // Confirm blueprint (with double-click guard verified via confirmDelayMs)
    server.confirmDelayMs = 40;
    const readyConfirmBtn = screen.getByRole("button", { name: /confirm blueprint \(rev 2\)/i });
    expect(readyConfirmBtn).toBeEnabled();
    fireEvent.click(readyConfirmBtn);
    fireEvent.click(readyConfirmBtn);

    // Must not display confirmation success before backend responds; after 201, renders immutable read-only view
    const confirmedRegion = await screen.findByRole("region", {
      name: "Confirmed blueprint snapshot",
    });
    expect(within(confirmedRegion).getByText(/immutable persisted snapshot/i)).toBeVisible();
    expect(within(confirmedRegion).getAllByText(/Required: 20 marks/i).length).toBeGreaterThan(0);
    expect(within(confirmedRegion).getByText(/corrected to 12\.5/i)).toBeVisible();
    expect(server.confirmCallCount).toBe(1);

    // Reload directly to confirmed blueprint URL -> displays immutable read-only snapshot
    reloadedRender.unmount();
    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${CONFIRMED_BP_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("region", { name: "Confirmed blueprint snapshot" }),
    ).toBeVisible();
    expect(screen.getByText(/Read-only confirmed snapshot/i)).toBeVisible();

    // Opening working draft from confirmed view allows post-confirmation edits without altering confirmed snapshot
    fireEvent.click(screen.getByRole("button", { name: /open working draft/i }));
    expect(await screen.findByText(/Saved · Rev 2/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /revision 2 already confirmed/i })).toBeDisabled();
    expect(server.confirmations[0]?.requiredMarksHundredths).toBe(2000);
  });

  it("resumes a saved draft from the directory and flags outdated review decisions when a targeted question is edited", async () => {
    const candidate = makeCandidate();
    const validDraft = createWorkingDraftFromCandidate(candidate);
    const q2Slot = validDraft.sections[0]!.items[1]!;
    if (q2Slot.kind === "question") q2Slot.rawMarks = "12.5";

    const issue = candidate.extractionIssues[0]!;
    const findingKey = computeExamBlueprintFindingKey(issue, 0);
    const initialFp = computeExamBlueprintFindingContextFingerprint(validDraft, issue.targetId);

    const server: StatefulMockServer = {
      source: makeSource(),
      draft: {
        id: candidate.id,
        sourceDocumentId: DOC_ID,
        sourceFileName: "algorithms-final-2026.pdf",
        extractionMode: "offline",
        revision: 2,
        originalCandidate: candidate,
        workingDraft: validDraft,
        reviewDecisions: [
          {
            findingKey,
            findingIndex: 0,
            status: "resolved",
            note: "Initial resolution for 12.5 marks",
            contextFingerprint: initialFp,
            decidedAt: "2026-12-19T14:02:00.000Z",
          },
        ],
        createdAt: "2026-12-19T14:00:00.000Z",
        updatedAt: "2026-12-19T14:02:00.000Z",
      },
      confirmations: [],
      confirmCallCount: 0,
    };
    installStatefulMock(server);

    render(
      <MemoryRouter initialEntries={["/exam"]}>
        <ExamPage />
      </MemoryRouter>,
    );

    // Resume saved draft from the Saved working drafts list
    const resumeBtn = await screen.findByRole("button", { name: /resume draft/i });
    fireEvent.click(resumeBtn);

    expect(await screen.findByText(/Saved · Rev 2/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /confirm blueprint \(rev 2\)/i })).toBeEnabled();

    // Edit Q2 marks again -> decision immediately turns outdated locally and on backend after save
    fireEvent.change(screen.getByLabelText(/Marks for Q2/i), { target: { value: "15" } });
    expect(screen.getByText(/Outdated after edit · re-verify/i)).toBeVisible();

    const workspaceBar = screen.getByRole("region", { name: "Active blueprint workspace bar" });
    fireEvent.click(within(workspaceBar).getByRole("button", { name: /save draft/i }));

    expect(await screen.findByText(/Saved · Rev 3/i)).toBeVisible();
    // Confirm remains disabled because backend flagged the outdated blocking decision!
    expect(screen.getByRole("button", { name: /confirm blueprint \(rev 3\)/i })).toBeDisabled();
    expect(screen.getByText(/Re-verify blocking finding after draft edit\./i)).toBeVisible();

    // Re-verify resolution, save Rev 4 -> Confirm becomes enabled again!
    fireEvent.click(screen.getByRole("button", { name: /re-verify resolution/i }));
    fireEvent.click(within(workspaceBar).getByRole("button", { name: /save draft/i }));

    expect(await screen.findByText(/Saved · Rev 4/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i })).toBeEnabled();
  });

  it("PF064A-01A: locks active draft editing while another draft is loading so edits are never silently discarded", async () => {
    const draftAId = DRAFT_ID;
    const draftBId = "32000000-0000-4000-8000-000000000002";
    const source = makeSource();
    const candA = makeCandidate();
    const candB = ExamBlueprintCandidateSchema.parse({
      ...structuredClone(candA),
      id: draftBId,
      title: "Draft B — Compilers",
      extractionIssues: [],
    });
    const draftARecord: ExamBlueprintDraftRecord = {
      id: draftAId,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 1,
      originalCandidate: candA,
      workingDraft: createWorkingDraftFromCandidate(candA),
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:00:00.000Z",
    };
    const draftBRecord: ExamBlueprintDraftRecord = {
      id: draftBId,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 1,
      originalCandidate: candB,
      workingDraft: createWorkingDraftFromCandidate(candB),
      reviewDecisions: [],
      createdAt: "2026-12-19T14:01:00.000Z",
      updatedAt: "2026-12-19T14:01:00.000Z",
    };

    let draftBFetchCount = 0;
    const draftBResolvers: Array<(res: Response) => void> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/sources") {
        return Response.json({ sources: [] });
      }
      if (url === `/api/v1/sources/${DOC_ID}`) {
        return Response.json({ source });
      }
      if (url === "/api/v1/exams/blueprints") {
        return Response.json({ blueprints: [] });
      }
      if (url === "/api/v1/exams/blueprint-drafts") {
        return Response.json({
          drafts: [
            {
              id: draftAId,
              sourceDocumentId: DOC_ID,
              sourceFileName: source.fileName,
              title: draftARecord.workingDraft.title,
              extractionMode: "offline",
              revision: 1,
              blockingFindingCount: 1,
              unresolvedBlockingCount: 1,
              warningCount: 0,
              confirmationCount: 0,
              isCurrentRevisionConfirmed: false,
              isEligibleForConfirmation: false,
              createdAt: draftARecord.createdAt,
              updatedAt: draftARecord.updatedAt,
            },
            {
              id: draftBId,
              sourceDocumentId: DOC_ID,
              sourceFileName: source.fileName,
              title: draftBRecord.workingDraft.title,
              extractionMode: "offline",
              revision: 1,
              blockingFindingCount: 0,
              unresolvedBlockingCount: 0,
              warningCount: 0,
              confirmationCount: 0,
              isCurrentRevisionConfirmed: false,
              isEligibleForConfirmation: true,
              createdAt: draftBRecord.createdAt,
              updatedAt: draftBRecord.updatedAt,
            },
          ],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${draftAId}`) {
        return Response.json({
          draft: draftARecord,
          eligibility: computeMockEligibility(draftARecord, []),
          confirmations: [],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${draftBId}`) {
        draftBFetchCount += 1;
        return new Promise<Response>((resolve, reject) => {
          draftBResolvers.push(resolve);
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${draftAId}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 1/i)).toBeVisible();

    // Open picker so Saved working drafts directory is visible, then trigger loading Draft B
    fireEvent.click(screen.getByRole("button", { name: /change source/i }));
    const resumeButtons = await screen.findAllByRole("button", { name: /resume draft/i });
    fireEvent.click(resumeButtons[1]!);

    // While Draft B is loading, Draft A's editor inputs MUST be disabled (locked)
    expect(await screen.findByText(/Loading saved blueprint record/i)).toBeVisible();
    expect(screen.getByLabelText(/Marks for Q2/i)).toBeDisabled();

    // Cancelling the load unlocks Draft A cleanly and preserves Draft A's state
    fireEvent.click(screen.getByRole("button", { name: /cancel loading/i }));
    expect(await screen.findByText(/Loading saved blueprint record was cancelled/i)).toBeVisible();
    expect(screen.getByLabelText(/Marks for Q2/i)).toBeEnabled();
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final",
    );

    // Trigger loading Draft B again and resolve it cleanly
    const resumeAgain = screen.getAllByRole("button", { name: /resume draft/i });
    fireEvent.click(resumeAgain[1]!);
    await waitFor(() => {
      expect(draftBFetchCount).toBe(2);
    });
    draftBResolvers[1]!(
      Response.json({
        draft: draftBRecord,
        eligibility: computeMockEligibility(draftBRecord, []),
        confirmations: [],
      }),
    );
    await waitFor(() => {
      expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
        "Draft B — Compilers",
      );
    });
  });

  it("PF064A-01B: ignores a late save response from Draft A after switching to Draft B so Draft B is never overwritten", async () => {
    const draftAId = DRAFT_ID;
    const draftBId = "32000000-0000-4000-8000-000000000002";
    const source = makeSource();
    const candA = makeCandidate();
    const candB = ExamBlueprintCandidateSchema.parse({
      ...structuredClone(candA),
      id: draftBId,
      title: "Draft B — Networks",
      extractionIssues: [],
    });
    const draftARecord: ExamBlueprintDraftRecord = {
      id: draftAId,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 1,
      originalCandidate: candA,
      workingDraft: createWorkingDraftFromCandidate(candA),
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:00:00.000Z",
    };
    const draftBRecord: ExamBlueprintDraftRecord = {
      id: draftBId,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 1,
      originalCandidate: candB,
      workingDraft: createWorkingDraftFromCandidate(candB),
      reviewDecisions: [],
      createdAt: "2026-12-19T14:01:00.000Z",
      updatedAt: "2026-12-19T14:01:00.000Z",
    };

    let resolveLateSaveA!: (res: Response) => void;
    const lateSaveAPromise = new Promise<Response>((resolve) => {
      resolveLateSaveA = resolve;
    });

    let resolveDraftB!: (res: Response) => void;
    const draftBPromise = new Promise<Response>((resolve) => {
      resolveDraftB = resolve;
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === "/api/v1/exams/blueprint-drafts") {
        return Response.json({
          drafts: [
            {
              id: draftAId,
              sourceDocumentId: DOC_ID,
              sourceFileName: source.fileName,
              title: draftARecord.workingDraft.title,
              extractionMode: "offline",
              revision: 1,
              blockingFindingCount: 1,
              unresolvedBlockingCount: 1,
              warningCount: 0,
              confirmationCount: 0,
              isCurrentRevisionConfirmed: false,
              isEligibleForConfirmation: false,
              createdAt: draftARecord.createdAt,
              updatedAt: draftARecord.updatedAt,
            },
            {
              id: draftBId,
              sourceDocumentId: DOC_ID,
              sourceFileName: source.fileName,
              title: draftBRecord.workingDraft.title,
              extractionMode: "offline",
              revision: 1,
              blockingFindingCount: 0,
              unresolvedBlockingCount: 0,
              warningCount: 0,
              confirmationCount: 0,
              isCurrentRevisionConfirmed: false,
              isEligibleForConfirmation: true,
              createdAt: draftBRecord.createdAt,
              updatedAt: draftBRecord.updatedAt,
            },
          ],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${draftAId}` && method === "GET") {
        return Response.json({
          draft: draftARecord,
          eligibility: computeMockEligibility(draftARecord, []),
          confirmations: [],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${draftAId}` && method === "PUT") {
        return lateSaveAPromise;
      }
      if (url === `/api/v1/exams/blueprint-drafts/${draftBId}` && method === "GET") {
        return draftBPromise;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${draftAId}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 1/i)).toBeVisible();
    // Edit Draft A so Save draft is enabled, open directory, and start loading Draft B
    fireEvent.change(screen.getByLabelText(/Marks for Q2/i), { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: /change source/i }));
    const resumeButtons = await screen.findAllByRole("button", { name: /resume draft/i });

    const workspaceBar = screen.getByRole("region", { name: "Active blueprint workspace bar" });
    const saveBtn = within(workspaceBar).getByRole("button", { name: /save draft/i });

    // Confirm discarding unsaved Draft A edits to begin loading Draft B
    fireEvent.click(resumeButtons[1]!);
    const discardDialog = screen.getByRole("alertdialog");
    fireEvent.click(within(discardDialog).getByRole("button", { name: /discard & resume draft/i }));

    // While Draft B is loading, Save draft for Draft A MUST be disabled so a concurrent save cannot start!
    expect(saveBtn).toBeDisabled();

    // Resolve Draft B cleanly, then resolve any late save for Draft A -> Draft B MUST remain visible
    resolveDraftB(
      Response.json({
        draft: draftBRecord,
        eligibility: computeMockEligibility(draftBRecord, []),
        confirmations: [],
      }),
    );
    await waitFor(() => {
      expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
        "Draft B — Networks",
      );
    });

    const savedA: ExamBlueprintDraftRecord = {
      ...draftARecord,
      revision: 2,
      workingDraft: {
        ...draftARecord.workingDraft,
        title: "Late Saved Draft A",
      },
    };
    resolveLateSaveA(
      Response.json({
        draft: savedA,
        eligibility: computeMockEligibility(savedA, []),
        confirmations: [],
      }),
    );

    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Draft B — Networks",
    );
    expect(screen.queryByDisplayValue("Late Saved Draft A")).not.toBeInTheDocument();
  });

  it("PF064A-01C: prompts for discard confirmation when clicking Back to Dashboard with unsaved edits and preserves draft on cancel", async () => {
    const server: StatefulMockServer = {
      source: makeSource(),
      draft: null,
      confirmations: [],
      confirmCallCount: 0,
    };
    const cand = makeCandidate();
    server.draft = {
      id: DRAFT_ID,
      sourceDocumentId: DOC_ID,
      sourceFileName: server.source.fileName,
      extractionMode: "offline",
      revision: 1,
      originalCandidate: cand,
      workingDraft: createWorkingDraftFromCandidate(cand),
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:00:00.000Z",
    };
    installStatefulMock(server);

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <Routes>
          <Route path="/" element={<h1>Dashboard Home</h1>} />
          <Route path="/exam" element={<ExamPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 1/i)).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Marks for Q2/i), { target: { value: "12.5" } });
    expect(screen.getByText(/Unsaved changes · Rev 1/i)).toBeVisible();

    // Click Back to Dashboard -> must intercept and show discard confirmation dialog!
    fireEvent.click(screen.getByRole("link", { name: /back to dashboard/i }));
    expect(screen.queryByRole("heading", { name: "Dashboard Home" })).not.toBeInTheDocument();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeVisible();

    // Cancelling ("Keep editing") stays on /exam and preserves local edit 12.5
    fireEvent.click(within(dialog).getByRole("button", { name: /keep editing/i }));
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("12.5");

    // Clicking Back to Dashboard again and confirming discard navigates cleanly to Dashboard
    fireEvent.click(screen.getByRole("link", { name: /back to dashboard/i }));
    const confirmDialog = screen.getByRole("alertdialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: /discard/i }));
    expect(await screen.findByRole("heading", { name: "Dashboard Home" })).toBeVisible();
  });

  it("PF064A-02: never displays 'Revision 4 already confirmed' when confirmation fails with 409 because another client confirmed Revision 5", async () => {
    const source = makeSource();
    const cand = ExamBlueprintCandidateSchema.parse({
      ...makeCandidate(),
      extractionIssues: [],
    });
    const rev4Working = createWorkingDraftFromCandidate(cand);
    const q2Rev4 = rev4Working.sections[0]!.items[1]!;
    if (q2Rev4.kind === "question") q2Rev4.rawMarks = "12.5";

    const rev4Record: ExamBlueprintDraftRecord = {
      id: DRAFT_ID,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 4,
      originalCandidate: cand,
      workingDraft: rev4Working,
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:04:00.000Z",
    };

    const rev5Working = structuredClone(rev4Working);
    rev5Working.title = "Algorithms Final (Rev 5 from another tab)";
    const rev5Record: ExamBlueprintDraftRecord = {
      ...rev4Record,
      revision: 5,
      workingDraft: rev5Working,
      updatedAt: "2026-12-19T14:05:00.000Z",
    };

    const rev5ConfirmedSummary: ConfirmedExamBlueprintSummary = {
      blueprintId: CONFIRMED_BP_ID,
      draftId: DRAFT_ID,
      draftRevision: 5,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      originalCandidateId: DRAFT_ID,
      title: rev5Working.title,
      sectionCount: 1,
      leafCount: 2,
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
      confirmedAt: "2026-12-19T14:05:30.000Z",
    };

    let getCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "GET") {
        getCount += 1;
        if (getCount === 1) {
          return Response.json({
            draft: rev4Record,
            eligibility: computeMockEligibility(rev4Record, []),
            confirmations: [],
          });
        }
        // Subsequent GET returns Rev 5 (already confirmed!)
        return Response.json({
          draft: rev5Record,
          eligibility: {
            ...computeMockEligibility(rev5Record, []),
            eligible: false,
            isCurrentRevisionConfirmed: true,
            blockers: [
              {
                code: "ALREADY_CONFIRMED_REVISION",
                category: "lifecycle",
                targetId: DRAFT_ID,
                message: "Revision 5 has already been confirmed.",
              },
            ],
          },
          confirmations: [rev5ConfirmedSummary],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}/confirm` && method === "POST") {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message:
                "This draft has a newer saved revision (revision 5; expected 4). Reload the latest saved draft before saving or confirming.",
            },
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 4/i)).toBeVisible();
    const confirmBtn = screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i });
    fireEvent.click(confirmBtn);

    // Must show stale revision conflict error and NEVER claim "Revision 4 already confirmed" or "Rev 4 confirmed"!
    expect(await screen.findByText(/Newer saved revision exists \(Revision 5\)/i)).toBeVisible();
    expect(screen.queryByText(/Revision 4 already confirmed/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Rev 4 confirmed/i)).not.toBeInTheDocument();
    // Workspace remains at Rev 4 until user explicitly reloads Rev 5
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final",
    );
    // Explicit reload action brings workspace coherently to Rev 5
    const reloadBtn = screen.getByRole("button", { name: /reload latest/i });
    fireEvent.click(reloadBtn);
    expect(await screen.findByText(/Saved · Rev 5/i)).toBeVisible();
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final (Rev 5 from another tab)",
    );
    expect(screen.getByRole("button", { name: /revision 5 already confirmed/i })).toBeDisabled();
  });

  it("PF-06.4A-R1 audit clarity: marks a frozen warning decision recorded before a later edit as 'Acknowledged (prior edit)'", async () => {
    const source = makeSource();
    const cand = ExamBlueprintCandidateSchema.parse({
      ...makeCandidate(),
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Verify the basis of the printed total.",
          targetId: Q2,
        },
      ],
    });
    const bp = ExamBlueprintSchema.parse({
      id: CONFIRMED_BP_ID,
      title: "Algorithms Final",
      structuralSourceReferences: [{ documentId: DOC_ID }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            { id: Q1, kind: "question", marksHundredths: 750 },
            { id: Q2, kind: "question", marksHundredths: 1250 },
          ],
        },
      ],
    });
    const issue = cand.extractionIssues[0]!;
    const findingKey = computeExamBlueprintFindingKey(issue, 0);
    // Fingerprint recorded when Q2 was empty (before it was edited to 12.5)
    const staleWarningFp = computeExamBlueprintFindingContextFingerprint(
      createWorkingDraftFromCandidate(cand),
      Q2,
    );

    const record: ConfirmedExamBlueprintRecord = {
      blueprintId: CONFIRMED_BP_ID,
      draftId: DRAFT_ID,
      draftRevision: 2,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      originalCandidateId: DRAFT_ID,
      blueprint: bp,
      originalCandidate: cand,
      reviewDecisionsSnapshot: [
        {
          findingKey,
          findingIndex: 0,
          findingCode: issue.code,
          findingSeverity: issue.severity,
          findingMessage: issue.message,
          targetId: Q2,
          status: "acknowledged",
          note: "Checked initial printed total",
          contextFingerprint: staleWarningFp,
          decidedAt: "2026-12-19T14:01:00.000Z",
        },
      ],
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
      confirmedAt: "2026-12-19T14:05:00.000Z",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === `/api/v1/exams/blueprints/${CONFIRMED_BP_ID}`) {
        return Response.json({ confirmation: record });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?blueprint=${CONFIRMED_BP_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Acknowledged \(prior edit\)/i)).toBeVisible();
    expect(screen.getByText(/recorded against an earlier draft state/i)).toBeVisible();
  });

  it("PF064A-01 (R2): requires discard confirmation before reloading latest revision when a stale confirmation workspace has unsaved edits, and preserves local work on cancel or reload failure", async () => {
    const source = makeSource();
    const cand = ExamBlueprintCandidateSchema.parse({
      ...makeCandidate(),
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Double-check section time allocation.",
          targetId: SEC_A,
        },
      ],
    });
    const rev4Working = createWorkingDraftFromCandidate(cand);
    const q2Rev4 = rev4Working.sections[0]!.items[1]!;
    if (q2Rev4.kind === "question") q2Rev4.rawMarks = "12.5";
    const rev4Record: ExamBlueprintDraftRecord = {
      id: DRAFT_ID,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 4,
      originalCandidate: cand,
      workingDraft: rev4Working,
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:04:00.000Z",
    };

    const rev5Working = structuredClone(rev4Working);
    rev5Working.title = "Algorithms Final (Rev 5 confirmed)";
    const rev5Record: ExamBlueprintDraftRecord = {
      ...rev4Record,
      revision: 5,
      workingDraft: rev5Working,
      updatedAt: "2026-12-19T14:05:00.000Z",
    };
    const rev5ConfirmedSummary: ConfirmedExamBlueprintSummary = {
      blueprintId: CONFIRMED_BP_ID,
      draftId: DRAFT_ID,
      draftRevision: 5,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      originalCandidateId: DRAFT_ID,
      title: rev5Working.title,
      sectionCount: 1,
      leafCount: 2,
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
      confirmedAt: "2026-12-19T14:05:30.000Z",
    };

    let draftGetCount = 0;
    let resolveCancelledReload: ((res: Response) => void) | undefined;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "GET") {
        draftGetCount += 1;
        // 1: initial load Rev 4
        if (draftGetCount === 1) {
          return Response.json({
            draft: rev4Record,
            eligibility: computeMockEligibility(rev4Record, []),
            confirmations: [],
          });
        }
        // 2: post-409 stale inspection returns Rev 5 confirmed
        if (draftGetCount === 2) {
          return Response.json({
            draft: rev5Record,
            eligibility: {
              ...computeMockEligibility(rev5Record, []),
              eligible: false,
              isCurrentRevisionConfirmed: true,
              blockers: [
                {
                  code: "ALREADY_CONFIRMED_REVISION",
                  category: "lifecycle",
                  targetId: DRAFT_ID,
                  message: "Revision 5 has already been confirmed.",
                },
              ],
            },
            confirmations: [rev5ConfirmedSummary],
          });
        }
        // 3: first explicit reload fails (HTTP 500)
        if (draftGetCount === 3) {
          return Response.json(
            {
              error: {
                code: "INTERNAL_ERROR",
                message: "Simulated reload failure from SQLite.",
              },
            },
            { status: 500 },
          );
        }
        // 4: second explicit reload hangs until cancelled by educator
        if (draftGetCount === 4) {
          return new Promise<Response>((resolve, reject) => {
            resolveCancelledReload = resolve;
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        // 5: final explicit reload succeeds with Rev 5 confirmed
        return Response.json({
          draft: rev5Record,
          eligibility: {
            ...computeMockEligibility(rev5Record, []),
            eligible: false,
            isCurrentRevisionConfirmed: true,
            blockers: [
              {
                code: "ALREADY_CONFIRMED_REVISION",
                category: "lifecycle",
                targetId: DRAFT_ID,
                message: "Revision 5 has already been confirmed.",
              },
            ],
          },
          confirmations: [rev5ConfirmedSummary],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}/confirm` && method === "POST") {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message:
                "This draft has a newer saved revision (revision 5; expected 4). Reload the latest saved draft before saving or confirming.",
            },
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 4/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i }));
    expect(await screen.findByText(/Newer saved revision exists \(Revision 5\)/i)).toBeVisible();
    expect(draftGetCount).toBe(2);

    // Educator edits title, marks, and records a review decision + note while viewing stale Rev 4
    fireEvent.change(screen.getByLabelText(/Examination title/i), {
      target: { value: "Algorithms Final — local Rev 4 notes" },
    });
    fireEvent.change(screen.getByLabelText(/Marks for Q2/i), { target: { value: "15" } });
    fireEvent.change(screen.getByLabelText(/Educator review note \(optional\)/i), {
      target: { value: "Unsaved local Rev 4 review note" },
    });
    const acknowledgeButtons = screen.getAllByRole("button", { name: /^acknowledge$/i });
    fireEvent.click(acknowledgeButtons[0]!);

    // Clicking Reload latest revision MUST open discard confirmation instead of silently replacing local edits
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    const dialog = await screen.findByRole("alertdialog", {
      name: /confirm discarding unsaved draft edits/i,
    });
    expect(dialog).toBeVisible();
    expect(draftGetCount).toBe(2);

    // Keep editing cancels replacement and preserves local marks, metadata, and review decisions
    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    expect(
      screen.queryByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).not.toBeInTheDocument();
    expect(draftGetCount).toBe(2);
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final — local Rev 4 notes",
    );
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("15");
    expect(screen.getByText(/^Acknowledged$/i)).toBeVisible();
    expect(
      (screen.getByLabelText(/Educator review note \(optional\)/i) as HTMLInputElement).value,
    ).toBe("Unsaved local Rev 4 review note");

    // Explicitly confirming discard initiates reload; if reload fails, local draft remains intact
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Simulated reload failure from SQLite/i)).toBeVisible();
    expect(draftGetCount).toBe(3);
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final — local Rev 4 notes",
    );
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("15");
    expect(screen.getByText(/^Acknowledged$/i)).toBeVisible();
    expect(
      (screen.getByLabelText(/Educator review note \(optional\)/i) as HTMLInputElement).value,
    ).toBe("Unsaved local Rev 4 review note");

    // Cancelling an in-flight reload also preserves local edits
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Loading saved blueprint record/i)).toBeVisible();
    expect(resolveCancelledReload).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /cancel loading/i }));
    expect(await screen.findByText(/Loading saved blueprint record was cancelled/i)).toBeVisible();
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final — local Rev 4 notes",
    );
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("15");

    // Final accepted discard & reload coherently updates draft, revision, eligibility, and confirmations
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Saved · Rev 5/i)).toBeVisible();
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final (Rev 5 confirmed)",
    );
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("12.5");
    expect(screen.getByRole("button", { name: /revision 5 already confirmed/i })).toBeDisabled();
    // Discarded review note input must reset to the newly loaded revision's note (empty on Rev 5)
    expect(
      (screen.getByLabelText(/Educator review note \(optional\)/i) as HTMLInputElement).value,
    ).toBe("");
  });

  it("PF064A-01 (R2): requires discard confirmation before stale-save Reload latest saved revision replaces unsaved edits", async () => {
    const source = makeSource();
    const cand = ExamBlueprintCandidateSchema.parse({
      ...makeCandidate(),
      extractionIssues: [],
    });
    const rev1Working = createWorkingDraftFromCandidate(cand);
    const q2Rev1 = rev1Working.sections[0]!.items[1]!;
    if (q2Rev1.kind === "question") q2Rev1.rawMarks = "12.5";
    const rev1Record: ExamBlueprintDraftRecord = {
      id: DRAFT_ID,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 1,
      originalCandidate: cand,
      workingDraft: rev1Working,
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:00:00.000Z",
    };
    const rev2Working = structuredClone(rev1Working);
    rev2Working.title = "Algorithms Final (Rev 2 server)";
    const rev2Record: ExamBlueprintDraftRecord = {
      ...rev1Record,
      revision: 2,
      workingDraft: rev2Working,
      updatedAt: "2026-12-19T14:02:00.000Z",
    };

    let draftGetCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "GET") {
        draftGetCount += 1;
        const rec = draftGetCount === 1 ? rev1Record : rev2Record;
        return Response.json({
          draft: rec,
          eligibility: computeMockEligibility(rec, []),
          confirmations: [],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "PUT") {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message: "Stale revision (expected 1, current 2).",
            },
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 1/i)).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Examination title/i), {
      target: { value: "Algorithms Final — local conflicting edit" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^save draft$/i })[0]!);
    expect(await screen.findByText(/Save conflict — newer revision exists/i)).toBeVisible();

    // Clicking Reload latest saved revision must ask before discarding the unsaved edit
    fireEvent.click(screen.getByRole("button", { name: /reload latest saved revision/i }));
    expect(
      await screen.findByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).toBeVisible();
    expect(draftGetCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final — local conflicting edit",
    );

    // Accepting discard reloads Rev 2 cleanly
    fireEvent.click(screen.getByRole("button", { name: /reload latest saved revision/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Saved · Rev 2/i)).toBeVisible();
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final (Rev 2 server)",
    );
  });

  it("PF064A-01 (R3): guards Blueprint preview Reload latest revision consistently with Review & edit for dirty and clean workspaces and resets discarded review notes", async () => {
    const source = makeSource();
    const cand = ExamBlueprintCandidateSchema.parse({
      ...makeCandidate(),
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Double-check section time allocation.",
          targetId: SEC_A,
        },
      ],
    });
    const rev4Working = createWorkingDraftFromCandidate(cand);
    const q2Rev4 = rev4Working.sections[0]!.items[1]!;
    if (q2Rev4.kind === "question") q2Rev4.rawMarks = "12.5";
    const rev4Record: ExamBlueprintDraftRecord = {
      id: DRAFT_ID,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 4,
      originalCandidate: cand,
      workingDraft: rev4Working,
      reviewDecisions: [],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:04:00.000Z",
    };

    const rev5Working = structuredClone(rev4Working);
    rev5Working.title = "Algorithms Final (Rev 5 confirmed)";
    const rev5Record: ExamBlueprintDraftRecord = {
      ...rev4Record,
      revision: 5,
      workingDraft: rev5Working,
      reviewDecisions: [],
      updatedAt: "2026-12-19T14:05:00.000Z",
    };
    const rev5ConfirmedSummary: ConfirmedExamBlueprintSummary = {
      blueprintId: CONFIRMED_BP_ID,
      draftId: DRAFT_ID,
      draftRevision: 5,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      originalCandidateId: DRAFT_ID,
      title: rev5Working.title,
      sectionCount: 1,
      leafCount: 2,
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
      confirmedAt: "2026-12-19T14:05:30.000Z",
    };

    let draftGetCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "GET") {
        draftGetCount += 1;
        if (draftGetCount === 1) {
          return Response.json({
            draft: rev4Record,
            eligibility: computeMockEligibility(rev4Record, []),
            confirmations: [],
          });
        }
        return Response.json({
          draft: rev5Record,
          eligibility: {
            ...computeMockEligibility(rev5Record, []),
            eligible: false,
            isCurrentRevisionConfirmed: true,
            blockers: [
              {
                code: "ALREADY_CONFIRMED_REVISION",
                category: "lifecycle",
                targetId: DRAFT_ID,
                message: "Revision 5 has already been confirmed.",
              },
            ],
          },
          confirmations: [rev5ConfirmedSummary],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}/confirm` && method === "POST") {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message:
                "This draft has a newer saved revision (revision 5; expected 4). Reload the latest saved draft before saving or confirming.",
            },
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    // Part A: Dirty workspace across Review & edit AND Blueprint preview
    const viewA = render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 4/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i }));
    expect(await screen.findByText(/Newer saved revision exists \(Revision 5\)/i)).toBeVisible();
    expect(draftGetCount).toBe(2);

    // Edit title, marks, and review decision + note on Review & edit
    fireEvent.change(screen.getByLabelText(/Examination title/i), {
      target: { value: "Algorithms Final — dirty R3 edit" },
    });
    fireEvent.change(screen.getByLabelText(/Marks for Q2/i), { target: { value: "15" } });
    fireEvent.change(screen.getByLabelText(/Educator review note \(optional\)/i), {
      target: { value: "Discarded note from Rev 4" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^acknowledge$/i })[0]!);

    // 1. Review & edit dirty reload -> Keep editing preserves edits
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    expect(
      await screen.findByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).toBeVisible();
    expect(draftGetCount).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final — dirty R3 edit",
    );

    // 2. Switch to Blueprint preview and click Reload latest revision -> MUST show discard confirmation
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    expect(
      await screen.findByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).toBeVisible();
    expect(draftGetCount).toBe(2);

    // Keep editing from Blueprint preview preserves local edits when returning to Review & edit
    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final — dirty R3 edit",
    );
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("15");
    expect(
      (screen.getByLabelText(/Educator review note \(optional\)/i) as HTMLInputElement).value,
    ).toBe("Discarded note from Rev 4");

    // 3. Explicit discard from Blueprint preview reloads Rev 5 coherently and clears discarded note
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Saved · Rev 5/i)).toBeVisible();
    expect((screen.getByLabelText(/Examination title/i) as HTMLInputElement).value).toBe(
      "Algorithms Final (Rev 5 confirmed)",
    );
    expect((screen.getByLabelText(/Marks for Q2/i) as HTMLInputElement).value).toBe("12.5");
    expect(screen.getByRole("button", { name: /revision 5 already confirmed/i })).toBeDisabled();
    expect(
      (screen.getByLabelText(/Educator review note \(optional\)/i) as HTMLInputElement).value,
    ).toBe("");

    viewA.unmount();

    // Part B: Clean stale workspace reloads directly from Blueprint preview without unnecessary confirmation
    draftGetCount = 0;
    render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Saved · Rev 4/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i }));
    expect(await screen.findByText(/Newer saved revision exists \(Revision 5\)/i)).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    expect(
      screen.queryByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).not.toBeInTheDocument();
    expect(await screen.findByText(/Saved · Rev 5/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /revision 5 already confirmed/i })).toBeDisabled();
  });

  it("PF064A-01 (R4): protects unrecorded pending review-note edits across stale reloads, tab switches, multiple findings, clear/restore, failed/cancelled reloads, and transition to recorded decisions", async () => {
    const source = makeSource();
    const cand = ExamBlueprintCandidateSchema.parse({
      ...makeCandidate(),
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Check section cover time allocation.",
          targetId: SEC_A,
        },
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Check Q1 printed mark wording.",
          targetId: Q1,
        },
      ],
    });
    const rev4Working = createWorkingDraftFromCandidate(cand);
    const q2Rev4 = rev4Working.sections[0]!.items[1]!;
    if (q2Rev4.kind === "question") q2Rev4.rawMarks = "12.5";

    const issue0 = cand.extractionIssues[0]!;
    const issue0Key = computeExamBlueprintFindingKey(issue0, 0);
    const issue0Fp = computeExamBlueprintFindingContextFingerprint(rev4Working, SEC_A);

    const rev4Record: ExamBlueprintDraftRecord = {
      id: DRAFT_ID,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      extractionMode: "offline",
      revision: 4,
      originalCandidate: cand,
      workingDraft: rev4Working,
      reviewDecisions: [
        {
          findingKey: issue0Key,
          findingIndex: 0,
          status: "acknowledged",
          note: "Existing saved note on section",
          contextFingerprint: issue0Fp,
          decidedAt: "2026-12-19T14:03:00.000Z",
        },
      ],
      createdAt: "2026-12-19T14:00:00.000Z",
      updatedAt: "2026-12-19T14:04:00.000Z",
    };

    const rev5Working = structuredClone(rev4Working);
    rev5Working.title = "Algorithms Final (Rev 5 confirmed)";
    const rev5Record: ExamBlueprintDraftRecord = {
      ...rev4Record,
      revision: 5,
      workingDraft: rev5Working,
      reviewDecisions: [
        {
          findingKey: issue0Key,
          findingIndex: 0,
          status: "acknowledged",
          note: "Rev 5 persisted section note",
          contextFingerprint: issue0Fp,
          decidedAt: "2026-12-19T14:05:00.000Z",
        },
      ],
      updatedAt: "2026-12-19T14:05:00.000Z",
    };
    const rev5ConfirmedSummary: ConfirmedExamBlueprintSummary = {
      blueprintId: CONFIRMED_BP_ID,
      draftId: DRAFT_ID,
      draftRevision: 5,
      sourceDocumentId: DOC_ID,
      sourceFileName: source.fileName,
      originalCandidateId: DRAFT_ID,
      title: rev5Working.title,
      sectionCount: 1,
      leafCount: 2,
      offeredMarksHundredths: 2000,
      requiredMarksHundredths: 2000,
      confirmedAt: "2026-12-19T14:05:30.000Z",
    };

    let draftGetCount = 0;
    let resolveCancelledReload: ((res: Response) => void) | undefined;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === `/api/v1/sources/${DOC_ID}`) return Response.json({ source });
      if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
      if (url === "/api/v1/exams/blueprints") return Response.json({ blueprints: [] });
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}` && method === "GET") {
        draftGetCount += 1;
        if (draftGetCount === 1) {
          return Response.json({
            draft: rev4Record,
            eligibility: computeMockEligibility(rev4Record, []),
            confirmations: [],
          });
        }
        if (draftGetCount === 2) {
          return Response.json({
            draft: rev5Record,
            eligibility: {
              ...computeMockEligibility(rev5Record, []),
              eligible: false,
              isCurrentRevisionConfirmed: true,
              blockers: [
                {
                  code: "ALREADY_CONFIRMED_REVISION",
                  category: "lifecycle",
                  targetId: DRAFT_ID,
                  message: "Revision 5 has already been confirmed.",
                },
              ],
            },
            confirmations: [rev5ConfirmedSummary],
          });
        }
        if (draftGetCount === 3) {
          return Response.json(
            {
              error: {
                code: "INTERNAL_ERROR",
                message: "Simulated reload failure while pending note exists.",
              },
            },
            { status: 500 },
          );
        }
        if (draftGetCount === 4) {
          return new Promise<Response>((resolve, reject) => {
            resolveCancelledReload = resolve;
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        return Response.json({
          draft: rev5Record,
          eligibility: {
            ...computeMockEligibility(rev5Record, []),
            eligible: false,
            isCurrentRevisionConfirmed: true,
            blockers: [
              {
                code: "ALREADY_CONFIRMED_REVISION",
                category: "lifecycle",
                targetId: DRAFT_ID,
                message: "Revision 5 has already been confirmed.",
              },
            ],
          },
          confirmations: [rev5ConfirmedSummary],
        });
      }
      if (url === `/api/v1/exams/blueprint-drafts/${DRAFT_ID}/confirm` && method === "POST") {
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message:
                "This draft has a newer saved revision (revision 5; expected 4). Reload the latest saved draft before saving or confirming.",
            },
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(
      <MemoryRouter initialEntries={[`/exam?draft=${DRAFT_ID}`]}>
        <ExamPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Saved · Rev 4/i)).toBeVisible();
    const getNoteInputs = () =>
      screen.getAllByLabelText(/Educator review note \(optional\)/i) as HTMLInputElement[];

    expect(getNoteInputs()[0]!.value).toBe("Existing saved note on section");
    expect(getNoteInputs()[1]!.value).toBe("");

    // 1. Typing only a pending note (without Acknowledge/Mark resolved) marks workspace unsaved,
    //    disables Confirm blueprint, and keeps Save draft disabled (does not imply persistence).
    fireEvent.change(getNoteInputs()[1]!, { target: { value: "Pending Q1 note" } });
    expect(screen.getByText(/Unsaved changes · Rev 4/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /^save draft$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i })).toBeDisabled();

    // 2. Restoring the original note text clears the pending dirty state cleanly.
    fireEvent.change(getNoteInputs()[1]!, { target: { value: "" } });
    expect(screen.getByText(/Saved · Rev 4/i)).toBeVisible();
    expect(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i })).toBeEnabled();

    // 3. Clearing an existing saved note also marks workspace unsaved; restoring it clears dirty state.
    fireEvent.change(getNoteInputs()[0]!, { target: { value: "" } });
    expect(screen.getByText(/Unsaved changes · Rev 4/i)).toBeVisible();
    fireEvent.change(getNoteInputs()[0]!, { target: { value: "Existing saved note on section" } });
    expect(screen.getByText(/Saved · Rev 4/i)).toBeVisible();

    // 4. Establish stale confirmation conflict (409 against Rev 5) while clean.
    fireEvent.click(screen.getByRole("button", { name: /confirm blueprint \(rev 4\)/i }));
    expect(await screen.findByText(/Newer saved revision exists \(Revision 5\)/i)).toBeVisible();
    expect(draftGetCount).toBe(2);

    // 5. Multiple pending note edits tracked independently (without recording either decision).
    fireEvent.change(getNoteInputs()[0]!, { target: { value: "Edited section note (pending)" } });
    fireEvent.change(getNoteInputs()[1]!, { target: { value: "Pending Q1 note only" } });

    // Restoring finding 0 still leaves finding 1 pending.
    fireEvent.change(getNoteInputs()[0]!, { target: { value: "Existing saved note on section" } });

    // 6. Exact R4 reproduction: click Reload latest revision with ONLY a pending review note ->
    //    MUST show discard confirmation alertdialog instead of silently discarding!
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    expect(
      await screen.findByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).toBeVisible();
    expect(draftGetCount).toBe(2);

    // Keep editing preserves pending note text.
    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    expect(getNoteInputs()[1]!.value).toBe("Pending Q1 note only");

    // 7. Switching to Blueprint preview and back preserves pending note and guards Preview reload.
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    expect(
      await screen.findByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
    ).toBeVisible();
    expect(draftGetCount).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    expect(getNoteInputs()[1]!.value).toBe("Pending Q1 note only");

    // 8. Failed reload (HTTP 500) preserves pending note text.
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(
      await screen.findByText(/Simulated reload failure while pending note exists/i),
    ).toBeVisible();
    expect(draftGetCount).toBe(3);
    expect(getNoteInputs()[1]!.value).toBe("Pending Q1 note only");

    // 9. Cancelled reload preserves pending note text.
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Loading saved blueprint record/i)).toBeVisible();
    expect(resolveCancelledReload).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /cancel loading/i }));
    expect(await screen.findByText(/Loading saved blueprint record was cancelled/i)).toBeVisible();
    expect(getNoteInputs()[1]!.value).toBe("Pending Q1 note only");

    // 10. Transition from pending note to recorded decision enables Save draft and keeps note.
    const acknowledgeButtons = screen.getAllByRole("button", { name: /^acknowledge$/i });
    fireEvent.click(acknowledgeButtons[acknowledgeButtons.length - 1]!);
    expect(screen.getByRole("button", { name: /^save draft$/i })).toBeEnabled();
    expect(getNoteInputs()[1]!.value).toBe("Pending Q1 note only");

    // 11. Explicit discard reloads Rev 5 coherently and restores Rev 5's note state.
    fireEvent.click(screen.getByRole("button", { name: /reload latest revision \(rev 5\)/i }));
    fireEvent.click(await screen.findByRole("button", { name: /discard edits & reload latest/i }));
    expect(await screen.findByText(/Saved · Rev 5/i)).toBeVisible();
    expect(getNoteInputs()[0]!.value).toBe("Rev 5 persisted section note");
    expect(getNoteInputs()[1]!.value).toBe("");
    expect(screen.getByRole("button", { name: /revision 5 already confirmed/i })).toBeDisabled();
  });
});
