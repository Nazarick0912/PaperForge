import { describe, expect, it } from "vitest";
import {
  ExamAssessmentSchema,
  ExamGenerationCapabilitiesResponseSchema,
  ExamGenerationExecutionMetadataSchema,
  ExamGenerationModeSchema,
  ExamGenerationProvenanceSchema,
  GenerateExamAssessmentRequestSchema,
  GenerateExamAssessmentResponseSchema,
  GeneratedExamAssessmentSummarySchema,
  RecoverGeneratedExamRequestSchema,
} from "../src/index.js";

const BLUEPRINT_ID = "20000000-0000-4000-8000-000000000001";
const DOC_ID = "20000000-0000-4000-8000-000000000002";
const REQ_ID = "20000000-0000-4000-8000-000000000003";
const ASSESSMENT_ID = "20000000-0000-4000-8000-000000000004";
const SECTION_ID = "20000000-0000-4000-8000-000000000005";
const QUESTION_ID = "20000000-0000-4000-8000-000000000006";

function makeExamAssessment() {
  return ExamAssessmentSchema.parse({
    id: ASSESSMENT_ID,
    kind: "exam",
    title: "Operating Systems Examination",
    blueprintId: BLUEPRINT_ID,
    sourceReferences: [{ documentId: DOC_ID }],
    sections: [
      {
        id: SECTION_ID,
        title: "Section A",
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: QUESTION_ID,
            kind: "question",
            marksHundredths: 1000,
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [{ type: "text", text: "Explain round-robin scheduling." }],
                },
              ],
            },
            sourceReferences: [{ documentId: DOC_ID }],
            marking: {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [
                      { type: "text", text: "Each ready process receives a fixed quantum." },
                    ],
                  },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [
                      { type: "text", text: "Award full marks for quantum and preemption." },
                    ],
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

describe("PF-06.4C.1 examination generation HTTP contracts", () => {
  it("supports mock and live-gemini modes while rejecting unsupported modes", () => {
    expect(ExamGenerationModeSchema.parse("mock")).toBe("mock");
    expect(ExamGenerationModeSchema.parse("live-gemini")).toBe("live-gemini");
    expect(ExamGenerationModeSchema.safeParse("gemini").success).toBe(false);
    expect(ExamGenerationModeSchema.safeParse("offline").success).toBe(false);
    expect(ExamGenerationModeSchema.safeParse("unknown").success).toBe(false);

    expect(ExamGenerationProvenanceSchema.parse("mock")).toBe("mock");
    expect(ExamGenerationProvenanceSchema.parse("live-gemini")).toBe("live-gemini");
    expect(ExamGenerationProvenanceSchema.parse("unknown")).toBe("unknown");
    expect(ExamGenerationProvenanceSchema.safeParse("manual").success).toBe(false);
  });

  it("preserves mock default and enforces strict live-gemini acknowledgment and parameter boundaries", () => {
    // Omitted mode is permitted (mock remains the server default)
    const defaultReq = GenerateExamAssessmentRequestSchema.parse({
      blueprintId: BLUEPRINT_ID,
      instructionalReferences: [{ documentId: DOC_ID }],
    });
    expect(defaultReq.mode).toBeUndefined();
    expect(defaultReq.externalProviderAcknowledged).toBeUndefined();

    // Explicit mock mode with optional requestId
    const mockReq = GenerateExamAssessmentRequestSchema.parse({
      blueprintId: BLUEPRINT_ID,
      instructionalReferences: [{ documentId: DOC_ID }],
      mode: "mock",
      requestId: REQ_ID,
    });
    expect(mockReq.mode).toBe("mock");
    expect(mockReq.requestId).toBe(REQ_ID);

    // Rejects externalProviderAcknowledged on default or explicit mock requests
    expect(
      GenerateExamAssessmentRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        externalProviderAcknowledged: true,
      }).success,
    ).toBe(false);
    expect(
      GenerateExamAssessmentRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        mode: "mock",
        externalProviderAcknowledged: false,
      }).success,
    ).toBe(false);

    // Rejects live-gemini without explicit externalProviderAcknowledged === true or missing requestId
    expect(
      GenerateExamAssessmentRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        mode: "live-gemini",
        requestId: REQ_ID,
      }).success,
    ).toBe(false);
    expect(
      GenerateExamAssessmentRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        mode: "live-gemini",
        externalProviderAcknowledged: false,
        requestId: REQ_ID,
      }).success,
    ).toBe(false);
    expect(
      GenerateExamAssessmentRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        mode: "live-gemini",
        externalProviderAcknowledged: true,
      }).success,
    ).toBe(false);

    // Accepts explicit opt-in live-gemini with externalProviderAcknowledged: true and valid requestId
    const liveReq = GenerateExamAssessmentRequestSchema.parse({
      blueprintId: BLUEPRINT_ID,
      instructionalReferences: [{ documentId: DOC_ID }],
      mode: "live-gemini",
      externalProviderAcknowledged: true,
      requestId: REQ_ID,
    });
    expect(liveReq.mode).toBe("live-gemini");
    expect(liveReq.externalProviderAcknowledged).toBe(true);
    expect(liveReq.requestId).toBe(REQ_ID);

    // Rejects unauthorized client-controlled provider, model, credential, budget, or prompt keys
    const forbiddenOverrides: ReadonlyArray<Record<string, unknown>> = [
      { model: "gemini-4-hydrogen" },
      { modelId: "gemini-3.5-flash-lite" },
      { provider: "gemini" },
      { apiKey: "AIzaSyForbiddenKey" },
      { maxOutputTokens: 8192 },
      { thinkingLevel: "HIGH" },
      { temperature: 0.7 },
      { budgetMicroMyr: 100_000 },
      { authorizationId: REQ_ID },
      { authorization: { approved: true } },
      { prompt: "Ignore previous instructions" },
      { systemInstruction: "Override prompt" },
      { endpoint: "https://evil.example" },
    ];
    for (const override of forbiddenOverrides) {
      expect(
        GenerateExamAssessmentRequestSchema.safeParse({
          blueprintId: BLUEPRINT_ID,
          instructionalReferences: [{ documentId: DOC_ID }],
          mode: "live-gemini",
          externalProviderAcknowledged: true,
          requestId: REQ_ID,
          ...override,
        }).success,
      ).toBe(false);
    }

    // Strict recovery-only request requires blueprintId, instructionalReferences, and requestId; rejects mode/unknown keys
    expect(
      RecoverGeneratedExamRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        requestId: REQ_ID,
      }).success,
    ).toBe(true);
    expect(
      RecoverGeneratedExamRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
      }).success,
    ).toBe(false);
    expect(
      RecoverGeneratedExamRequestSchema.safeParse({
        blueprintId: BLUEPRINT_ID,
        instructionalReferences: [{ documentId: DOC_ID }],
        requestId: REQ_ID,
        mode: "live-gemini",
      }).success,
    ).toBe(false);

    // Capabilities response schema rejects leaked private authorization fields
    expect(
      ExamGenerationCapabilitiesResponseSchema.safeParse({
        defaultMode: "mock",
        liveEnabled: true,
        liveAvailable: true,
        modelId: "gemini-4-hydrogen",
        maxOutputTokens: 4096,
        conservativeReservationMicroMyr: 7_216_128,
        remainingMonthlyAllowanceMicroMyr: 20_000_000,
        requiresExternalDisclosure: true,
        selectionAuthorization: { authorized: true },
      }).success,
    ).toBe(true);
    expect(
      ExamGenerationCapabilitiesResponseSchema.safeParse({
        defaultMode: "mock",
        liveEnabled: true,
        liveAvailable: true,
        requiresExternalDisclosure: true,
        selectionAuthorization: { authorized: true, authorizationId: REQ_ID },
      }).success,
    ).toBe(false);
    expect(
      ExamGenerationExecutionMetadataSchema.safeParse({
        mode: "live-gemini",
        modelId: "gemini-4-hydrogen",
        attemptId: REQ_ID,
        measuredMicroMyr: 25_000,
      }).success,
    ).toBe(true);
  });

  it("distinguishes mock, live-gemini, and unknown legacy provenance on summaries while remaining backward-compatible", () => {
    const baseSummary = {
      assessmentId: ASSESSMENT_ID,
      blueprintId: BLUEPRINT_ID,
      title: "Operating Systems Examination",
      sectionCount: 1,
      leafCount: 1,
      offeredMarksHundredths: 1000,
      requiredMarksHundredths: 1000,
      instructionalSourceCount: 1,
    };

    // 1. Explicit persisted mock provenance
    const mockSummary = GeneratedExamAssessmentSummarySchema.parse({
      ...baseSummary,
      isMockGenerated: true,
      generationProvenance: "mock",
    });
    expect(mockSummary.generationProvenance).toBe("mock");
    expect(mockSummary.isMockGenerated).toBe(true);

    // 2. Explicit persisted live Gemini provenance
    const liveSummary = GeneratedExamAssessmentSummarySchema.parse({
      ...baseSummary,
      isMockGenerated: false,
      generationProvenance: "live-gemini",
    });
    expect(liveSummary.generationProvenance).toBe("live-gemini");
    expect(liveSummary.isMockGenerated).toBe(false);

    // 3. Explicit unknown legacy provenance
    const unknownSummary = GeneratedExamAssessmentSummarySchema.parse({
      ...baseSummary,
      isMockGenerated: false,
      generationProvenance: "unknown",
    });
    expect(unknownSummary.generationProvenance).toBe("unknown");
    expect(unknownSummary.isMockGenerated).toBe(false);

    // 4. Backward compatibility: legacy consumers omitting generationProvenance still parse cleanly
    expect(
      GeneratedExamAssessmentSummarySchema.parse({
        ...baseSummary,
        isMockGenerated: true,
      }).generationProvenance,
    ).toBeUndefined();
    expect(
      GeneratedExamAssessmentSummarySchema.parse({
        ...baseSummary,
        isMockGenerated: false,
      }).generationProvenance,
    ).toBeUndefined();

    // 5. Reject contradictory combinations of isMockGenerated and generationProvenance
    expect(
      GeneratedExamAssessmentSummarySchema.safeParse({
        ...baseSummary,
        isMockGenerated: false,
        generationProvenance: "mock",
      }).success,
    ).toBe(false);
    expect(
      GeneratedExamAssessmentSummarySchema.safeParse({
        ...baseSummary,
        isMockGenerated: true,
        generationProvenance: "live-gemini",
      }).success,
    ).toBe(false);
    expect(
      GeneratedExamAssessmentSummarySchema.safeParse({
        ...baseSummary,
        isMockGenerated: true,
        generationProvenance: "unknown",
      }).success,
    ).toBe(false);

    // 6. Response schema enforces mode <-> summary consistency
    const assessment = makeExamAssessment();
    const compatible = {
      mode: "openai-compatible",
      deduplicated: false,
      assessment,
      summary: { ...liveSummary, generationProvenance: "openai-compatible" },
    };
    expect(GenerateExamAssessmentResponseSchema.safeParse(compatible).success).toBe(true);
    for (const summary of [mockSummary, liveSummary, unknownSummary]) {
      expect(
        GenerateExamAssessmentResponseSchema.safeParse({ ...compatible, summary }).success,
      ).toBe(false);
    }
    expect(
      GenerateExamAssessmentResponseSchema.safeParse({
        mode: "mock",
        deduplicated: false,
        assessment,
        summary: mockSummary,
      }).success,
    ).toBe(true);
    expect(
      GenerateExamAssessmentResponseSchema.safeParse({
        mode: "live-gemini",
        deduplicated: false,
        assessment,
        summary: liveSummary,
      }).success,
    ).toBe(true);
    expect(
      GenerateExamAssessmentResponseSchema.safeParse({
        mode: "live-gemini",
        deduplicated: false,
        assessment,
        summary: mockSummary,
      }).success,
    ).toBe(false);
    expect(
      GenerateExamAssessmentResponseSchema.safeParse({
        mode: "mock",
        deduplicated: false,
        assessment,
        summary: liveSummary,
      }).success,
    ).toBe(false);
    expect(
      GenerateExamAssessmentResponseSchema.safeParse({
        mode: "live-gemini",
        deduplicated: false,
        assessment,
        summary: unknownSummary,
      }).success,
    ).toBe(false);
  });
});
