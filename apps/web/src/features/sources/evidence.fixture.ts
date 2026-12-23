import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";

const ASSET_ID = "33333333-3333-4333-8333-333333333333";
const SEG_NATIVE_ID = "44444444-4444-4444-8444-444444444441";
const SEG_TABLE_ID = "44444444-4444-4444-8444-444444444442";
const SEG_EQ_ID = "44444444-4444-4444-8444-444444444443";
const SEG_FIG_ID = "44444444-4444-4444-8444-444444444444";
const SEG_CHART_ID = "44444444-4444-4444-8444-444444444445";
const UNRESOLVED_ID = "55555555-5555-4555-8555-555555555555";

const REGION_PROVENANCE = {
  kind: "pdf" as const,
  pageNumber: 1,
  granularity: "region" as const,
  regionId: "p1-r1-mixed",
  bounds: { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.65 },
};

const AI_PROVENANCE = {
  provider: "test-image-service",
  model: "test-reader",
  promptVersion: "exp07-prompt-v2",
  responseSchemaVersion: "exp07-response-v2",
};

export function makeRichHybridSource(id: string): SourceDocument {
  const tableEvidence: SourceSegmentEvidence = {
    segmentId: SEG_TABLE_ID,
    kind: "table",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    limitations: ["Cell r2c4 was marked unreadable during extraction."],
    extractionLosses: [
      {
        reason: "unreadable-content",
        explanation: "Cell r2c4 could not be read reliably.",
        warningIndex: 0,
      },
    ],
    interpretation: {
      summary: "Synthetic AI interpretation excluded from generation context.",
    },
    table: {
      caption: "Table 1. Readings",
      rowCount: 2,
      columnCount: 4,
      cells: [
        {
          row: 1,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Reading" },
        },
        {
          row: 1,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Literal" },
        },
        {
          row: 1,
          column: 3,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Blank" },
        },
        {
          row: 1,
          column: 4,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Blurry" },
        },
        {
          row: 2,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "20.0" },
        },
        {
          row: 2,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "NA" },
        },
        { row: 2, column: 3, rowSpan: 1, columnSpan: 1, role: "data", content: { state: "empty" } },
        {
          row: 2,
          column: 4,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "unreadable" },
        },
      ],
    },
  };

  const equationEvidence: SourceSegmentEvidence = {
    segmentId: SEG_EQ_ID,
    kind: "equation",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    uncertainty: { level: "medium", notes: ["Exponent slightly blurred."] },
    equation: {
      displayText: "E = mc²",
      latex: { source: "E = mc^2", derivation: "inferred" },
      isApproximate: true,
    },
  };

  const figureEvidence: SourceSegmentEvidence = {
    segmentId: SEG_FIG_ID,
    kind: "figure",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    figure: {
      visibleLabels: ["Input", "Controller"],
      components: [
        { id: "n1", label: "Input", kind: "node" },
        { id: "n2", label: "Controller", kind: "process", approximateValue: "~5V" },
      ],
      relationships: [
        { fromComponentId: "n1", toComponentId: "n2", direction: "directed", label: "signal" },
      ],
    },
  };

  const chartEvidence: SourceSegmentEvidence = {
    segmentId: SEG_CHART_ID,
    kind: "chart",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    chart: {
      chartType: "bar",
      title: "Enrollment Trend",
      yAxis: { label: "Students", unit: "count", ticks: ["0", "50", "100"], scaleAvailable: true },
      observedValues: [
        {
          precision: "approximate",
          category: "2024",
          estimate: "~80",
          basis: "Visual estimation from plotted chart axis scale",
        },
      ],
      trends: ["Upward trend across 2023-2024."],
    },
  };

  const nativeEvidence: SourceSegmentEvidence = {
    segmentId: SEG_NATIVE_ID,
    kind: "text",
    origin: "native",
    provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
  };

  return {
    id,
    fileName: "hybrid-lab.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: SEG_NATIVE_ID,
        text: "Native textbook explanation kept verbatim.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_TABLE_ID,
        text: projectSourceSegmentText(tableEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_EQ_ID,
        text: projectSourceSegmentText(equationEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_FIG_ID,
        text: projectSourceSegmentText(figureEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_CHART_ID,
        text: projectSourceSegmentText(chartEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [
      {
        code: "UNREADABLE_CONTENT",
        message: "Page 1 table contains an unreadable cell.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [
        nativeEvidence,
        tableEvidence,
        equationEvidence,
        figureEvidence,
        chartEvidence,
      ],
      visualAssets: [
        {
          id: ASSET_ID,
          kind: "rendered-region",
          mimeType: "image/png",
          sha256: "a".repeat(64),
          byteLength: 2048,
          widthPx: 320,
          heightPx: 200,
          provenance: REGION_PROVENANCE,
        },
      ],
      auxiliaryContent: [],
      unresolvedVisuals: [
        {
          id: UNRESOLVED_ID,
          reasonCode: "UNREADABLE_SOURCE",
          explanation: "One table cell remained blurry after visual extraction.",
          provenance: REGION_PROVENANCE,
          visualAssetIds: [ASSET_ID],
          limitations: ["Blurry pixel region near bottom-right corner."],
          warningIndex: 0,
        },
      ],
    },
  };
}
