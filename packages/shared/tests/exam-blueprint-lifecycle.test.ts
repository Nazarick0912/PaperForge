import { describe, expect, it } from "vitest";
import {
  ConfirmExamBlueprintDraftRequestSchema,
  CreateExamBlueprintDraftRequestSchema,
  EXAM_BLUEPRINT_DRAFT_LIMITS,
  ExamBlueprintCandidateSchema,
  ExamBlueprintWorkingDraftSchema,
  SaveExamBlueprintDraftRequestSchema,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  createWorkingDraftFromCandidate,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionIssue,
} from "../src/index.js";

const DOC_ID = "10000000-0000-4000-8000-000000000001";
const SEG_ID = "10000000-0000-4000-8000-000000000002";
const CAND_ID = "10000000-0000-4000-8000-000000000010";
const SEC_A = "10000000-0000-4000-8000-000000000020";
const SEC_B = "10000000-0000-4000-8000-000000000021";
const Q1 = "10000000-0000-4000-8000-000000000031";
const Q2 = "10000000-0000-4000-8000-000000000032";
const G3 = "10000000-0000-4000-8000-000000000033";
const Q3A = "10000000-0000-4000-8000-000000000034";

function makeCandidate(): ExamBlueprintCandidate {
  return ExamBlueprintCandidateSchema.parse({
    id: CAND_ID,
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
      {
        id: SEC_B,
        title: "Section B",
        answeringPolicy: { mode: "choose", requiredCount: 1 },
        items: [
          {
            id: G3,
            kind: "group",
            children: [{ id: Q3A, kind: "question", marksHundredths: 1000 }],
          },
        ],
      },
    ],
    extractionIssues: [
      {
        code: "MISSING_MARKS",
        severity: "blocking",
        message: "Confirm this leaf's marks.",
        targetId: Q2,
        sourceReference: { documentId: DOC_ID, segmentId: SEG_ID },
        evidenceText: "Q2 Analyze complexity",
      },
      {
        code: "INVALID_CHOICE_RULE",
        severity: "blocking",
        message: "Invalid number of required alternatives.",
        targetId: SEC_B,
      },
    ],
  });
}

describe("PF-06.4A shared exam blueprint lifecycle contracts", () => {
  it("converts an ExamBlueprintCandidate into a valid working draft preserving UUIDs and exact fractional marks", () => {
    const candidate = makeCandidate();
    const draft = createWorkingDraftFromCandidate(candidate);

    expect(ExamBlueprintWorkingDraftSchema.parse(draft)).toEqual(draft);
    expect(draft.id).toBe(CAND_ID);
    expect(draft.sections[0]?.id).toBe(SEC_A);
    expect(draft.sections[0]?.items[0]).toMatchObject({ id: Q1, rawMarks: "7.5" });
    expect(draft.sections[0]?.items[1]).toMatchObject({ id: Q2, rawMarks: "" });
    expect(draft.sections[1]?.policyMode).toBe("choose");
    expect(draft.sections[1]?.rawRequiredCount).toBe("1");
  });

  it("allows incomplete/invalid raw mark and policy inputs while enforcing strict bounds and UUID uniqueness", () => {
    const candidate = makeCandidate();
    const draft = createWorkingDraftFromCandidate(candidate);

    const incomplete = {
      ...draft,
      title: "",
      sections: [
        {
          ...draft.sections[0]!,
          policyMode: "unset" as const,
          rawRequiredCount: "not-a-number",
          items: [
            { id: Q1, kind: "question" as const, rawMarks: "-5.123", guidance: "" },
            { id: Q2, kind: "question" as const, rawMarks: "", guidance: "" },
          ],
        },
      ],
    };
    expect(ExamBlueprintWorkingDraftSchema.safeParse(incomplete).success).toBe(true);

    // Reject duplicate UUIDs case-insensitively
    const duplicateId = {
      ...draft,
      sections: [
        {
          ...draft.sections[0]!,
          items: [
            { id: Q1, kind: "question" as const, rawMarks: "5", guidance: "" },
            { id: Q1.toUpperCase(), kind: "question" as const, rawMarks: "5", guidance: "" },
          ],
        },
      ],
    };
    expect(ExamBlueprintWorkingDraftSchema.safeParse(duplicateId).success).toBe(false);

    // Reject oversized raw input or text fields
    const oversizedRaw = {
      ...draft,
      sections: [
        {
          ...draft.sections[0]!,
          items: [
            {
              id: Q1,
              kind: "question" as const,
              rawMarks: "1".repeat(EXAM_BLUEPRINT_DRAFT_LIMITS.maxRawInputLength + 1),
              guidance: "",
            },
          ],
        },
      ],
    };
    expect(ExamBlueprintWorkingDraftSchema.safeParse(oversizedRaw).success).toBe(false);
  });

  it("produces deterministic case-insensitive finding keys and scoped context fingerprints", () => {
    const candidate = makeCandidate();
    const issue: ExamBlueprintExtractionIssue = candidate.extractionIssues[0]!;
    const upperVariant: ExamBlueprintExtractionIssue = {
      ...issue,
      targetId: issue.targetId?.toUpperCase(),
      sourceReference: {
        documentId: DOC_ID.toUpperCase(),
        segmentId: SEG_ID.toUpperCase(),
      },
    };

    const key1 = computeExamBlueprintFindingKey(issue, 0);
    const key2 = computeExamBlueprintFindingKey(upperVariant, 0);
    expect(key1).toBe(key2);
    expect(key1).toMatch(/^f0:missing_marks:[0-9a-f]{16}$/);

    // Different index yields different key even for identical text
    expect(computeExamBlueprintFindingKey(issue, 1)).not.toBe(key1);

    const draft = createWorkingDraftFromCandidate(candidate);
    const q2FpBefore = computeExamBlueprintFindingContextFingerprint(draft, Q2);
    const secBFpBefore = computeExamBlueprintFindingContextFingerprint(draft, SEC_B);
    const paperFpBefore = computeExamBlueprintFindingContextFingerprint(draft, undefined);

    // Editing Q1 does NOT change Q2 or Section B fingerprints, but DOES change paper-level fingerprint
    const editQ1 = structuredClone(draft);
    const q1Slot = editQ1.sections[0]!.items[0]!;
    if (q1Slot.kind === "question") q1Slot.rawMarks = "8.25";
    expect(computeExamBlueprintFindingContextFingerprint(editQ1, Q2)).toBe(q2FpBefore);
    expect(computeExamBlueprintFindingContextFingerprint(editQ1, SEC_B)).toBe(secBFpBefore);
    expect(computeExamBlueprintFindingContextFingerprint(editQ1, undefined)).not.toBe(
      paperFpBefore,
    );

    // Editing Q2 changes Q2 fingerprint (and paper fingerprint), not Section B
    const editQ2 = structuredClone(draft);
    const q2Slot = editQ2.sections[0]!.items[1]!;
    if (q2Slot.kind === "question") q2Slot.rawMarks = "12.5";
    expect(computeExamBlueprintFindingContextFingerprint(editQ2, Q2)).not.toBe(q2FpBefore);
    expect(computeExamBlueprintFindingContextFingerprint(editQ2, SEC_B)).toBe(secBFpBefore);

    // Removing Q2 produces a distinct removed fingerprint
    const removeQ2 = structuredClone(draft);
    removeQ2.sections[0]!.items = removeQ2.sections[0]!.items.filter((item) => item.id !== Q2);
    const q2FpRemoved = computeExamBlueprintFindingContextFingerprint(removeQ2, Q2);
    expect(q2FpRemoved).not.toBe(q2FpBefore);
    expect(q2FpRemoved).toMatch(/^ctx:[0-9a-f]{16}$/);
  });

  it("rejects unknown fields on lifecycle request schemas", () => {
    expect(
      CreateExamBlueprintDraftRequestSchema.safeParse({
        documentId: DOC_ID,
        candidate: makeCandidate(),
      }).success,
    ).toBe(false);

    expect(
      ConfirmExamBlueprintDraftRequestSchema.safeParse({
        expectedRevision: 1,
        confirmed: true,
      }).success,
    ).toBe(false);

    const draft = createWorkingDraftFromCandidate(makeCandidate());
    expect(
      SaveExamBlueprintDraftRequestSchema.safeParse({
        expectedRevision: 1,
        workingDraft: draft,
        reviewDecisions: [],
        originalCandidate: makeCandidate(),
      }).success,
    ).toBe(false);
  });
});
