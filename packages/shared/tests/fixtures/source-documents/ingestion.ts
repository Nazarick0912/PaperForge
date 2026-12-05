import {
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "../../../src/index.js";

/**
 * Deterministic synthetic UUID v4 constants and SHA-256 digests for PF-04.2
 * enriched SourceDocument test fixtures. Strictly synthetic demonstration material.
 */
export const INGESTION_FIXTURE_IDS = {
  enrichedPdf: {
    documentId: "71000000-0000-4000-8000-000000000001",
    segNativeTextId: "71000000-0000-4000-8000-000000000101",
    segAiTextId: "71000000-0000-4000-8000-000000000102",
    segNativeTableId: "71000000-0000-4000-8000-000000000103",
    segAiEquationId: "71000000-0000-4000-8000-000000000104",
    assetRenderedPage2Id: "71000000-0000-4000-8000-000000000201",
    assetRenderedRegionEqId: "71000000-0000-4000-8000-000000000202",
    assetDerivedEqPngId: "71000000-0000-4000-8000-000000000203",
    auxHeaderId: "71000000-0000-4000-8000-000000000301",
    auxFooterId: "71000000-0000-4000-8000-000000000302",
  },
  enrichedPptx: {
    documentId: "72000000-0000-4000-9000-000000000002",
    segFigureId: "72000000-0000-4000-9000-000000000101",
    segChartId: "72000000-0000-4000-9000-000000000102",
    assetEmbeddedDiagramId: "72000000-0000-4000-9000-000000000201",
    assetDerivedDiagramPngId: "72000000-0000-4000-9000-000000000202",
    assetRenderedSlide2Id: "72000000-0000-4000-9000-000000000203",
    assetRenderedChartRegionId: "72000000-0000-4000-9000-000000000204",
    assetRotatedChartPngId: "72000000-0000-4000-9000-000000000205",
    auxSpeakerNotesId: "72000000-0000-4000-9000-000000000301",
  },
  partialDocx: {
    documentId: "73000000-0000-4000-a000-000000000003",
    segNativeBodyId: "73000000-0000-4000-a000-000000000101",
    segNativeMathId: "73000000-0000-4000-a000-000000000102",
    assetEmbeddedEmfId: "73000000-0000-4000-a000-000000000201",
    auxFootnoteId: "73000000-0000-4000-a000-000000000301",
    unresolvedDiagramId: "73000000-0000-4000-a000-000000000401",
  },
  unusableAssetOnlyPdf: {
    documentId: "74000000-0000-4000-b000-000000000004",
    assetRenderedPage1Id: "74000000-0000-4000-b000-000000000201",
    unresolvedScanId: "74000000-0000-4000-b000-000000000401",
  },
} as const;

export const SYNTHETIC_SHA256 = {
  a: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  b: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  c: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  d: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  e: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  f: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  g: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  h: "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
} as const;

const pdfNativeTextEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.enrichedPdf.segNativeTextId,
  kind: "text",
  origin: "native",
  provenance: {
    kind: "pdf",
    pageNumber: 1,
    granularity: "page",
  },
};

const pdfAiTextEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.enrichedPdf.segAiTextId,
  kind: "text",
  origin: "ai",
  aiProvenance: {
    provider: "gemini",
    model: "gemini-2.5-flash",
    promptVersion: "v2",
    responseSchemaVersion: "v1",
  },
  provenance: {
    kind: "pdf",
    pageNumber: 2,
    granularity: "page",
  },
  visualAssetIds: [INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id],
  recoveredText: "Scanned Handout Note: Sample mean X̄ approximates population mean μ.",
  uncertainty: {
    level: "low",
    notes: ["Overbar accent verified at 300 DPI."],
  },
  interpretation: {
    summary: "Likely an introductory statistics reminder before hypothesis testing.",
  },
};

const pdfNativeTableEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.enrichedPdf.segNativeTableId,
  kind: "table",
  origin: "native",
  provenance: {
    kind: "pdf",
    pageNumber: 1,
    granularity: "region",
    regionId: "tbl-1",
    bounds: { x0: 0.1, y0: 0.35, x1: 0.9, y1: 0.65 },
  },
  table: {
    rowCount: 3,
    columnCount: 3,
    caption: "Synthetic Benchmark Measurements",
    cells: [
      {
        row: 1,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "header",
        content: { state: "text", text: "Trial" },
      },
      {
        row: 1,
        column: 2,
        rowSpan: 1,
        columnSpan: 2,
        role: "header",
        content: { state: "text", text: "Observed Values" },
      },
      {
        row: 2,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Run A" },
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
        content: { state: "text", text: "-0.50" },
      },
      {
        row: 3,
        column: 1,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "Run B" },
      },
      {
        row: 3,
        column: 2,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "empty" },
      },
      {
        row: 3,
        column: 3,
        rowSpan: 1,
        columnSpan: 1,
        role: "data",
        content: { state: "text", text: "NA" },
      },
    ],
  },
};

const pdfAiEquationEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.enrichedPdf.segAiEquationId,
  kind: "equation",
  origin: "ai",
  aiProvenance: {
    provider: "gemini",
    model: "gemini-2.5-flash",
    promptVersion: "v2",
    responseSchemaVersion: "v1",
  },
  provenance: {
    kind: "pdf",
    pageNumber: 2,
    granularity: "region",
    regionId: "eq-2-1",
    bounds: { x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.6 },
  },
  visualAssetIds: [INGESTION_FIXTURE_IDS.enrichedPdf.assetDerivedEqPngId],
  equation: {
    displayText: "X̄ <= -0.50 +/- 0.05",
    latex: {
      source: "\\bar{X} \\le -0.50 \\pm 0.05",
      derivation: "inferred",
    },
    isApproximate: false,
  },
};

/**
 * Ready enriched PDF combining native text, AI-recovered text, native merged-header table,
 * AI-recovered equation, multi-step visual asset derivation, and auxiliary header/footer.
 */
export const enrichedReadyPdfFixture: SourceDocument = {
  id: INGESTION_FIXTURE_IDS.enrichedPdf.documentId,
  fileName: "Synthetic-HybridIngestion-Statistics.pdf",
  format: "pdf",
  status: "ready",
  segments: [
    {
      id: INGESTION_FIXTURE_IDS.enrichedPdf.segNativeTextId,
      text: "  Section 1: Descriptive Statistics\n  Preserve exact whitespace and symbols: X̄, <=, +/-.  ",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
    {
      id: INGESTION_FIXTURE_IDS.enrichedPdf.segAiTextId,
      text: projectSourceSegmentText(pdfAiTextEvidence),
      locator: { kind: "pdf-page", pageNumber: 2 },
    },
    {
      id: INGESTION_FIXTURE_IDS.enrichedPdf.segNativeTableId,
      text: projectSourceSegmentText(pdfNativeTableEvidence),
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
    {
      id: INGESTION_FIXTURE_IDS.enrichedPdf.segAiEquationId,
      text: projectSourceSegmentText(pdfAiEquationEvidence),
      locator: { kind: "pdf-page", pageNumber: 2 },
    },
  ],
  warnings: [],
  ingestion: {
    version: 1,
    segmentEvidence: [
      pdfNativeTextEvidence,
      pdfAiTextEvidence,
      pdfNativeTableEvidence,
      pdfAiEquationEvidence,
    ],
    visualAssets: [
      {
        id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
        kind: "rendered-page",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.a,
        byteLength: 120_400,
        widthPx: 1654,
        heightPx: 2339,
        provenance: {
          kind: "pdf",
          pageNumber: 2,
          granularity: "page",
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedRegionEqId,
        kind: "rendered-region",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.b,
        byteLength: 24_800,
        widthPx: 920,
        heightPx: 240,
        provenance: {
          kind: "pdf",
          pageNumber: 2,
          granularity: "region",
          regionId: "eq-2-1",
          bounds: { x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.6 },
        },
        derivedFrom: {
          assetId: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedPage2Id,
          transformation: "crop-normalized-region",
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPdf.assetDerivedEqPngId,
        kind: "derived-image",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.c,
        byteLength: 26_100,
        widthPx: 1840,
        heightPx: 480,
        provenance: {
          kind: "pdf",
          pageNumber: 2,
          granularity: "region",
          regionId: "eq-2-1",
          bounds: { x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.6 },
        },
        derivedFrom: {
          assetId: INGESTION_FIXTURE_IDS.enrichedPdf.assetRenderedRegionEqId,
          transformation: "upscale-2x-contrast",
        },
      },
    ],
    auxiliaryContent: [
      {
        id: INGESTION_FIXTURE_IDS.enrichedPdf.auxHeaderId,
        kind: "header",
        text: "CAT304 Synthetic Course Pack — Page Header",
        origin: "native",
        provenance: {
          kind: "pdf",
          pageNumber: 1,
          granularity: "region",
          regionId: "hdr-1",
          bounds: { x0: 0.05, y0: 0.01, x1: 0.95, y1: 0.06 },
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPdf.auxFooterId,
        kind: "footer",
        text: "Page 2 of 2 — Confidential Synthetic Demo Footer",
        origin: "native",
        provenance: {
          kind: "pdf",
          pageNumber: 2,
          granularity: "region",
          regionId: "ftr-2",
          bounds: { x0: 0.05, y0: 0.94, x1: 0.95, y1: 0.99 },
        },
      },
    ],
    unresolvedVisuals: [],
  },
};

const pptxFigureEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.enrichedPptx.segFigureId,
  kind: "figure",
  origin: "ai",
  aiProvenance: {
    provider: "gemini",
    model: "gemini-2.5-flash",
    promptVersion: "v2",
    responseSchemaVersion: "v1",
  },
  provenance: {
    kind: "pptx",
    slideNumber: 1,
    section: "slide",
    granularity: "region",
    shapeId: "sp-14",
    shapeName: "ForceLabelsGroup",
    sourcePart: "ppt/slides/slide5.xml",
    relationshipId: "rId3",
    bounds: { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.8 },
  },
  visualAssetIds: [INGESTION_FIXTURE_IDS.enrichedPptx.assetDerivedDiagramPngId],
  figure: {
    caption: "Force Labels Diagram",
    visibleLabels: ["Block", "F_gravity", "F_normal", "F_friction"],
    components: [
      { id: "block", label: "Block", kind: "body" },
      { id: "f_gravity", label: "F_gravity", kind: "label" },
      { id: "f_normal", label: "F_normal", kind: "label" },
      { id: "f_friction", label: "F_friction", kind: "label" },
    ],
    relationships: [],
  },
  uncertainty: {
    level: "high",
    notes: ["Force directions cannot be determined visually because arrow lines are absent."],
  },
  limitations: ["No connecting arrows or arrowheads were observed between labels and the block."],
  interpretation: {
    summary: "Likely intended as a standard free-body diagram on a flat surface.",
    notes: ["Textbook convention places F_gravity downward and F_normal upward."],
  },
};

const pptxChartEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.enrichedPptx.segChartId,
  kind: "chart",
  origin: "ai",
  aiProvenance: {
    provider: "gemini",
    model: "gemini-2.5-flash",
    promptVersion: "v2",
    responseSchemaVersion: "v1",
  },
  provenance: {
    kind: "pptx",
    slideNumber: 2,
    section: "slide",
    granularity: "region",
    shapeId: "sp-22",
    shapeName: "RotatedQuarterlyChart",
    sourcePart: "ppt/slides/slide9.xml",
    bounds: { x0: 0.15, y0: 0.18, x1: 0.88, y1: 0.82 },
  },
  visualAssetIds: [INGESTION_FIXTURE_IDS.enrichedPptx.assetRotatedChartPngId],
  chart: {
    chartType: "bar",
    title: "Quarterly Comparison",
    xAxis: {
      label: "Quarter",
      ticks: ["Q1", "Q2", "Q3", "Q4"],
      scaleAvailable: true,
    },
    yAxis: {
      scaleAvailable: false,
    },
    categories: ["Q1", "Q2", "Q3", "Q4"],
    observedValues: [
      {
        precision: "approximate",
        category: "Q2",
        estimate: "tallest bar (~1.0 relative height)",
        basis: "visual relative bar height without numerical y-axis scale",
      },
      {
        precision: "approximate",
        category: "Q4",
        estimate: "second tallest (~0.75 relative to Q2)",
        basis: "visual relative bar height without numerical y-axis scale",
      },
      {
        precision: "approximate",
        category: "Q1",
        estimate: "third tallest (~0.50 relative to Q2)",
        basis: "visual relative bar height without numerical y-axis scale",
      },
      {
        precision: "approximate",
        category: "Q3",
        estimate: "shortest bar (~0.25 relative to Q2)",
        basis: "visual relative bar height without numerical y-axis scale",
      },
    ],
    trends: ["Observed relative ordering: Q2 > Q4 > Q1 > Q3"],
  },
  limitations: ["Original chart has no numerical y-axis scale; exact scores are unavailable."],
};

/**
 * Ready enriched PPTX modeling EXP-09 visual scenarios:
 * - Slide 1: Force labels without arrows (figure observation, no fabricated links).
 * - Slide 2: Rotated bar chart without y-axis scale (approximate relative heights, no fabricated warning).
 * - Speaker notes isolated in auxiliaryContent.
 */
export const enrichedReadyPptxFixture: SourceDocument = {
  id: INGESTION_FIXTURE_IDS.enrichedPptx.documentId,
  fileName: "Synthetic-EXP09-VisualObservations.pptx",
  format: "pptx",
  status: "ready",
  segments: [
    {
      id: INGESTION_FIXTURE_IDS.enrichedPptx.segFigureId,
      text: projectSourceSegmentText(pptxFigureEvidence),
      locator: { kind: "pptx-slide", slideNumber: 1 },
    },
    {
      id: INGESTION_FIXTURE_IDS.enrichedPptx.segChartId,
      text: projectSourceSegmentText(pptxChartEvidence),
      locator: { kind: "pptx-slide", slideNumber: 2 },
    },
  ],
  warnings: [],
  ingestion: {
    version: 1,
    segmentEvidence: [pptxFigureEvidence, pptxChartEvidence],
    visualAssets: [
      {
        id: INGESTION_FIXTURE_IDS.enrichedPptx.assetEmbeddedDiagramId,
        kind: "embedded-original",
        mimeType: "image/x-emf",
        sha256: SYNTHETIC_SHA256.d,
        byteLength: 18_400,
        provenance: {
          kind: "pptx",
          slideNumber: 1,
          section: "slide",
          granularity: "structural-element",
          shapeId: "sp-14",
          shapeName: "ForceLabelsGroup",
          sourcePart: "ppt/media/image1.emf",
          relationshipId: "rId3",
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPptx.assetDerivedDiagramPngId,
        kind: "derived-image",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.e,
        byteLength: 42_000,
        widthPx: 1200,
        heightPx: 800,
        provenance: {
          kind: "pptx",
          slideNumber: 1,
          section: "slide",
          granularity: "region",
          shapeId: "sp-14",
          shapeName: "ForceLabelsGroup",
          bounds: { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.8 },
        },
        derivedFrom: {
          assetId: INGESTION_FIXTURE_IDS.enrichedPptx.assetEmbeddedDiagramId,
          transformation: "convert-emf-to-png",
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPptx.assetRenderedSlide2Id,
        kind: "rendered-page",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.f,
        byteLength: 210_000,
        widthPx: 1920,
        heightPx: 1080,
        provenance: {
          kind: "pptx",
          slideNumber: 2,
          section: "slide",
          granularity: "slide",
          sourcePart: "ppt/slides/slide9.xml",
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPptx.assetRenderedChartRegionId,
        kind: "rendered-region",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.g,
        byteLength: 64_000,
        widthPx: 1400,
        heightPx: 690,
        provenance: {
          kind: "pptx",
          slideNumber: 2,
          section: "slide",
          granularity: "region",
          shapeId: "sp-22",
          shapeName: "RotatedQuarterlyChart",
          bounds: { x0: 0.15, y0: 0.18, x1: 0.88, y1: 0.82 },
        },
        derivedFrom: {
          assetId: INGESTION_FIXTURE_IDS.enrichedPptx.assetRenderedSlide2Id,
          transformation: "crop-slide-region",
        },
      },
      {
        id: INGESTION_FIXTURE_IDS.enrichedPptx.assetRotatedChartPngId,
        kind: "derived-image",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.h,
        byteLength: 65_200,
        widthPx: 690,
        heightPx: 1400,
        provenance: {
          kind: "pptx",
          slideNumber: 2,
          section: "slide",
          granularity: "region",
          shapeId: "sp-22",
          shapeName: "RotatedQuarterlyChart",
          bounds: { x0: 0.15, y0: 0.18, x1: 0.88, y1: 0.82 },
        },
        derivedFrom: {
          assetId: INGESTION_FIXTURE_IDS.enrichedPptx.assetRenderedChartRegionId,
          transformation: "rotate-90-cw",
        },
      },
    ],
    auxiliaryContent: [
      {
        id: INGESTION_FIXTURE_IDS.enrichedPptx.auxSpeakerNotesId,
        kind: "speaker-notes",
        text: "Instructor Speaker Note: Remind students that the chart intentionally omits y-axis ticks.",
        origin: "native",
        provenance: {
          kind: "pptx",
          slideNumber: 2,
          section: "speaker-notes",
          granularity: "slide",
          sourcePart: "ppt/notesSlides/notesSlide2.xml",
          relationshipId: "rId5",
        },
      },
    ],
    unresolvedVisuals: [],
  },
};

const docxNativeBodyEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.partialDocx.segNativeBodyId,
  kind: "text",
  origin: "native",
  provenance: {
    kind: "docx",
    granularity: "structural-element",
    section: "body",
    elementId: "w:p[1]",
    paragraphNumber: 1,
    structuralOrder: 1,
    sourcePart: "word/document.xml",
  },
};

const docxNativeMathEvidence: SourceSegmentEvidence = {
  segmentId: INGESTION_FIXTURE_IDS.partialDocx.segNativeMathId,
  kind: "equation",
  origin: "native",
  provenance: {
    kind: "docx",
    granularity: "structural-element",
    section: "body",
    elementId: "w:p[2]/m:oMath[1]",
    structuralOrder: 2,
    sourcePart: "word/document.xml",
  },
  equation: {
    displayText: "P(A | B) = P(A ∩ B) / P(B)",
    nativeRepresentation: {
      format: "omml",
      source: "<m:oMath><m:r><m:t>P(A|B)=P(A∩B)/P(B)</m:t></m:r></m:oMath>",
    },
  },
};

/**
 * Partial enriched DOCX with structural provenance (no page numbers), native OMML equation
 * without fabricated LaTeX, footnote auxiliary content, and an unresolved EMF diagram linked
 * to its canonical warning.
 */
export const enrichedPartialDocxFixture: SourceDocument = {
  id: INGESTION_FIXTURE_IDS.partialDocx.documentId,
  fileName: "Synthetic-Probability-Handout.docx",
  format: "docx",
  status: "partial",
  segments: [
    {
      id: INGESTION_FIXTURE_IDS.partialDocx.segNativeBodyId,
      text: "Conditional probability quantifies the likelihood of event A given that event B occurred.",
      locator: { kind: "docx-paragraph", paragraphNumber: 1 },
    },
    {
      id: INGESTION_FIXTURE_IDS.partialDocx.segNativeMathId,
      text: projectSourceSegmentText(docxNativeMathEvidence),
    },
  ],
  warnings: [
    {
      code: "OMITTED_VISUAL_CONTENT",
      message: "Embedded EMF diagram in paragraph 3 could not be converted for visual extraction.",
      locator: { kind: "docx-paragraph", paragraphNumber: 3 },
    },
  ],
  ingestion: {
    version: 1,
    segmentEvidence: [docxNativeBodyEvidence, docxNativeMathEvidence],
    visualAssets: [
      {
        id: INGESTION_FIXTURE_IDS.partialDocx.assetEmbeddedEmfId,
        kind: "embedded-original",
        mimeType: "image/x-emf",
        sha256: SYNTHETIC_SHA256.a,
        byteLength: 14_336,
        provenance: {
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: "w:p[3]/w:drawing[1]",
          paragraphNumber: 3,
          structuralOrder: 3,
          sourcePart: "word/media/image1.emf",
          relationshipId: "rId8",
        },
      },
    ],
    auxiliaryContent: [
      {
        id: INGESTION_FIXTURE_IDS.partialDocx.auxFootnoteId,
        kind: "footnote",
        text: "Footnote 1: Assumes P(B) > 0 throughout this chapter.",
        origin: "native",
        provenance: {
          kind: "docx",
          granularity: "structural-element",
          section: "footnote",
          elementId: "w:footnote[@w:id='1']",
          structuralOrder: 1,
          sourcePart: "word/footnotes.xml",
          relationshipId: "rId2",
        },
      },
    ],
    unresolvedVisuals: [
      {
        id: INGESTION_FIXTURE_IDS.partialDocx.unresolvedDiagramId,
        reasonCode: "UNSUPPORTED_MEDIA_FORMAT",
        explanation:
          "Embedded EMF vector diagram could not be converted to a supported image format.",
        provenance: {
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: "w:p[3]/w:drawing[1]",
          paragraphNumber: 3,
          structuralOrder: 3,
          sourcePart: "word/document.xml",
          relationshipId: "rId8",
        },
        visualAssetIds: [INGESTION_FIXTURE_IDS.partialDocx.assetEmbeddedEmfId],
        limitations: ["Original EMF bytes are preserved as an asset descriptor for future review."],
        warningIndex: 0,
      },
    ],
  },
};

/**
 * Unusable asset-only enriched PDF: zero segments, zero segmentEvidence,
 * preserved rendered-page asset, unresolved visual linked to OMITTED_VISUAL_CONTENT warning,
 * and required NO_USABLE_TEXT warning.
 */
export const enrichedUnusableAssetOnlyPdfFixture: SourceDocument = {
  id: INGESTION_FIXTURE_IDS.unusableAssetOnlyPdf.documentId,
  fileName: "Synthetic-ScannedWorksheet-VisualDisabled.pdf",
  format: "pdf",
  status: "unusable",
  segments: [],
  warnings: [
    {
      code: "NO_USABLE_TEXT",
      message: "No usable educational text or structured evidence could be recovered.",
    },
    {
      code: "OMITTED_VISUAL_CONTENT",
      message:
        "Page 1 image content was not analyzed because external visual processing is disabled.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
  ],
  ingestion: {
    version: 1,
    segmentEvidence: [],
    visualAssets: [
      {
        id: INGESTION_FIXTURE_IDS.unusableAssetOnlyPdf.assetRenderedPage1Id,
        kind: "rendered-page",
        mimeType: "image/png",
        sha256: SYNTHETIC_SHA256.b,
        byteLength: 185_000,
        widthPx: 1654,
        heightPx: 2339,
        provenance: {
          kind: "pdf",
          pageNumber: 1,
          granularity: "page",
        },
      },
    ],
    auxiliaryContent: [],
    unresolvedVisuals: [
      {
        id: INGESTION_FIXTURE_IDS.unusableAssetOnlyPdf.unresolvedScanId,
        reasonCode: "VISUAL_PROCESSING_DISABLED",
        explanation: "Page 1 is an image-only scan and multimodal visual extraction is disabled.",
        provenance: {
          kind: "pdf",
          pageNumber: 1,
          granularity: "page",
        },
        visualAssetIds: [INGESTION_FIXTURE_IDS.unusableAssetOnlyPdf.assetRenderedPage1Id],
        warningIndex: 1,
      },
    ],
  },
};
