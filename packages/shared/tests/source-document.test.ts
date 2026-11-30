import { describe, expect, it } from "vitest";
import {
  ApiErrorCodeSchema,
  ApiErrorResponseSchema,
  EchoRequestSchema,
  EchoResponseSchema,
  ExtractionStatusSchema,
  ExtractionWarningCodeSchema,
  ExtractionWarningSchema,
  HealthResponseSchema,
  SourceDocumentFormatSchema,
  SourceDocumentSchema,
  SourceLocatorSchema,
  SourceReferenceSchema,
  SourceSegmentSchema,
  sourceReferenceResolves,
  type ExtractionWarningCode,
  type SourceDocument,
  type SourceDocumentFormat,
  type SourceLocator,
  type SourceReference,
} from "../src/index.js";
import {
  FIXTURE_IDS,
  partialPdfFixture,
  readableDocxFixture,
  readablePdfFixture,
  readablePdfReextractedFixture,
  readablePptxFixture,
  sourceReferenceFixtures,
  unavailableProvenanceFixture,
  unusableScannedPdfFixture,
  validSourceDocumentFixtures,
} from "./fixtures/source-documents/index.js";

const VALID_UUID_V4_SAMPLES = [
  "550e8400-e29b-41d4-8716-446655440000", // variant 8
  "550e8400-e29b-41d4-9716-446655440000", // variant 9
  "550e8400-e29b-41d4-a716-446655440000", // variant a
  "550e8400-e29b-41d4-b716-446655440000", // variant b
  "550E8400-E29B-41D4-A716-446655440000", // uppercase
  "550e8400-E29B-41d4-B716-446655440000", // mixed case
] as const;

const INVALID_UUID_V4_SAMPLES: ReadonlyArray<[string, unknown]> = [
  ["empty string", ""],
  ["whitespace-padded valid uuid", " 550e8400-e29b-41d4-a716-446655440000 "],
  ["too short", "550e8400-e29b-41d4-a716-44665544000"],
  ["missing hyphens", "550e8400e29b41d4a716446655440000"],
  ["non-hex characters", "550e8400-e29b-41d4-a716-44665544zzzz"],
  ["nil uuid", "00000000-0000-0000-0000-000000000000"],
  ["max uuid", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
  ["UUID v1", "550e8400-e29b-11d4-a716-446655440000"],
  ["UUID v3", "550e8400-e29b-31d4-a716-446655440000"],
  ["UUID v5", "550e8400-e29b-51d4-a716-446655440000"],
  ["UUID v6", "550e8400-e29b-61d4-a716-446655440000"],
  ["UUID v7", "550e8400-e29b-71d4-a716-446655440000"],
  ["UUID v8", "550e8400-e29b-81d4-a716-446655440000"],
  ["invalid variant 0", "550e8400-e29b-41d4-0716-446655440000"],
  ["invalid variant 1", "550e8400-e29b-41d4-1716-446655440000"],
  ["invalid variant 7", "550e8400-e29b-41d4-7716-446655440000"],
  ["invalid variant c", "550e8400-e29b-41d4-c716-446655440000"],
  ["invalid variant d", "550e8400-e29b-41d4-d716-446655440000"],
  ["invalid variant e", "550e8400-e29b-41d4-e716-446655440000"],
  ["invalid variant f", "550e8400-e29b-41d4-f716-446655440000"],
  ["numeric value", 12345],
  ["null value", null],
];

const WHITESPACE_ONLY_SAMPLES: ReadonlyArray<[string, string]> = [
  ["empty string", ""],
  ["single space", " "],
  ["tabs and newlines", "  \t\r\n  "],
  ["unicode whitespace", "\u00A0\u2003\uFEFF"],
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

describe("SourceDocumentFormatSchema", () => {
  it.each(["pdf", "docx", "pptx"] as const)("accepts supported document format %s", (format) => {
    const result = SourceDocumentFormatSchema.safeParse(format);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(format);
    }
  });

  it.each(["txt", "md", "html", "doc", "ppt", "PDF", "DOCX", "", 1, null, undefined])(
    "rejects unsupported document format (%j)",
    (invalidFormat) => {
      expect(SourceDocumentFormatSchema.safeParse(invalidFormat).success).toBe(false);
    },
  );
});

describe("ExtractionStatusSchema", () => {
  it.each(["ready", "partial", "unusable"] as const)(
    "accepts supported extraction status %s",
    (status) => {
      const result = ExtractionStatusSchema.safeParse(status);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe(status);
      }
    },
  );

  it.each([
    "queued",
    "uploading",
    "processing",
    "failed",
    "error",
    "READY",
    "PARTIAL",
    "",
    0,
    null,
    undefined,
  ])("rejects unsupported or operational extraction status (%j)", (invalidStatus) => {
    expect(ExtractionStatusSchema.safeParse(invalidStatus).success).toBe(false);
  });
});

describe("SourceLocatorSchema", () => {
  it.each<SourceLocator>([
    { kind: "pdf-page", pageNumber: 1 },
    { kind: "pdf-page", pageNumber: Number.MAX_SAFE_INTEGER },
    { kind: "pptx-slide", slideNumber: 1 },
    { kind: "pptx-slide", slideNumber: 42 },
    { kind: "docx-paragraph", paragraphNumber: 1 },
    { kind: "docx-paragraph", paragraphNumber: 250 },
  ])("accepts valid locator %j", (locator) => {
    const result = SourceLocatorSchema.safeParse(locator);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(locator);
    }
  });

  it.each<unknown>([
    0,
    -0,
    -1,
    -99,
    1.5,
    0.1,
    Number.MAX_SAFE_INTEGER + 1,
    1e20,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "1",
    null,
    undefined,
    true,
  ])("rejects invalid locator number (%j) across all locator variants", (badNumber) => {
    expect(SourceLocatorSchema.safeParse({ kind: "pdf-page", pageNumber: badNumber }).success).toBe(
      false,
    );
    expect(
      SourceLocatorSchema.safeParse({ kind: "pptx-slide", slideNumber: badNumber }).success,
    ).toBe(false);
    expect(
      SourceLocatorSchema.safeParse({ kind: "docx-paragraph", paragraphNumber: badNumber }).success,
    ).toBe(false);
  });

  it.each<[string, unknown]>([
    ["unsupported kind", { kind: "pdf-line", lineNumber: 1 }],
    ["missing kind", { pageNumber: 1 }],
    ["missing pageNumber", { kind: "pdf-page" }],
    ["missing slideNumber", { kind: "pptx-slide" }],
    ["missing paragraphNumber", { kind: "docx-paragraph" }],
    ["wrong variant field on pdf-page", { kind: "pdf-page", slideNumber: 1 }],
    ["wrong variant field on pptx-slide", { kind: "pptx-slide", pageNumber: 1 }],
    ["wrong variant field on docx-paragraph", { kind: "docx-paragraph", pageNumber: 1 }],
    ["combined variant fields on pdf-page", { kind: "pdf-page", pageNumber: 1, slideNumber: 2 }],
    [
      "combined variant fields on pptx-slide",
      { kind: "pptx-slide", slideNumber: 1, paragraphNumber: 2 },
    ],
    [
      "combined variant fields on docx-paragraph",
      { kind: "docx-paragraph", paragraphNumber: 1, pageNumber: 2 },
    ],
    ["extra unknown field on pdf-page", { kind: "pdf-page", pageNumber: 1, label: "p.1" }],
    ["extra unknown field on pptx-slide", { kind: "pptx-slide", slideNumber: 1, extra: true }],
    [
      "extra unknown field on docx-paragraph",
      { kind: "docx-paragraph", paragraphNumber: 1, section: "Intro" },
    ],
    ["null payload", null],
    ["primitive payload", "pdf-page:1"],
  ])("rejects invalid locator payload (%s)", (_label, payload) => {
    expect(SourceLocatorSchema.safeParse(payload).success).toBe(false);
  });
});

describe("SourceSegmentSchema", () => {
  it.each(VALID_UUID_V4_SAMPLES)("accepts valid segment with UUID v4 %s", (id) => {
    const result = SourceSegmentSchema.safeParse({
      id,
      text: "Normalized segment content.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.id).toBe(id);
    }
  });

  it("accepts a segment without a locator", () => {
    const result = SourceSegmentSchema.safeParse({
      id: FIXTURE_IDS.readableDocx.segment3Id,
      text: "Unlocated segment text.",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.locator).toBeUndefined();
    }
  });

  it("preserves meaningful whitespace, line breaks, Unicode, and mathematical symbols without trimming", () => {
    const rawText =
      "  Definition 1.2 (Continuity):\n\t∀ε > 0, ∃δ > 0 such that |x − a| < δ ⇒ |f(x) − f(a)| < ε.\n  ∑ᵢ₌₁ⁿ xᵢ ≤ ∫₀¹ f(t) dt — 中文 / café  ";

    const result = SourceSegmentSchema.safeParse({
      id: FIXTURE_IDS.readablePdf.segment1Id,
      text: rawText,
      locator: { kind: "pdf-page", pageNumber: 1 },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.text).toBe(rawText);
    }
  });

  it.each(WHITESPACE_ONLY_SAMPLES)(
    "rejects empty or whitespace-only segment text (%s)",
    (_label, text) => {
      const result = SourceSegmentSchema.safeParse({
        id: FIXTURE_IDS.readablePdf.segment1Id,
        text,
      });

      expect(result.success).toBe(false);
    },
  );

  it.each(INVALID_UUID_V4_SAMPLES)("rejects invalid segment id (%s)", (_label, id) => {
    const result = SourceSegmentSchema.safeParse({
      id,
      text: "Readable text.",
    });

    expect(result.success).toBe(false);
  });

  it.each<[string, unknown]>([
    ["missing id", { text: "Readable text." }],
    ["missing text", { id: FIXTURE_IDS.readablePdf.segment1Id }],
    ["non-string text", { id: FIXTURE_IDS.readablePdf.segment1Id, text: 42 }],
    ["null locator", { id: FIXTURE_IDS.readablePdf.segment1Id, text: "Text", locator: null }],
    ["unknown order field", { id: FIXTURE_IDS.readablePdf.segment1Id, text: "Text", order: 0 }],
    ["unknown index field", { id: FIXTURE_IDS.readablePdf.segment1Id, text: "Text", index: 0 }],
    [
      "unknown position field",
      { id: FIXTURE_IDS.readablePdf.segment1Id, text: "Text", position: 1 },
    ],
    [
      "unknown tokenCount field",
      { id: FIXTURE_IDS.readablePdf.segment1Id, text: "Text", tokenCount: 12 },
    ],
    ["null payload", null],
  ])("rejects invalid segment structure (%s)", (_label, payload) => {
    expect(SourceSegmentSchema.safeParse(payload).success).toBe(false);
  });
});

describe("ExtractionWarningCodeSchema and ExtractionWarningSchema", () => {
  const approvedCodes: readonly ExtractionWarningCode[] = [
    "UNREADABLE_CONTENT",
    "OMITTED_VISUAL_CONTENT",
    "LAYOUT_UNCERTAIN",
    "PROVENANCE_UNAVAILABLE",
    "NO_USABLE_TEXT",
    "OTHER_LIMITATION",
  ];

  it.each(approvedCodes)("accepts approved warning code %s with preserved message", (code) => {
    expect(ExtractionWarningCodeSchema.safeParse(code).success).toBe(true);

    const message = "  Page 5 diagram could not be extracted as text.\n  Please verify manually. ";
    const result = ExtractionWarningSchema.safeParse({
      code,
      message,
      locator: { kind: "pdf-page", pageNumber: 5 },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.message).toBe(message);
    }
  });

  it("accepts a warning without a locator", () => {
    const result = ExtractionWarningSchema.safeParse({
      code: "PROVENANCE_UNAVAILABLE",
      message: "Exact source location metadata could not be recovered.",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.locator).toBeUndefined();
    }
  });

  it.each([
    "PARSER_CRASH",
    "TIMEOUT",
    "OCR_FAILED",
    "unreadable_content",
    "UNKNOWN",
    "",
    null,
    404,
  ])("rejects unsupported warning code (%j)", (invalidCode) => {
    expect(ExtractionWarningCodeSchema.safeParse(invalidCode).success).toBe(false);
    expect(
      ExtractionWarningSchema.safeParse({
        code: invalidCode,
        message: "Some warning.",
      }).success,
    ).toBe(false);
  });

  it.each(WHITESPACE_ONLY_SAMPLES)(
    "rejects empty or whitespace-only warning message (%s)",
    (_label, message) => {
      const result = ExtractionWarningSchema.safeParse({
        code: "OTHER_LIMITATION",
        message,
      });

      expect(result.success).toBe(false);
    },
  );

  it.each<[string, unknown]>([
    ["missing code", { message: "Warning message." }],
    ["missing message", { code: "LAYOUT_UNCERTAIN" }],
    ["non-string message", { code: "LAYOUT_UNCERTAIN", message: ["Warning"] }],
    ["null locator", { code: "LAYOUT_UNCERTAIN", message: "Warning.", locator: null }],
    ["extra unknown field", { code: "LAYOUT_UNCERTAIN", message: "Warning.", severity: "high" }],
    ["null payload", null],
  ])("rejects invalid warning payload (%s)", (_label, payload) => {
    expect(ExtractionWarningSchema.safeParse(payload).success).toBe(false);
  });
});

describe("SourceDocumentSchema — positive coverage and representative fixtures", () => {
  it.each(validSourceDocumentFixtures.map((fixture) => [fixture.fileName, fixture] as const))(
    "validates representative fixture %s without mutating content",
    (_name, fixture) => {
      const result = SourceDocumentSchema.safeParse(fixture);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(fixture);
      }
    },
  );

  it("verifies Fixture B includes a warning for an omitted page with no extracted segment", () => {
    const segmentPages = new Set(
      partialPdfFixture.segments
        .map((segment) =>
          segment.locator?.kind === "pdf-page" ? segment.locator.pageNumber : undefined,
        )
        .filter((page): page is number => page !== undefined),
    );
    const orphanWarning = partialPdfFixture.warnings.find(
      (warning) =>
        warning.locator?.kind === "pdf-page" && !segmentPages.has(warning.locator.pageNumber),
    );

    expect(orphanWarning).toBeDefined();
    expect(orphanWarning?.locator).toEqual({ kind: "pdf-page", pageNumber: 3 });
  });

  it("verifies Fixture E includes multiple segments originating from the same slide", () => {
    const slide2Segments = readablePptxFixture.segments.filter(
      (segment) => segment.locator?.kind === "pptx-slide" && segment.locator.slideNumber === 2,
    );

    expect(slide2Segments).toHaveLength(2);
  });

  it("verifies Fixture D mixes located and unlocated DOCX segments", () => {
    expect(readableDocxFixture.segments.some((segment) => segment.locator !== undefined)).toBe(
      true,
    );
    expect(readableDocxFixture.segments.some((segment) => segment.locator === undefined)).toBe(
      true,
    );
  });

  it("accepts non-contiguous locators and omitted locators across all supported formats", () => {
    const cases: SourceDocument[] = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        fileName: "  NonContiguous.pdf  ",
        format: "pdf",
        status: "ready",
        segments: [
          {
            id: "11111111-1111-4111-8111-111111111112",
            text: "Page 2 content",
            locator: { kind: "pdf-page", pageNumber: 2 },
          },
          {
            id: "11111111-1111-4111-8111-111111111113",
            text: "Page 10 content",
            locator: { kind: "pdf-page", pageNumber: 10 },
          },
        ],
        warnings: [],
      },
      {
        id: "22222222-2222-4222-9222-222222222221",
        fileName: "UnlocatedSlides.pptx",
        format: "pptx",
        status: "ready",
        segments: [
          {
            id: "22222222-2222-4222-9222-222222222222",
            text: "Slide text without reliable slide locator.",
          },
        ],
        warnings: [],
      },
      {
        id: "33333333-3333-4333-a333-333333333331",
        fileName: "AllPartialWarnings.docx",
        format: "docx",
        status: "partial",
        segments: [
          {
            id: "33333333-3333-4333-a333-333333333332",
            text: "Paragraph content",
            locator: { kind: "docx-paragraph", paragraphNumber: 7 },
          },
        ],
        warnings: [
          { code: "UNREADABLE_CONTENT", message: "Corrupted embedded equation." },
          { code: "OMITTED_VISUAL_CONTENT", message: "Figure 1 omitted." },
          { code: "LAYOUT_UNCERTAIN", message: "Multi-column table linearized." },
          { code: "PROVENANCE_UNAVAILABLE", message: "Footnote anchor omitted." },
          { code: "OTHER_LIMITATION", message: "Custom macro content ignored." },
        ],
      },
      {
        id: "44444444-4444-4444-b444-444444444441",
        fileName: "EmptySlides.pptx",
        format: "pptx",
        status: "unusable",
        segments: [],
        warnings: [
          {
            code: "NO_USABLE_TEXT",
            message: "No readable text found on any slide.",
          },
        ],
      },
    ];

    for (const candidate of cases) {
      const result = SourceDocumentSchema.safeParse(candidate);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(candidate);
      }
    }
  });
});

describe("SourceDocumentSchema — negative coverage and domain invariants", () => {
  it.each<[string, unknown]>([
    ["null payload", null],
    ["primitive payload", "document"],
    ["array payload", []],
    ["missing id", { ...readablePdfFixture, id: undefined }],
    ["missing fileName", { ...readablePdfFixture, fileName: undefined }],
    ["missing format", { ...readablePdfFixture, format: undefined }],
    ["missing status", { ...readablePdfFixture, status: undefined }],
    ["missing segments", { ...readablePdfFixture, segments: undefined }],
    ["missing warnings", { ...readablePdfFixture, warnings: undefined }],
    ["non-array segments", { ...readablePdfFixture, segments: "text" }],
    ["non-array warnings", { ...readablePdfFixture, warnings: null }],
  ])("rejects missing required fields or invalid top-level types (%s)", (_label, payload) => {
    expect(SourceDocumentSchema.safeParse(payload).success).toBe(false);
  });

  it.each(WHITESPACE_ONLY_SAMPLES)(
    "rejects empty or whitespace-only fileName (%s)",
    (_label, fileName) => {
      const result = SourceDocumentSchema.safeParse({
        ...readablePdfFixture,
        fileName,
      });

      expect(result.success).toBe(false);
    },
  );

  it.each(INVALID_UUID_V4_SAMPLES)("rejects invalid document id (%s)", (_label, id) => {
    const result = SourceDocumentSchema.safeParse({
      ...readablePdfFixture,
      id,
    });

    expect(result.success).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["rawBytes", { rawBytes: "JVBERi0xLjQ=" }],
    ["base64", { base64: "JVBERi0xLjQ=" }],
    ["filePath", { filePath: "/tmp/file.pdf" }],
    ["storageKey", { storageKey: ".data/uploads/1.pdf" }],
    ["recordId", { recordId: 1 }],
    ["parserMetadata", { parserMetadata: { library: "unpdf" } }],
    ["aiMetadata", { aiMetadata: { model: "gemini" } }],
    ["uploadedAt", { uploadedAt: "2026-11-29T00:00:00Z" }],
    ["contentHash", { contentHash: "sha256:abc" }],
    ["ownerId", { ownerId: "educator-1" }],
    ["fullText", { fullText: "duplicated full text" }],
    ["unknown key with undefined value", { unexpectedField: undefined }],
  ])("rejects unknown or excluded document field (%s)", (_label, extraFields) => {
    const result = SourceDocumentSchema.safeParse({
      ...readablePdfFixture,
      ...extraFields,
    });

    expect(result.success).toBe(false);
  });

  describe("SRC-INV-02 — segment ID uniqueness", () => {
    it("rejects exact duplicate segment IDs within a document", () => {
      const result = SourceDocumentSchema.safeParse({
        ...readablePdfFixture,
        segments: [
          {
            id: FIXTURE_IDS.readablePdf.segment1Id,
            text: "First segment.",
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
          {
            id: FIXTURE_IDS.readablePdf.segment1Id,
            text: "Second segment reusing same ID.",
            locator: { kind: "pdf-page", pageNumber: 2 },
          },
        ],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.join(".") === "segments.1.id")).toBe(
          true,
        );
      }
    });

    it("rejects duplicate segment IDs differing only in UUID letter casing", () => {
      const result = SourceDocumentSchema.safeParse({
        ...readablePdfFixture,
        segments: [
          {
            id: "550e8400-e29b-41d4-a716-446655440000",
            text: "Lowercase UUID segment.",
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
          {
            id: "550E8400-E29B-41D4-A716-446655440000",
            text: "Uppercase duplicate UUID segment.",
            locator: { kind: "pdf-page", pageNumber: 2 },
          },
        ],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.join(".") === "segments.1.id")).toBe(
          true,
        );
      }
    });
  });

  describe("SRC-INV-04 — locator format compatibility", () => {
    const mismatchedPairs: ReadonlyArray<[SourceDocumentFormat, SourceLocator]> = [
      ["pdf", { kind: "docx-paragraph", paragraphNumber: 1 }],
      ["pdf", { kind: "pptx-slide", slideNumber: 1 }],
      ["docx", { kind: "pdf-page", pageNumber: 1 }],
      ["docx", { kind: "pptx-slide", slideNumber: 1 }],
      ["pptx", { kind: "pdf-page", pageNumber: 1 }],
      ["pptx", { kind: "docx-paragraph", paragraphNumber: 1 }],
    ];

    it.each(mismatchedPairs)(
      "rejects segment locator incompatible with format %s (%j)",
      (format, locator) => {
        const result = SourceDocumentSchema.safeParse({
          id: FIXTURE_IDS.readablePdf.documentId,
          fileName: `sample.${format}`,
          format,
          status: "ready",
          segments: [
            {
              id: FIXTURE_IDS.readablePdf.segment1Id,
              text: "Segment with mismatched locator.",
              locator,
            },
          ],
          warnings: [],
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          expect(
            result.error.issues.some((issue) => issue.path.join(".") === "segments.0.locator.kind"),
          ).toBe(true);
        }
      },
    );

    it.each(mismatchedPairs)(
      "rejects warning locator incompatible with format %s (%j)",
      (format, locator) => {
        const result = SourceDocumentSchema.safeParse({
          id: FIXTURE_IDS.partialPdf.documentId,
          fileName: `sample.${format}`,
          format,
          status: "partial",
          segments: [
            {
              id: FIXTURE_IDS.partialPdf.segment1Id,
              text: "Readable segment without locator.",
            },
          ],
          warnings: [
            {
              code: "OMITTED_VISUAL_CONTENT",
              message: "Diagram omitted.",
              locator,
            },
          ],
        });

        expect(result.success).toBe(false);
        if (!result.success) {
          expect(
            result.error.issues.some((issue) => issue.path.join(".") === "warnings.0.locator.kind"),
          ).toBe(true);
        }
      },
    );

    it("rejects incompatible warning locators on unusable documents as well", () => {
      const result = SourceDocumentSchema.safeParse({
        id: FIXTURE_IDS.unusableScannedPdf.documentId,
        fileName: "scanned.pdf",
        format: "pdf",
        status: "unusable",
        segments: [],
        warnings: [
          {
            code: "NO_USABLE_TEXT",
            message: "No extractable text found.",
            locator: { kind: "pptx-slide", slideNumber: 1 },
          },
        ],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some((issue) => issue.path.join(".") === "warnings.0.locator.kind"),
        ).toBe(true);
      }
    });
  });

  describe("SRC-INV-06 through SRC-INV-09 — extraction status truth table", () => {
    const sampleSegment = {
      id: FIXTURE_IDS.readablePdf.segment1Id,
      text: "Readable content.",
      locator: { kind: "pdf-page" as const, pageNumber: 1 },
    };
    const regularWarning = {
      code: "OMITTED_VISUAL_CONTENT" as const,
      message: "Figure omitted.",
    };
    const noUsableTextWarning = {
      code: "NO_USABLE_TEXT" as const,
      message: "No usable text could be extracted.",
    };

    it.each<[string, SourceDocument, string]>([
      [
        "ready with zero segments and zero warnings",
        {
          id: FIXTURE_IDS.readablePdf.documentId,
          fileName: "empty.pdf",
          format: "pdf",
          status: "ready",
          segments: [],
          warnings: [],
        },
        "segments",
      ],
      [
        "ready with segments and regular warning",
        {
          id: FIXTURE_IDS.readablePdf.documentId,
          fileName: "warned.pdf",
          format: "pdf",
          status: "ready",
          segments: [sampleSegment],
          warnings: [regularWarning],
        },
        "warnings",
      ],
      [
        "ready with segments and NO_USABLE_TEXT warning",
        {
          id: FIXTURE_IDS.readablePdf.documentId,
          fileName: "contradictory.pdf",
          format: "pdf",
          status: "ready",
          segments: [sampleSegment],
          warnings: [noUsableTextWarning],
        },
        "warnings.0.code",
      ],
      [
        "ready with zero segments and NO_USABLE_TEXT warning",
        {
          id: FIXTURE_IDS.readablePdf.documentId,
          fileName: "empty-warned.pdf",
          format: "pdf",
          status: "ready",
          segments: [],
          warnings: [noUsableTextWarning],
        },
        "segments",
      ],
      [
        "partial with segments and zero warnings",
        {
          id: FIXTURE_IDS.partialPdf.documentId,
          fileName: "unwarned-partial.pdf",
          format: "pdf",
          status: "partial",
          segments: [sampleSegment],
          warnings: [],
        },
        "warnings",
      ],
      [
        "partial with zero segments and regular warning",
        {
          id: FIXTURE_IDS.partialPdf.documentId,
          fileName: "empty-partial.pdf",
          format: "pdf",
          status: "partial",
          segments: [],
          warnings: [regularWarning],
        },
        "segments",
      ],
      [
        "partial with zero segments and zero warnings",
        {
          id: FIXTURE_IDS.partialPdf.documentId,
          fileName: "blank-partial.pdf",
          format: "pdf",
          status: "partial",
          segments: [],
          warnings: [],
        },
        "segments",
      ],
      [
        "partial with segments and NO_USABLE_TEXT warning",
        {
          id: FIXTURE_IDS.partialPdf.documentId,
          fileName: "partial-no-text.pdf",
          format: "pdf",
          status: "partial",
          segments: [sampleSegment],
          warnings: [noUsableTextWarning],
        },
        "warnings.0.code",
      ],
      [
        "partial with segments and mixed warnings containing NO_USABLE_TEXT",
        {
          id: FIXTURE_IDS.partialPdf.documentId,
          fileName: "partial-mixed.pdf",
          format: "pdf",
          status: "partial",
          segments: [sampleSegment],
          warnings: [regularWarning, noUsableTextWarning],
        },
        "warnings.1.code",
      ],
      [
        "unusable with zero segments and zero warnings",
        {
          id: FIXTURE_IDS.unusableScannedPdf.documentId,
          fileName: "unwarned-unusable.pdf",
          format: "pdf",
          status: "unusable",
          segments: [],
          warnings: [],
        },
        "warnings",
      ],
      [
        "unusable with zero segments and warning other than NO_USABLE_TEXT",
        {
          id: FIXTURE_IDS.unusableScannedPdf.documentId,
          fileName: "wrong-warning-unusable.pdf",
          format: "pdf",
          status: "unusable",
          segments: [],
          warnings: [regularWarning],
        },
        "warnings",
      ],
      [
        "unusable with readable segments and NO_USABLE_TEXT warning",
        {
          id: FIXTURE_IDS.unusableScannedPdf.documentId,
          fileName: "segmented-unusable.pdf",
          format: "pdf",
          status: "unusable",
          segments: [sampleSegment],
          warnings: [noUsableTextWarning],
        },
        "segments",
      ],
      [
        "unusable with readable segments and zero warnings",
        {
          id: FIXTURE_IDS.unusableScannedPdf.documentId,
          fileName: "segmented-unwarned-unusable.pdf",
          format: "pdf",
          status: "unusable",
          segments: [sampleSegment],
          warnings: [],
        },
        "segments",
      ],
    ])(
      "rejects inconsistent extraction status combination (%s)",
      (_label, candidate, expectedPath) => {
        const result = SourceDocumentSchema.safeParse(candidate);

        expect(result.success).toBe(false);
        if (!result.success) {
          expect(result.error.issues.some((issue) => issue.path.join(".") === expectedPath)).toBe(
            true,
          );
        }
      },
    );
  });
});

describe("SourceReferenceSchema and sourceReferenceResolves", () => {
  it.each(Object.entries(sourceReferenceFixtures))(
    "structurally validates Fixture G reference (%s)",
    (_name, reference) => {
      const result = SourceReferenceSchema.safeParse(reference);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(reference);
      }
    },
  );

  it.each(VALID_UUID_V4_SAMPLES)(
    "accepts document-level and segment-level references with UUID v4 %s",
    (uuid) => {
      expect(SourceReferenceSchema.safeParse({ documentId: uuid }).success).toBe(true);
      expect(SourceReferenceSchema.safeParse({ documentId: uuid, segmentId: uuid }).success).toBe(
        true,
      );
    },
  );

  it.each(INVALID_UUID_V4_SAMPLES)(
    "rejects invalid documentId or segmentId (%s)",
    (_label, badUuid) => {
      expect(SourceReferenceSchema.safeParse({ documentId: badUuid }).success).toBe(false);
      expect(
        SourceReferenceSchema.safeParse({
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: badUuid,
        }).success,
      ).toBe(false);
    },
  );

  it.each<[string, unknown]>([
    ["missing documentId", {}],
    ["only segmentId", { segmentId: FIXTURE_IDS.readablePdf.segment1Id }],
    [
      "extra text field",
      { documentId: FIXTURE_IDS.readablePdf.documentId, text: "Copied excerpt" },
    ],
    [
      "extra fileName field",
      { documentId: FIXTURE_IDS.readablePdf.documentId, fileName: "DataStructures-Week03.pdf" },
    ],
    [
      "extra locator field",
      {
        documentId: FIXTURE_IDS.readablePdf.documentId,
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    ["null payload", null],
  ])("rejects malformed or non-strict source reference (%s)", (_label, payload) => {
    expect(SourceReferenceSchema.safeParse(payload).success).toBe(false);
  });

  it("resolves matching document-level and segment-level references from Fixture G", () => {
    expect(
      sourceReferenceResolves(sourceReferenceFixtures.validDocumentLevel, readablePdfFixture),
    ).toBe(true);
    expect(
      sourceReferenceResolves(sourceReferenceFixtures.validSegmentLevel, readablePdfFixture),
    ).toBe(true);
  });

  it("rejects non-resolving Fixture G references (incorrect document, missing segment, foreign segment)", () => {
    expect(
      sourceReferenceResolves(sourceReferenceFixtures.incorrectDocument, readablePdfFixture),
    ).toBe(false);
    expect(
      sourceReferenceResolves(sourceReferenceFixtures.nonexistentSegment, readablePdfFixture),
    ).toBe(false);
    expect(
      sourceReferenceResolves(
        sourceReferenceFixtures.segmentFromAnotherDocument,
        readablePdfFixture,
      ),
    ).toBe(false);
  });

  it("allows document-level references to unusable documents while rejecting segment-level references to them", () => {
    expect(
      sourceReferenceResolves(
        { documentId: FIXTURE_IDS.unusableScannedPdf.documentId },
        unusableScannedPdfFixture,
      ),
    ).toBe(true);

    expect(
      sourceReferenceResolves(
        {
          documentId: FIXTURE_IDS.unusableScannedPdf.documentId,
          segmentId: FIXTURE_IDS.unknown.segmentId,
        },
        unusableScannedPdfFixture,
      ),
    ).toBe(false);
  });

  it("resolves partial documents with unavailable provenance at both document and segment level", () => {
    expect(
      sourceReferenceResolves(
        { documentId: FIXTURE_IDS.unavailableProvenance.documentId },
        unavailableProvenanceFixture,
      ),
    ).toBe(true);

    expect(
      sourceReferenceResolves(
        {
          documentId: FIXTURE_IDS.unavailableProvenance.documentId,
          segmentId: FIXTURE_IDS.unavailableProvenance.segment2Id,
        },
        unavailableProvenanceFixture,
      ),
    ).toBe(true);
  });

  it("compares UUID identities consistently regardless of letter casing", () => {
    const lowercaseDocId = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
    const uppercaseDocId = lowercaseDocId.toUpperCase();
    const mixedCaseDocId = "a1B2c3D4-e5F6-4a7B-8c9D-0e1F2a3B4c5D";

    const lowercaseSeg1Id = "f1e2d3c4-b5a6-4c7d-9e8f-1a2b3c4d5e6f";
    const lowercaseSeg2Id = "abcdef01-2345-4678-9abc-def012345678";
    const uppercaseSeg2Id = lowercaseSeg2Id.toUpperCase();
    const mixedCaseSeg2Id = "AbCdEf01-2345-4678-9aBc-DeF012345678";
    const unmatchedUpperSegId = "FEDCBA98-7654-4321-AB98-76543210FEDC";

    // Explicitly verify that the test UUIDs contain hex letters whose casing differs textually.
    expect(uppercaseDocId).not.toBe(lowercaseDocId);
    expect(mixedCaseDocId).not.toBe(lowercaseDocId);
    expect(mixedCaseDocId).not.toBe(uppercaseDocId);
    expect(uppercaseSeg2Id).not.toBe(lowercaseSeg2Id);
    expect(mixedCaseSeg2Id).not.toBe(lowercaseSeg2Id);
    expect(mixedCaseSeg2Id).not.toBe(uppercaseSeg2Id);

    const lowercaseDocument = SourceDocumentSchema.parse({
      id: lowercaseDocId,
      fileName: "CaseSensitivityCheck.pdf",
      format: "pdf",
      status: "ready",
      segments: [
        {
          id: lowercaseSeg1Id,
          text: "First segment.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          id: lowercaseSeg2Id,
          text: "Second segment.",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
      warnings: [],
    });

    const uppercaseDocument = SourceDocumentSchema.parse({
      ...lowercaseDocument,
      id: uppercaseDocId,
      segments: lowercaseDocument.segments.map((segment) => ({
        ...segment,
        id: segment.id.toUpperCase(),
      })),
    });

    expect(lowercaseDocument.id).toBe(lowercaseDocId);
    expect(uppercaseDocument.id).toBe(uppercaseDocId);
    expect(lowercaseDocument.segments[1]?.id).toBe(lowercaseSeg2Id);
    expect(uppercaseDocument.segments[1]?.id).toBe(uppercaseSeg2Id);

    const uppercaseDocRef: SourceReference = SourceReferenceSchema.parse({
      documentId: uppercaseDocId,
    });
    const lowercaseDocRef: SourceReference = SourceReferenceSchema.parse({
      documentId: lowercaseDocId,
    });
    const mixedCaseDocRef: SourceReference = SourceReferenceSchema.parse({
      documentId: mixedCaseDocId,
    });

    const uppercaseSegRef: SourceReference = SourceReferenceSchema.parse({
      documentId: uppercaseDocId,
      segmentId: uppercaseSeg2Id,
    });
    const lowercaseSegRef: SourceReference = SourceReferenceSchema.parse({
      documentId: lowercaseDocId,
      segmentId: lowercaseSeg2Id,
    });
    const mixedCaseSegRef: SourceReference = SourceReferenceSchema.parse({
      documentId: mixedCaseDocId,
      segmentId: mixedCaseSeg2Id,
    });
    const unmatchedSegRef: SourceReference = SourceReferenceSchema.parse({
      documentId: uppercaseDocId,
      segmentId: unmatchedUpperSegId,
    });

    // Cross-case resolution in both directions (document-level and segment-level)
    expect(sourceReferenceResolves(uppercaseDocRef, lowercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(lowercaseDocRef, uppercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(mixedCaseDocRef, lowercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(mixedCaseDocRef, uppercaseDocument)).toBe(true);

    expect(sourceReferenceResolves(uppercaseSegRef, lowercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(lowercaseSegRef, uppercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(mixedCaseSegRef, lowercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(mixedCaseSegRef, uppercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(uppercaseSegRef, uppercaseDocument)).toBe(true);
    expect(sourceReferenceResolves(lowercaseSegRef, lowercaseDocument)).toBe(true);

    // Unmatched hex-letter segment ID still fails resolution
    expect(sourceReferenceResolves(unmatchedSegRef, lowercaseDocument)).toBe(false);
  });

  it("preserves segment-level reference resolution after segment reordering", () => {
    const reorderedDocument: SourceDocument = SourceDocumentSchema.parse({
      ...readablePdfFixture,
      segments: [...readablePdfFixture.segments].reverse(),
    });

    expect(
      sourceReferenceResolves(sourceReferenceFixtures.validSegmentLevel, reorderedDocument),
    ).toBe(true);
  });

  it("does not silently resolve references across distinct extraction snapshots of the same file", () => {
    expect(readablePdfFixture.fileName).toBe(readablePdfReextractedFixture.fileName);
    expect(
      sourceReferenceResolves(
        sourceReferenceFixtures.validDocumentLevel,
        readablePdfReextractedFixture,
      ),
    ).toBe(false);
    expect(
      sourceReferenceResolves(
        sourceReferenceFixtures.validSegmentLevel,
        readablePdfReextractedFixture,
      ),
    ).toBe(false);
  });

  it("does not mutate either the reference or the document input", () => {
    const frozenReference = deepFreeze(structuredClone(sourceReferenceFixtures.validSegmentLevel));
    const frozenDocument = deepFreeze(structuredClone(readablePdfFixture));

    expect(sourceReferenceResolves(frozenReference, frozenDocument)).toBe(true);
    expect(frozenReference).toEqual(sourceReferenceFixtures.validSegmentLevel);
    expect(frozenDocument).toEqual(readablePdfFixture);
  });

  it("treats explicit undefined segmentId as a document-level reference", () => {
    const parsed = SourceReferenceSchema.parse({
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: undefined,
    });

    expect(sourceReferenceResolves(parsed, readablePdfFixture)).toBe(true);
  });
});

describe("Public @paperforge/shared entry-point compatibility", () => {
  it("exports all SourceDocument contracts alongside preserved infrastructure schemas", () => {
    expect(HealthResponseSchema).toBeDefined();
    expect(EchoRequestSchema).toBeDefined();
    expect(EchoResponseSchema).toBeDefined();
    expect(ApiErrorCodeSchema).toBeDefined();
    expect(ApiErrorResponseSchema).toBeDefined();

    expect(SourceDocumentFormatSchema).toBeDefined();
    expect(ExtractionStatusSchema).toBeDefined();
    expect(SourceLocatorSchema).toBeDefined();
    expect(SourceSegmentSchema).toBeDefined();
    expect(ExtractionWarningCodeSchema).toBeDefined();
    expect(ExtractionWarningSchema).toBeDefined();
    expect(SourceDocumentSchema).toBeDefined();
    expect(SourceReferenceSchema).toBeDefined();
    expect(typeof sourceReferenceResolves).toBe("function");
  });
});
