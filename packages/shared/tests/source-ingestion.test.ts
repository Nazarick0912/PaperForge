import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MAX_SOURCE_TABLE_COLUMNS,
  MAX_SOURCE_TABLE_GRID_SLOTS,
  MAX_SOURCE_TABLE_ROWS,
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceAiExtractionProvenanceSchema,
  SourceAuxiliaryContentSchema,
  SourceChartObservationSchema,
  SourceDetailedProvenanceSchema,
  SourceDocumentSchema,
  SourceEquationSchema,
  SourceExtractionOriginSchema,
  SourceFigureObservationSchema,
  SourceNormalizedBoundingBoxSchema,
  SourceSegmentEvidenceSchema,
  SourceTableSchema,
  SourceVisualAssetSchema,
  UnresolvedSourceVisualSchema,
  projectSourceSegmentText,
  projectSourceTableText,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceSegmentEvidence,
  type SourceTable,
} from "../src/index.js";
import {
  INGESTION_FIXTURE_IDS,
  SYNTHETIC_SHA256,
  enrichedPartialDocxFixture,
  enrichedReadyPdfFixture,
  enrichedReadyPptxFixture,
  enrichedUnusableAssetOnlyPdfFixture,
  partialPdfFixture,
  readableDocxFixture,
  readablePdfFixture,
  readablePptxFixture,
  unavailableProvenanceFixture,
  unusableScannedPdfFixture,
  validSourceDocumentFixtures,
} from "./fixtures/source-documents/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

describe("PF-04.2 Shared Ingestion Contracts", () => {
  describe("A. Legacy compatibility", () => {
    it("accepts every legacy SourceDocument fixture unchanged without injecting an ingestion object", () => {
      for (const legacyFixture of validSourceDocumentFixtures) {
        const parsed = SourceDocumentSchema.parse(legacyFixture);
        expect(parsed).toStrictEqual(legacyFixture);
        expect(Object.hasOwn(parsed, "ingestion")).toBe(false);
        expect(parsed.ingestion).toBeUndefined();
      }
    });

    it("preserves legacy sourceReferenceResolves semantics on both legacy and enriched documents", () => {
      expect(
        sourceReferenceResolves(
          {
            documentId: readablePdfFixture.id,
            segmentId: readablePdfFixture.segments[0]!.id,
          },
          readablePdfFixture,
        ),
      ).toBe(true);

      expect(
        sourceReferenceResolves(
          {
            documentId: enrichedReadyPdfFixture.id.toUpperCase(),
            segmentId: enrichedReadyPdfFixture.segments[2]!.id.toUpperCase(),
          },
          enrichedReadyPdfFixture,
        ),
      ).toBe(true);

      // Auxiliary IDs are NOT canonical segments and must never resolve as segmentId
      expect(
        sourceReferenceResolves(
          {
            documentId: enrichedReadyPdfFixture.id,
            segmentId: INGESTION_FIXTURE_IDS.enrichedPdf.auxHeaderId,
          },
          enrichedReadyPdfFixture,
        ),
      ).toBe(false);
    });

    it("preserves legacy fixtures including whitespace, partial, and unusable snapshots unchanged", () => {
      for (const fixture of [
        readablePdfFixture,
        partialPdfFixture,
        unusableScannedPdfFixture,
        readableDocxFixture,
        readablePptxFixture,
        unavailableProvenanceFixture,
      ]) {
        const result = SourceDocumentSchema.safeParse(fixture);
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data).toStrictEqual(fixture);
        }
      }
    });
  });

  describe("B. Evidence validation & cardinality (PF42-D02 & PF42-D05)", () => {
    it("accepts all representative enriched PDF, PPTX, DOCX, and unusable asset-only fixtures", () => {
      for (const fixture of [
        enrichedReadyPdfFixture,
        enrichedReadyPptxFixture,
        enrichedPartialDocxFixture,
        enrichedUnusableAssetOnlyPdfFixture,
      ]) {
        const parsed = SourceDocumentSchema.parse(fixture);
        expect(parsed).toStrictEqual(fixture);
        expect(parsed.ingestion?.version).toBe(SOURCE_INGESTION_SCHEMA_VERSION);
      }
    });

    it("rejects unsupported ingestion schema version", () => {
      const invalid = structuredClone(enrichedReadyPdfFixture) as unknown as {
        ingestion: { version: number };
      };
      invalid.ingestion.version = 2;
      expect(SourceDocumentSchema.safeParse(invalid).success).toBe(false);
    });

    it("rejects missing segment evidence record for a canonical segment", () => {
      const missingEvidence = structuredClone(enrichedReadyPdfFixture);
      missingEvidence.ingestion!.segmentEvidence.pop();

      const result = SourceDocumentSchema.safeParse(missingEvidence);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some((issue) => issue.path.join(".") === "ingestion.segmentEvidence"),
        ).toBe(true);
      }
    });

    it("rejects duplicate and case-only duplicate segment evidence links", () => {
      const duplicateEvidence = structuredClone(enrichedReadyPdfFixture);
      const first = structuredClone(duplicateEvidence.ingestion!.segmentEvidence[0]!);
      first.segmentId = first.segmentId.toUpperCase();
      duplicateEvidence.ingestion!.segmentEvidence[1] = first;

      const result = SourceDocumentSchema.safeParse(duplicateEvidence);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path.join(".") === "ingestion.segmentEvidence.1.segmentId",
          ),
        ).toBe(true);
      }
    });

    it("rejects evidence referencing a nonexistent segment", () => {
      const dangling = structuredClone(enrichedReadyPdfFixture);
      dangling.ingestion!.segmentEvidence[0]!.segmentId = "99999999-9999-4999-8999-999999999991";

      const result = SourceDocumentSchema.safeParse(dangling);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path.join(".") === "ingestion.segmentEvidence.0.segmentId",
          ),
        ).toBe(true);
      }
    });

    it("rejects out-of-order segmentEvidence that would establish a conflicting reading order", () => {
      const reordered = structuredClone(enrichedReadyPdfFixture);
      const [first, second, ...rest] = reordered.ingestion!.segmentEvidence;
      reordered.ingestion!.segmentEvidence = [second!, first!, ...rest];

      const result = SourceDocumentSchema.safeParse(reordered);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) => issue.path.join(".") === "ingestion.segmentEvidence.0.segmentId",
          ),
        ).toBe(true);
      }
    });

    it("accepts case-insensitive UUID matching between segments and segmentEvidence", () => {
      const mixedCase = structuredClone(enrichedReadyPdfFixture);
      mixedCase.ingestion!.segmentEvidence[0]!.segmentId = mixedCase.segments[0]!.id.toUpperCase();

      const result = SourceDocumentSchema.safeParse(mixedCase);
      expect(result.success).toBe(true);
    });

    it("rejects invalid origin, aiProvenance, visualAssetIds, and content combinations", () => {
      // 1. Native evidence carrying aiProvenance
      const nativeWithAiProv = {
        ...enrichedReadyPdfFixture.ingestion!.segmentEvidence[0]!,
        aiProvenance: { provider: "gemini", model: "gemini-2.5-flash" },
      };
      expect(SourceSegmentEvidenceSchema.safeParse(nativeWithAiProv).success).toBe(false);

      // 2. Native text duplicating text into recoveredText
      const nativeTextWithRecovered = {
        ...enrichedReadyPdfFixture.ingestion!.segmentEvidence[0]!,
        recoveredText: "Duplicated native text",
      };
      expect(SourceSegmentEvidenceSchema.safeParse(nativeTextWithRecovered).success).toBe(false);

      // 3. AI evidence missing aiProvenance
      const aiMissingProv = structuredClone(enrichedReadyPdfFixture.ingestion!.segmentEvidence[1]!);
      delete aiMissingProv.aiProvenance;
      expect(SourceSegmentEvidenceSchema.safeParse(aiMissingProv).success).toBe(false);

      // 4. AI evidence missing visualAssetIds
      const aiMissingAssets = structuredClone(
        enrichedReadyPdfFixture.ingestion!.segmentEvidence[1]!,
      );
      delete aiMissingAssets.visualAssetIds;
      expect(SourceSegmentEvidenceSchema.safeParse(aiMissingAssets).success).toBe(false);

      // 5. AI text missing recoveredText
      const aiTextMissingRecovered = structuredClone(
        enrichedReadyPdfFixture.ingestion!.segmentEvidence[1]!,
      );
      if (aiTextMissingRecovered.kind === "text") {
        delete aiTextMissingRecovered.recoveredText;
      }
      expect(SourceSegmentEvidenceSchema.safeParse(aiTextMissingRecovered).success).toBe(false);

      // 6. Native equation declaring inferred LaTeX
      const nativeInferredMath = {
        segmentId: INGESTION_FIXTURE_IDS.partialDocx.segNativeMathId,
        kind: "equation",
        origin: "native",
        provenance: {
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: "w:p[2]/m:oMath[1]",
        },
        equation: {
          latex: { source: "a^2 + b^2 = c^2", derivation: "inferred" },
        },
      };
      expect(SourceSegmentEvidenceSchema.safeParse(nativeInferredMath).success).toBe(false);

      // 7. AI equation declaring native LaTeX or nativeRepresentation
      const aiNativeMath = structuredClone(enrichedReadyPdfFixture.ingestion!.segmentEvidence[3]!);
      if (aiNativeMath.kind === "equation") {
        aiNativeMath.equation.latex = { source: "\\bar{X}", derivation: "native" };
      }
      expect(SourceSegmentEvidenceSchema.safeParse(aiNativeMath).success).toBe(false);

      const aiNativeRep = structuredClone(enrichedReadyPdfFixture.ingestion!.segmentEvidence[3]!);
      if (aiNativeRep.kind === "equation") {
        aiNativeRep.equation.nativeRepresentation = {
          format: "omml",
          source: "<m:oMath/>",
        };
      }
      expect(SourceSegmentEvidenceSchema.safeParse(aiNativeRep).success).toBe(false);

      // 8. Canonical DOCX segment evidence pointing to an auxiliary section (header/footnote)
      const canonicalFromFootnote = {
        segmentId: INGESTION_FIXTURE_IDS.partialDocx.segNativeBodyId,
        kind: "text",
        origin: "native",
        provenance: {
          kind: "docx",
          granularity: "structural-element",
          section: "footnote",
          elementId: "w:footnote[1]",
        },
      };
      expect(SourceSegmentEvidenceSchema.safeParse(canonicalFromFootnote).success).toBe(false);

      // 9. Duplicate visualAssetIds (case-only) within one evidence record
      const dupAssetRef = structuredClone(enrichedReadyPdfFixture.ingestion!.segmentEvidence[1]!);
      dupAssetRef.visualAssetIds = [
        INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
        INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id.toUpperCase(),
      ];
      expect(SourceSegmentEvidenceSchema.safeParse(dupAssetRef).success).toBe(false);
    });

    it("rejects mock-derived production evidence across origin, provider, model, and extra flags (PF42-D05)", () => {
      expect(SourceExtractionOriginSchema.safeParse("mock").success).toBe(false);
      expect(SourceExtractionOriginSchema.safeParse("MOCK").success).toBe(false);

      for (const badProvider of ["mock", "MOCK", "mock-ai", "ai_mock", "paperforge/mock"]) {
        expect(
          SourceAiExtractionProvenanceSchema.safeParse({
            provider: badProvider,
            model: "gemini-2.5-flash",
          }).success,
        ).toBe(false);
      }

      for (const badModel of ["mock", "mock-v1", "gemini-mock", "MOCK_VISION"]) {
        expect(
          SourceAiExtractionProvenanceSchema.safeParse({
            provider: "gemini",
            model: badModel,
          }).success,
        ).toBe(false);
      }

      // Rejects credential/billing/rawResponse/mock flags via strictObject
      for (const forbidden of [
        { apiKey: "secret" },
        { rawResponse: "{}" },
        { costUsd: 0.01 },
        { isMock: true },
      ]) {
        expect(
          SourceAiExtractionProvenanceSchema.safeParse({
            provider: "gemini",
            model: "gemini-2.5-flash",
            ...forbidden,
          }).success,
        ).toBe(false);
      }
    });
  });

  describe("C. Structured table validation (PF42-D03)", () => {
    it("accepts ordinary tables, merged headers, merged body cells, empty/unreadable states, and exact string fidelity", () => {
      const mergedBodyTable: SourceTable = {
        rowCount: 3,
        columnCount: 3,
        caption: "Merged Body & Exact String Fidelity",
        cells: [
          {
            row: 1,
            column: 1,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "empty" },
          },
          {
            row: 1,
            column: 2,
            rowSpan: 1,
            columnSpan: 2,
            role: "header",
            content: { state: "text", text: "Range | Metric" },
          },
          {
            row: 2,
            column: 1,
            rowSpan: 2,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: '  Group "A"\nLine 2  ' },
          },
          {
            row: 2,
            column: 2,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "20.0" },
          },
          {
            row: 2,
            column: 3,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "0" },
          },
          {
            row: 3,
            column: 2,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "[UNREADABLE]" },
          },
          {
            row: 3,
            column: 3,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "unreadable" },
          },
        ],
      };

      const parsed = SourceTableSchema.parse(mergedBodyTable);
      expect(parsed).toStrictEqual(mergedBodyTable);

      const projected = projectSourceTableText(parsed);
      expect(projected).toContain('value="[UNREADABLE]"');
      expect(projected).toContain("value=<UNREADABLE>");
      expect(projected).toContain("value=<EMPTY>");
      expect(projected).toContain('value="20.0"');
      expect(projected).toContain('value="0"');
      expect(projected).toContain('value="  Group \\"A\\"\\nLine 2  "');
    });

    it("rejects duplicate anchors, overlapping spans, out-of-bounds coordinates, invalid spans, and incomplete grids", () => {
      // Duplicate anchor
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 2,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "A" },
            },
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "B" },
            },
          ],
        }).success,
      ).toBe(false);

      // Overlapping merged span
      expect(
        SourceTableSchema.safeParse({
          rowCount: 2,
          columnCount: 2,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 2,
              role: "header",
              content: { state: "text", text: "Wide" },
            },
            {
              row: 1,
              column: 2,
              rowSpan: 2,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "Overlap" },
            },
            {
              row: 2,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "BottomLeft" },
            },
          ],
        }).success,
      ).toBe(false);

      // Out-of-bounds coordinate
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 1,
          cells: [
            {
              row: 2,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "OOB" },
            },
          ],
        }).success,
      ).toBe(false);

      // Span extending past declared bounds
      expect(
        SourceTableSchema.safeParse({
          rowCount: 2,
          columnCount: 2,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 3,
              role: "header",
              content: { state: "text", text: "Too wide" },
            },
          ],
        }).success,
      ).toBe(false);

      // Overflow-adjacent span
      expect(
        SourceTableSchema.safeParse({
          rowCount: 2,
          columnCount: 2,
          cells: [
            {
              row: 2,
              column: 1,
              rowSpan: Number.MAX_SAFE_INTEGER,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "Overflow" },
            },
          ],
        }).success,
      ).toBe(false);

      // Zero or fractional coordinates/spans
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 1,
          cells: [
            {
              row: 0,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "Zero" },
            },
          ],
        }).success,
      ).toBe(false);
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 1,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1.5,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "Frac" },
            },
          ],
        }).success,
      ).toBe(false);

      // Incomplete grid coverage (omitted cell must not be silently inferred as empty)
      expect(
        SourceTableSchema.safeParse({
          rowCount: 2,
          columnCount: 2,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "header",
              content: { state: "text", text: "H1" },
            },
            {
              row: 1,
              column: 2,
              rowSpan: 1,
              columnSpan: 1,
              role: "header",
              content: { state: "text", text: "H2" },
            },
            {
              row: 2,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "D1" },
            },
          ],
        }).success,
      ).toBe(false);

      // Blank text state rejected (must use { state: "empty" })
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 1,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "   " },
            },
          ],
        }).success,
      ).toBe(false);

      // All-empty / all-unreadable table rejected
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 2,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "header",
              content: { state: "empty" },
            },
            {
              row: 1,
              column: 2,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "unreadable" },
            },
          ],
        }).success,
      ).toBe(false);

      // Numeric cell value (must remain string) and extra fields rejected
      expect(
        SourceTableSchema.safeParse({
          rowCount: 1,
          columnCount: 1,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: 20.0 },
            },
          ],
        }).success,
      ).toBe(false);
    });

    it("rejects oversized or adversarial table dimensions without allocating proportional memory", () => {
      const adversarialMassive = SourceTableSchema.safeParse({
        rowCount: 1_000_000_000,
        columnCount: 1_000_000_000,
        cells: [
          {
            row: 1,
            column: 1,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "x" },
          },
        ],
      });
      expect(adversarialMassive.success).toBe(false);

      // Individually within max rows/cols, but product exceeds MAX_SOURCE_TABLE_GRID_SLOTS
      expect(MAX_SOURCE_TABLE_ROWS * MAX_SOURCE_TABLE_COLUMNS).toBeGreaterThan(
        MAX_SOURCE_TABLE_GRID_SLOTS,
      );
      const productOverflow = SourceTableSchema.safeParse({
        rowCount: MAX_SOURCE_TABLE_ROWS,
        columnCount: MAX_SOURCE_TABLE_COLUMNS,
        cells: [
          {
            row: 1,
            column: 1,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "text", text: "x" },
          },
        ],
      });
      expect(productOverflow.success).toBe(false);
    });
  });

  describe("D. Mathematical, figure, and chart observations", () => {
    it("validates equations requiring at least one representation and preserves exact symbols", () => {
      // Missing all representations rejected
      expect(SourceEquationSchema.safeParse({}).success).toBe(false);
      expect(SourceEquationSchema.safeParse({ isApproximate: true }).success).toBe(false);

      // Native OMML without fabricated LaTeX accepted
      expect(
        SourceEquationSchema.safeParse({
          nativeRepresentation: {
            format: "omml",
            source: "<m:oMath><m:t>x &lt;= 1.00</m:t></m:oMath>",
          },
        }).success,
      ).toBe(true);

      // Display text distinct from inferred/normalized LaTeX
      const eq = SourceEquationSchema.parse({
        displayText: "X vs X̄; a < b vs a <= b; -0.50 +/- 0.05; x_1^2",
        latex: {
          source:
            "X \\text{ vs } \\bar{X};\\; a < b \\text{ vs } a \\le b;\\; -0.50 \\pm 0.05;\\; x_1^2",
          derivation: "inferred",
        },
        isApproximate: true,
      });
      expect(eq.displayText).toContain("X̄");
      expect(eq.displayText).toContain("<=");
      expect(eq.displayText).toContain("+/-");
      expect(eq.latex?.derivation).toBe("inferred");
    });

    it("enforces figure component uniqueness, valid relationship endpoints, and supports undirected/unknown/arrowless figures", () => {
      // Valid figure with directed, undirected, and unknown relationships
      const validFigure = SourceFigureObservationSchema.safeParse({
        caption: "Process States",
        visibleLabels: ["Ready", "Running", "Blocked"],
        components: [
          { id: "c1", label: "Ready" },
          { id: "c2", label: "Running" },
          { id: "c3", label: "Blocked", approximateValue: "~20ms" },
        ],
        relationships: [
          { fromComponentId: "c1", toComponentId: "c2", direction: "directed", label: "dispatch" },
          { fromComponentId: "c2", toComponentId: "c3", direction: "undirected" },
          { fromComponentId: "c3", toComponentId: "c1", direction: "unknown", isApproximate: true },
        ],
      });
      expect(validFigure.success).toBe(true);

      // Duplicate component ID rejected
      const duplicateComponent = SourceFigureObservationSchema.safeParse({
        visibleLabels: ["A", "B"],
        components: [
          { id: "node-1", label: "A" },
          { id: "node-1", label: "B" },
        ],
        relationships: [],
      });
      expect(duplicateComponent.success).toBe(false);

      // Dangling relationship endpoints rejected
      const danglingFrom = SourceFigureObservationSchema.safeParse({
        visibleLabels: ["A"],
        components: [{ id: "node-1", label: "A" }],
        relationships: [
          { fromComponentId: "missing", toComponentId: "node-1", direction: "directed" },
        ],
      });
      expect(danglingFrom.success).toBe(false);

      const danglingTo = SourceFigureObservationSchema.safeParse({
        visibleLabels: ["A"],
        components: [{ id: "node-1", label: "A" }],
        relationships: [
          { fromComponentId: "node-1", toComponentId: "missing", direction: "unknown" },
        ],
      });
      expect(danglingTo.success).toBe(false);

      // Empty figure observation with zero observable facts rejected
      expect(
        SourceFigureObservationSchema.safeParse({
          visibleLabels: [],
          components: [],
          relationships: [],
        }).success,
      ).toBe(false);
    });

    it("distinguishes exact and approximate chart values and supports EXP-09 rotated bar chart without y-axis scale", () => {
      const exactAndApprox = SourceChartObservationSchema.safeParse({
        chartType: "line",
        title: "Latency Trend",
        xAxis: { label: "Load", unit: "req/s", ticks: ["10", "50", "100"], scaleAvailable: true },
        yAxis: { label: "p95", unit: "ms", scaleAvailable: true },
        seriesLabels: ["Baseline"],
        observedValues: [
          { precision: "exact", category: "10", series: "Baseline", valueText: "12.0", unit: "ms" },
          {
            precision: "approximate",
            category: "100",
            series: "Baseline",
            estimate: "~45 ms",
            basis: "visually interpolated between 40 and 50 gridlines",
          },
        ],
      });
      expect(exactAndApprox.success).toBe(true);

      // Approximate value without basis qualification rejected
      expect(
        SourceChartObservationSchema.safeParse({
          chartType: "bar",
          observedValues: [{ precision: "approximate", category: "Q1", estimate: "high" }],
        }).success,
      ).toBe(false);

      // Empty chart observation with zero observable facts rejected
      expect(
        SourceChartObservationSchema.safeParse({
          chartType: "bar",
          observedValues: [],
        }).success,
      ).toBe(false);
    });
  });

  describe("E. Detailed source provenance & format compatibility", () => {
    it("rejects invalid or non-finite normalized bounding boxes", () => {
      for (const badBox of [
        { x0: -0.1, y0: 0, x1: 0.5, y1: 0.5 },
        { x0: 0, y0: 0, x1: 1.1, y1: 0.5 },
        { x0: 0.5, y0: 0.1, x1: 0.5, y1: 0.8 },
        { x0: 0.7, y0: 0.1, x1: 0.2, y1: 0.8 },
        { x0: 0.1, y0: 0.8, x1: 0.5, y1: 0.8 },
        { x0: 0.1, y0: 0.9, x1: 0.5, y1: 0.2 },
        { x0: Number.NaN, y0: 0, x1: 0.5, y1: 0.5 },
        { x0: 0, y0: 0, x1: Number.POSITIVE_INFINITY, y1: 0.5 },
        { x0: Number.NEGATIVE_INFINITY, y0: 0, x1: 0.5, y1: 0.5 },
      ]) {
        expect(SourceNormalizedBoundingBoxSchema.safeParse(badBox).success).toBe(false);
      }
    });

    it("enforces coordinate granularity rules across PDF, DOCX, and PPTX", () => {
      // PDF page granularity forbids bounds and regionId
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pdf",
          pageNumber: 1,
          granularity: "page",
          bounds: { x0: 0, y0: 0, x1: 1, y1: 1 },
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pdf",
          pageNumber: 1,
          granularity: "page",
          regionId: "reg-1",
        }).success,
      ).toBe(false);
      // PDF region granularity requires bounds
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pdf",
          pageNumber: 1,
          granularity: "region",
          regionId: "reg-1",
        }).success,
      ).toBe(false);

      // DOCX forbids pageNumber and bounds, and forbids paragraphNumber outside body
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: "w:p[1]",
          pageNumber: 1,
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: "w:p[1]",
          bounds: { x0: 0, y0: 0, x1: 1, y1: 1 },
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "docx",
          granularity: "structural-element",
          section: "footnote",
          elementId: "w:footnote[1]",
          paragraphNumber: 1,
        }).success,
      ).toBe(false);

      // PPTX slide forbids bounds/shapeId/shapeName; structural-element requires shapeId & forbids bounds; region requires bounds
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pptx",
          slideNumber: 1,
          granularity: "slide",
          bounds: { x0: 0, y0: 0, x1: 1, y1: 1 },
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pptx",
          slideNumber: 1,
          granularity: "slide",
          shapeId: "sp-1",
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pptx",
          slideNumber: 1,
          granularity: "structural-element",
          shapeName: "Title",
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pptx",
          slideNumber: 1,
          granularity: "structural-element",
          shapeId: "sp-1",
          bounds: { x0: 0, y0: 0, x1: 1, y1: 1 },
        }).success,
      ).toBe(false);
      expect(
        SourceDetailedProvenanceSchema.safeParse({
          kind: "pptx",
          slideNumber: 1,
          granularity: "region",
          shapeId: "sp-1",
        }).success,
      ).toBe(false);
    });

    it("rejects conflicting canonical locators vs detailed provenance and mismatched document formats", () => {
      // PDF page mismatch between segment.locator (page 1) and evidence.provenance (page 2)
      const pdfMismatch = structuredClone(enrichedReadyPdfFixture);
      if (pdfMismatch.ingestion!.segmentEvidence[0]!.provenance.kind === "pdf") {
        pdfMismatch.ingestion!.segmentEvidence[0]!.provenance.pageNumber = 2;
      }
      expect(SourceDocumentSchema.safeParse(pdfMismatch).success).toBe(false);

      // PPTX slide mismatch between segment.locator (slide 1) and evidence.provenance (slide 3)
      const pptxMismatch = structuredClone(enrichedReadyPptxFixture);
      if (pptxMismatch.ingestion!.segmentEvidence[0]!.provenance.kind === "pptx") {
        pptxMismatch.ingestion!.segmentEvidence[0]!.provenance.slideNumber = 3;
      }
      expect(SourceDocumentSchema.safeParse(pptxMismatch).success).toBe(false);

      // DOCX paragraph mismatch between segment.locator (paragraph 1) and evidence.provenance (paragraph 4)
      const docxMismatch = structuredClone(enrichedPartialDocxFixture);
      if (docxMismatch.ingestion!.segmentEvidence[0]!.provenance.kind === "docx") {
        docxMismatch.ingestion!.segmentEvidence[0]!.provenance.paragraphNumber = 4;
      }
      expect(SourceDocumentSchema.safeParse(docxMismatch).success).toBe(false);

      // Format mismatch on asset provenance (PPTX provenance inside PDF document)
      const wrongFormatAsset = structuredClone(enrichedReadyPdfFixture);
      wrongFormatAsset.ingestion!.visualAssets[0]!.provenance = {
        kind: "pptx",
        slideNumber: 2,
        granularity: "slide",
      };
      expect(SourceDocumentSchema.safeParse(wrongFormatAsset).success).toBe(false);

      // Format mismatch on auxiliary content provenance
      const wrongFormatAux = structuredClone(enrichedReadyPdfFixture);
      wrongFormatAux.ingestion!.auxiliaryContent[0]!.provenance = {
        kind: "docx",
        granularity: "structural-element",
        section: "header",
        elementId: "hdr-1",
      };
      expect(SourceDocumentSchema.safeParse(wrongFormatAux).success).toBe(false);
    });
  });

  describe("F. Visual asset descriptors, derivations, cycles, and references", () => {
    it("enforces original vs derived asset contracts, dimension pairing, hash/MIME syntax, and strict fields", () => {
      // embedded-original must not declare derivedFrom
      expect(
        SourceVisualAssetSchema.safeParse({
          id: INGESTION_FIXTURE_IDS.enrichedPptx.assetEmbeddedDiagramId,
          kind: "embedded-original",
          mimeType: "image/x-emf",
          sha256: SYNTHETIC_SHA256.a,
          byteLength: 1024,
          provenance: {
            kind: "docx",
            granularity: "structural-element",
            section: "body",
            elementId: "img-1",
          },
          derivedFrom: {
            assetId: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
            transformation: "invalid",
          },
        }).success,
      ).toBe(false);

      // derived-image requires derivedFrom
      expect(
        SourceVisualAssetSchema.safeParse({
          id: INGESTION_FIXTURE_IDS.enrichedPptx.assetDerivedDiagramPngId,
          kind: "derived-image",
          mimeType: "image/png",
          sha256: SYNTHETIC_SHA256.a,
          byteLength: 1024,
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        }).success,
      ).toBe(false);

      // rendered-page rejects DOCX provenance
      expect(
        SourceVisualAssetSchema.safeParse({
          id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
          kind: "rendered-page",
          mimeType: "image/png",
          sha256: SYNTHETIC_SHA256.a,
          byteLength: 1024,
          provenance: {
            kind: "docx",
            granularity: "structural-element",
            section: "body",
            elementId: "w:p[1]",
          },
        }).success,
      ).toBe(false);

      // Width without height rejected (and vice versa)
      expect(
        SourceVisualAssetSchema.safeParse({
          id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
          kind: "rendered-page",
          mimeType: "image/png",
          sha256: SYNTHETIC_SHA256.a,
          byteLength: 1024,
          widthPx: 800,
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        }).success,
      ).toBe(false);

      // Invalid sha256 (too short, uppercase, non-hex) and invalid MIME rejected
      for (const badHash of ["abc123", SYNTHETIC_SHA256.a.toUpperCase(), "g".repeat(64)]) {
        expect(
          SourceVisualAssetSchema.safeParse({
            id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
            kind: "rendered-page",
            mimeType: "image/png",
            sha256: badHash,
            byteLength: 1024,
            provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          }).success,
        ).toBe(false);
      }

      for (const badMime of ["png", "image/png; charset=utf-8", "image /png", ""]) {
        expect(
          SourceVisualAssetSchema.safeParse({
            id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
            kind: "rendered-page",
            mimeType: badMime,
            sha256: SYNTHETIC_SHA256.a,
            byteLength: 1024,
            provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          }).success,
        ).toBe(false);
      }

      // Private storage / binary / credential fields rejected
      for (const forbidden of [
        { rawBytes: "abc" },
        { base64: "iVBORw0KGgo=" },
        { filePath: "/tmp/a.png" },
        { storageKey: ".data/assets/1" },
        { url: "http://127.0.0.1:3000/a.png" },
      ]) {
        expect(
          SourceVisualAssetSchema.safeParse({
            id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
            kind: "rendered-page",
            mimeType: "image/png",
            sha256: SYNTHETIC_SHA256.a,
            byteLength: 1024,
            provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            ...forbidden,
          }).success,
        ).toBe(false);
      }
    });

    it("rejects duplicate asset IDs, missing parent assets, self-references, multi-node cycles, and dangling evidence asset references", () => {
      // Duplicate asset ID (case-only)
      const dupAsset = structuredClone(enrichedReadyPdfFixture);
      const dupCopy = structuredClone(dupAsset.ingestion!.visualAssets[0]!);
      dupCopy.id = dupCopy.id.toUpperCase();
      dupAsset.ingestion!.visualAssets.push(dupCopy);
      expect(SourceDocumentSchema.safeParse(dupAsset).success).toBe(false);

      // Missing parent asset
      const missingParent = structuredClone(enrichedReadyPdfFixture);
      const derived = missingParent.ingestion!.visualAssets[2]!;
      if (derived.kind === "derived-image") {
        derived.derivedFrom.assetId = "99999999-9999-4999-8999-999999999992";
      }
      expect(SourceDocumentSchema.safeParse(missingParent).success).toBe(false);

      // Self-reference
      const selfRef = structuredClone(enrichedReadyPdfFixture);
      const selfDerived = selfRef.ingestion!.visualAssets[2]!;
      if (selfDerived.kind === "derived-image") {
        selfDerived.derivedFrom.assetId = selfDerived.id.toUpperCase();
      }
      expect(SourceDocumentSchema.safeParse(selfRef).success).toBe(false);

      // Multi-node 3-cycle: A -> B -> C -> A
      const cycleDoc = structuredClone(enrichedReadyPdfFixture);
      const idA = "75000000-0000-4000-8000-000000000001";
      const idB = "75000000-0000-4000-8000-000000000002";
      const idC = "75000000-0000-4000-8000-000000000003";
      cycleDoc.ingestion!.visualAssets.push(
        {
          id: idA,
          kind: "derived-image",
          mimeType: "image/png",
          sha256: SYNTHETIC_SHA256.d,
          byteLength: 100,
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          derivedFrom: { assetId: idB, transformation: "step-1" },
        },
        {
          id: idB,
          kind: "derived-image",
          mimeType: "image/png",
          sha256: SYNTHETIC_SHA256.e,
          byteLength: 100,
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          derivedFrom: { assetId: idC, transformation: "step-2" },
        },
        {
          id: idC,
          kind: "derived-image",
          mimeType: "image/png",
          sha256: SYNTHETIC_SHA256.f,
          byteLength: 100,
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          derivedFrom: { assetId: idA.toUpperCase(), transformation: "step-3" },
        },
      );
      const cycleResult = SourceDocumentSchema.safeParse(cycleDoc);
      expect(cycleResult.success).toBe(false);
      if (!cycleResult.success) {
        expect(
          cycleResult.error.issues.some((issue) => issue.message.includes("derivation cycle")),
        ).toBe(true);
      }

      // Missing evidence asset reference
      const danglingEvAsset = structuredClone(enrichedReadyPdfFixture);
      danglingEvAsset.ingestion!.segmentEvidence[1]!.visualAssetIds = [
        "99999999-9999-4999-8999-999999999993",
      ];
      expect(SourceDocumentSchema.safeParse(danglingEvAsset).success).toBe(false);

      // Case-insensitive asset reference resolution succeeds
      const upperRef = structuredClone(enrichedReadyPdfFixture);
      upperRef.ingestion!.segmentEvidence[1]!.visualAssetIds = [
        INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id.toUpperCase(),
      ];
      expect(SourceDocumentSchema.safeParse(upperRef).success).toBe(true);
    });
  });

  describe("G. Deterministic text projection (PF42-D04)", () => {
    it("produces identical output across repeated invocations and independent of table cell array order without mutating frozen inputs", () => {
      const tableEvidence = enrichedReadyPdfFixture.ingestion!.segmentEvidence[2]!;
      expect(tableEvidence.kind).toBe("table");
      if (tableEvidence.kind !== "table") return;

      const frozenOriginal = deepFreeze(structuredClone(tableEvidence));
      const shuffled = structuredClone(tableEvidence);
      shuffled.table.cells.reverse();
      const frozenShuffled = deepFreeze(shuffled);

      const first = projectSourceSegmentText(frozenOriginal);
      const second = projectSourceSegmentText(frozenOriginal);
      const fromShuffled = projectSourceSegmentText(frozenShuffled);

      expect(first).toBe(second);
      expect(first).toBe(fromShuffled);
    });

    it("preserves native text verbatim and enforces explicit AI attribution, uncertainty, and interpretation exclusion", () => {
      const nativeEv = enrichedReadyPdfFixture.ingestion!.segmentEvidence[0]!;
      const nativeText = enrichedReadyPdfFixture.segments[0]!.text;
      expect(projectSourceSegmentText(nativeEv, { nativeSegmentText: nativeText })).toBe(
        nativeText,
      );
      expect(() => projectSourceSegmentText(nativeEv)).toThrow(TypeError);

      // AI text projection includes origin + uncertainty and excludes interpretation
      const aiTextEv = enrichedReadyPdfFixture.ingestion!.segmentEvidence[1]!;
      const aiProjected = projectSourceSegmentText(aiTextEv);
      expect(aiProjected).toContain("[SOURCE: AI | KIND: text]");
      expect(aiProjected).toContain("[UNCERTAINTY: low]");
      expect(aiProjected).toContain("Sample mean X̄ approximates population mean μ.");
      expect(aiProjected).not.toContain("introductory statistics reminder");
      expect(aiProjected).not.toContain("gemini-2.5-flash");

      // Figure projection excludes interpretation and includes limitations & unreadable elements
      const figureEv = enrichedReadyPptxFixture.ingestion!.segmentEvidence[0]!;
      const figureProjected = projectSourceSegmentText(figureEv);
      expect(figureProjected).toContain("[SOURCE: AI | KIND: figure]");
      expect(figureProjected).toContain("unreadable-elements:");
      expect(figureProjected).not.toContain("relationships:");
      expect(figureProjected).not.toContain("Textbook convention");

      // Chart projection distinguishes approximate values and omits fabricated exact scores
      const chartEv = enrichedReadyPptxFixture.ingestion!.segmentEvidence[1]!;
      const chartProjected = projectSourceSegmentText(chartEv);
      expect(chartProjected).toContain("[SOURCE: AI | KIND: chart]");
      expect(chartProjected).toContain("y-axis: scale=unavailable");
      expect(chartProjected).toContain('approximate category="Q2"');
      expect(chartProjected).toContain("Observed relative ordering: Q2 > Q4 > Q1 > Q3");
    });

    it("rejects conflicting canonical segment.text and stripped AI attribution", () => {
      // Stripped AI attribution on AI-recovered text segment
      const strippedAiText = structuredClone(enrichedReadyPdfFixture);
      strippedAiText.segments[1]!.text =
        "Scanned Handout Note: Sample mean X̄ approximates population mean μ.";
      const strippedResult = SourceDocumentSchema.safeParse(strippedAiText);
      expect(strippedResult.success).toBe(false);
      if (!strippedResult.success) {
        expect(
          strippedResult.error.issues.some((issue) => issue.path.join(".") === "segments.1.text"),
        ).toBe(true);
      }

      // Altered table segment text rejected
      const mismatchedTable = structuredClone(enrichedReadyPdfFixture);
      mismatchedTable.segments[2]!.text = "Tampered table summary";
      expect(SourceDocumentSchema.safeParse(mismatchedTable).success).toBe(false);
    });
  });

  describe("I. Extraction status compatibility & unresolved/auxiliary semantics", () => {
    it("rejects a ready document containing unresolved meaningful visuals", () => {
      const readyWithUnresolved = structuredClone(enrichedPartialDocxFixture);
      readyWithUnresolved.status = "ready";
      readyWithUnresolved.warnings = [];

      const result = SourceDocumentSchema.safeParse(readyWithUnresolved);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.join(".") === "status")).toBe(true);
      }
    });

    it("rejects unresolved visuals with missing, incompatible, or location-mismatched canonical warnings", () => {
      // Out-of-bounds warningIndex
      const badIndex = structuredClone(enrichedPartialDocxFixture);
      badIndex.ingestion!.unresolvedVisuals[0]!.warningIndex = 5;
      expect(SourceDocumentSchema.safeParse(badIndex).success).toBe(false);

      // Incompatible warning code (NO_USABLE_TEXT cannot represent an unresolved visual by itself)
      const incompatibleWarning = structuredClone(enrichedUnusableAssetOnlyPdfFixture);
      incompatibleWarning.ingestion!.unresolvedVisuals[0]!.warningIndex = 0;
      expect(SourceDocumentSchema.safeParse(incompatibleWarning).success).toBe(false);

      // Location mismatch between warning.locator (page 2) and unresolved.provenance (page 1)
      const mismatchedLoc = structuredClone(enrichedUnusableAssetOnlyPdfFixture);
      mismatchedLoc.warnings[1]!.locator = { kind: "pdf-page", pageNumber: 2 };
      expect(SourceDocumentSchema.safeParse(mismatchedLoc).success).toBe(false);
    });

    it("prevents auxiliary-only documents from becoming ready or partial while accepting unusable", () => {
      const auxOnlyBase: SourceDocument = {
        id: "76000000-0000-4000-8000-000000000001",
        fileName: "HeaderFooterOnly.pdf",
        format: "pdf",
        status: "unusable",
        segments: [],
        warnings: [
          {
            code: "NO_USABLE_TEXT",
            message: "Document contains only running headers and no main instructional content.",
          },
        ],
        ingestion: {
          version: 1,
          segmentEvidence: [],
          visualAssets: [],
          auxiliaryContent: [
            {
              id: "76000000-0000-4000-8000-000000000301",
              kind: "header",
              text: "Running Header Only",
              origin: "native",
              provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            },
          ],
          unresolvedVisuals: [],
        },
      };

      expect(SourceDocumentSchema.safeParse(auxOnlyBase).success).toBe(true);
      expect(
        SourceDocumentSchema.safeParse({ ...auxOnlyBase, status: "ready", warnings: [] }).success,
      ).toBe(false);
      expect(
        SourceDocumentSchema.safeParse({
          ...auxOnlyBase,
          status: "partial",
          warnings: [{ code: "OTHER_LIMITATION", message: "Header only." }],
        }).success,
      ).toBe(false);
    });

    it("accepts a ready document with a chart lacking a numerical y-axis scale without requiring warnings", () => {
      expect(enrichedReadyPptxFixture.status).toBe("ready");
      expect(enrichedReadyPptxFixture.warnings).toHaveLength(0);
      expect(SourceDocumentSchema.safeParse(enrichedReadyPptxFixture).success).toBe(true);
    });

    it("rejects auxiliary records colliding with canonical segment IDs and validates auxiliary origin rules", () => {
      const collidingAux = structuredClone(enrichedReadyPdfFixture);
      collidingAux.ingestion!.auxiliaryContent[0]!.id = collidingAux.segments[0]!.id.toUpperCase();
      expect(SourceDocumentSchema.safeParse(collidingAux).success).toBe(false);

      // AI auxiliary content without aiProvenance rejected
      expect(
        SourceAuxiliaryContentSchema.safeParse({
          id: "77000000-0000-4000-8000-000000000301",
          kind: "footer",
          text: "Scanned footer",
          origin: "ai",
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        }).success,
      ).toBe(false);

      // Unresolved visual rejects duplicate visualAssetIds
      expect(
        UnresolvedSourceVisualSchema.safeParse({
          id: "77000000-0000-4000-8000-000000000401",
          reasonCode: "UNREADABLE_SOURCE",
          explanation: "Blurry scan",
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          visualAssetIds: [
            INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
            INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id.toUpperCase(),
          ],
          warningIndex: 0,
        }).success,
      ).toBe(false);
    });

    it("converts SourceDocumentSchema via z.toJSONSchema() without error", () => {
      const jsonSchema = z.toJSONSchema(SourceDocumentSchema) as Record<string, unknown>;
      expect(jsonSchema).toBeTypeOf("object");
      expect(JSON.stringify(jsonSchema).length).toBeGreaterThan(0);
    });
  });

  describe("Additional table & evidence invariants", () => {
    it("supports AI-recovered tables with explicit AI attribution in deterministic projection", () => {
      const aiTableEvidence: SourceSegmentEvidence = {
        segmentId: "78000000-0000-4000-8000-000000000101",
        kind: "table",
        origin: "ai",
        aiProvenance: {
          provider: "gemini",
          model: "gemini-2.5-flash",
          promptVersion: "v2",
        },
        provenance: {
          kind: "pdf",
          pageNumber: 1,
          granularity: "region",
          bounds: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.4 },
        },
        visualAssetIds: [INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id],
        table: {
          rowCount: 2,
          columnCount: 2,
          cells: [
            {
              row: 1,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "header",
              content: { state: "text", text: "Key" },
            },
            {
              row: 1,
              column: 2,
              rowSpan: 1,
              columnSpan: 1,
              role: "header",
              content: { state: "text", text: "Interval" },
            },
            {
              row: 2,
              column: 1,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "X" },
            },
            {
              row: 2,
              column: 2,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: "[-1.5, 2.0)" },
            },
          ],
        },
      };

      const projected = projectSourceSegmentText(aiTableEvidence);
      expect(projected.startsWith("[SOURCE: AI | KIND: table]\n[TABLE rows=2 cols=2]")).toBe(true);
      expect(projected).toContain('value="[-1.5, 2.0)"');
    });
  });
});
