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
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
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
});
