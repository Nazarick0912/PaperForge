import { describe, expect, it } from "vitest";
import {
  ConfirmExamBlueprintDraftRequestSchema,
  CreateExamBlueprintDraftRequestSchema,
  EXAM_BLUEPRINT_DRAFT_LIMITS,
  EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS,
  ExamBlueprintCandidateSchema,
  ExamBlueprintExtractionCapabilitiesResponseSchema,
  ExamBlueprintExtractionIssueSchema,
  ExamBlueprintExtractionModeSchema,
  ExamBlueprintExtractionRecoveryRequestSchema,
  ExamBlueprintExtractionRequestSchema,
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

  it("leaves the past paper's course out of the working draft and keeps the rest of its format", () => {
    const base = makeCandidate();
    const withHeader = (headerMeta: object) =>
      ExamBlueprintCandidateSchema.parse({
        ...base,
        presentationProfile: { confidentialityLabel: "SULIT", headerMeta },
      });
    const course = {
      courseCode: "SYN101",
      courseTitle: "Synthetic Methods",
      runningCode: "SYN101/A",
    };
    const candidate = withHeader({ ...course, institution: "Example University" });
    const before = structuredClone(candidate);
    const draft = createWorkingDraftFromCandidate(candidate);
    expect(ExamBlueprintWorkingDraftSchema.parse(draft)).toEqual(draft);
    expect(draft.presentationProfile).toEqual({
      ...candidate.presentationProfile,
      headerMeta: { institution: "Example University" },
    });
    expect(candidate).toEqual(before);

    const onlyCourse = createWorkingDraftFromCandidate(withHeader(course));
    expect(onlyCourse.presentationProfile).toMatchObject({ confidentialityLabel: "SULIT" });
    expect(onlyCourse.presentationProfile).not.toHaveProperty("headerMeta");
  });

  it("titles the working draft for the new exam, never from the past paper", () => {
    const candidate = { ...makeCandidate(), title: "SYN101 Synthetic Methods Final" };
    const untitled = createWorkingDraftFromCandidate(candidate);
    expect(ExamBlueprintWorkingDraftSchema.parse(untitled).title).toBe("");
    expect(createWorkingDraftFromCandidate(candidate, "New final").title).toBe("New final");
    expect(candidate.title).toBe("SYN101 Synthetic Methods Final");

    const request = (title?: string) =>
      CreateExamBlueprintDraftRequestSchema.safeParse({ documentId: DOC_ID, title }).success;
    expect(request()).toBe(true);
    expect(request("S".repeat(EXAM_BLUEPRINT_DRAFT_LIMITS.maxTextLength))).toBe(true);
    expect(request("S".repeat(EXAM_BLUEPRINT_DRAFT_LIMITS.maxTextLength + 1))).toBe(false);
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

  it("leaves the title out of paper-wide fingerprints and can still reproduce the older form", () => {
    const draft = createWorkingDraftFromCandidate(makeCandidate());
    const renamed = { ...draft, title: "Renamed paper" };
    const paper = (value: typeof draft, includeTitle?: boolean) =>
      computeExamBlueprintFindingContextFingerprint(value, undefined, undefined, includeTitle);
    expect(paper(renamed)).toBe(paper(draft));
    expect(paper(renamed, true)).not.toBe(paper(draft, true));
    expect(paper(draft, true)).not.toBe(paper(draft));

    const reworded = structuredClone(draft);
    reworded.sections[0]!.title = "Section Z";
    expect(paper(reworded)).not.toBe(paper(draft));
  });

  it("accepts further references on a finding and keeps keys without them unchanged", () => {
    const [issue] = makeCandidate().extractionIssues;
    const grouped = {
      ...issue!,
      additionalSourceReferences: [{ documentId: DOC_ID, segmentId: Q1 }],
    };
    expect(ExamBlueprintExtractionIssueSchema.parse(grouped)).toEqual(grouped);
    expect(
      ExamBlueprintExtractionIssueSchema.safeParse({
        ...grouped,
        additionalSourceReferences: [
          ...grouped.additionalSourceReferences,
          ...grouped.additionalSourceReferences,
        ],
      }).success,
    ).toBe(false);
    // The key of an ungrouped finding is stored with existing plans.
    expect(computeExamBlueprintFindingKey(issue!, 0)).toBe("f0:missing_marks:2244c242ae6b90d9");
    expect(computeExamBlueprintFindingKey(grouped, 0)).not.toBe(
      "f0:missing_marks:2244c242ae6b90d9",
    );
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

  it("enforces strict PF-06.3C guarded Gemini extraction request and capability contracts", () => {
    expect(ExamBlueprintExtractionModeSchema.parse("offline")).toBe("offline");
    expect(ExamBlueprintExtractionModeSchema.parse("live-gemini")).toBe("live-gemini");
    expect(ExamBlueprintExtractionModeSchema.safeParse("gemini").success).toBe(false);

    // Omitting mode is allowed (route defaults to offline)
    const defaultReq = ExamBlueprintExtractionRequestSchema.parse({ documentId: DOC_ID });
    expect(defaultReq.mode).toBeUndefined();

    // Valid opt-in live-gemini request
    const aiReq = ExamBlueprintExtractionRequestSchema.parse({
      documentId: DOC_ID,
      mode: "live-gemini",
      guidance: "Treat Part Alpha and Part Beta as separate sections.",
      externalProviderAcknowledged: true,
    });
    expect(aiReq.mode).toBe("live-gemini");
    expect(aiReq.externalProviderAcknowledged).toBe(true);

    // Rejects browser-forged authorization/model/budget/attestation keys
    expect(
      ExamBlueprintExtractionRequestSchema.safeParse({
        documentId: DOC_ID,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        syntheticStructuralMaterialConfirmed: true,
      }).success,
    ).toBe(false);
    expect(
      ExamBlueprintExtractionRequestSchema.safeParse({
        documentId: DOC_ID,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        model: "gemini-4-helium",
      }).success,
    ).toBe(false);
    expect(
      ExamBlueprintExtractionRequestSchema.safeParse({
        documentId: DOC_ID,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        guidance: "x".repeat(EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS + 1),
      }).success,
    ).toBe(false);

    // Capabilities response validates truthful disabled-by-default shape
    const cap = ExamBlueprintExtractionCapabilitiesResponseSchema.parse({
      defaultMode: "offline",
      aiAssistEnabled: false,
      aiAssistAvailable: false,
      unavailableCode: "disabled",
      unavailableMessage: "Live Gemini blueprint extraction is disabled by default on this server.",
      modelId: "gemini-4-hydrogen",
      maxOutputTokens: 4096,
      conservativeReservationMicroMyr: 7_216_128,
      requiresExternalDisclosure: true,
    });
    expect(cap.defaultMode).toBe("offline");
    expect(cap.aiAssistAvailable).toBe(false);

    // PF063C-03: private fixedGuidance text is forbidden in capability responses
    expect(
      ExamBlueprintExtractionCapabilitiesResponseSchema.safeParse({
        defaultMode: "offline",
        aiAssistEnabled: true,
        aiAssistAvailable: true,
        requiresExternalDisclosure: true,
        documentAuthorization: {
          authorized: true,
          guidanceMode: "fixed",
          fixedGuidance: "PRIVATE-MARKER",
        },
      }).success,
    ).toBe(false);

    // PF063C-02: requestId is permitted for live-gemini and rejected for offline
    const REQ_ID = "10000000-0000-4000-8000-000000000099";
    expect(
      ExamBlueprintExtractionRequestSchema.safeParse({
        documentId: DOC_ID,
        mode: "live-gemini",
        externalProviderAcknowledged: true,
        requestId: REQ_ID,
      }).success,
    ).toBe(true);
    expect(
      ExamBlueprintExtractionRequestSchema.safeParse({
        documentId: DOC_ID,
        mode: "offline",
        requestId: REQ_ID,
      }).success,
    ).toBe(false);

    // PF063C-02 (R2): strict recovery-only request schema requires documentId + requestId and rejects unknown keys
    expect(
      ExamBlueprintExtractionRecoveryRequestSchema.safeParse({
        documentId: DOC_ID,
        requestId: REQ_ID,
      }).success,
    ).toBe(true);
    expect(
      ExamBlueprintExtractionRecoveryRequestSchema.safeParse({
        documentId: DOC_ID,
        requestId: REQ_ID,
        mode: "live-gemini",
      }).success,
    ).toBe(false);
    expect(
      ExamBlueprintExtractionRecoveryRequestSchema.safeParse({
        documentId: DOC_ID,
      }).success,
    ).toBe(false);
  });
});
