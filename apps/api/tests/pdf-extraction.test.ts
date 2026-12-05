import {
  SourceDocumentSchema,
  sourceReferenceResolves,
  type SourceDocument,
} from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import {
  DEC002_NATIVE_PDF_LIMITS,
  ServiceError,
  createNativePdfDocumentExtractor,
  resolveSourceContext,
} from "../src/services/index.js";
import {
  LiveSurfaceBudget,
  SurfaceBudgetExceededError,
  createBudgetedPdfJsCanvasFactory,
} from "../src/services/documents/pdf/canvas-budget.js";
import {
  extractNativePdfDocument,
  inspectPdfOperatorList,
  resolvePdfJsResourcePaths,
} from "../src/services/documents/pdf/extractor.js";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { assemblePageNativeText } from "../src/services/documents/pdf/text-assembly.js";
import { resolveNativePdfLimits } from "../src/services/documents/limits.js";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  makeSolidRgbImage,
  pdfImageOp,
  pdfLineOp,
  pdfRectOp,
  pdfRotated90ImageOp,
  pdfRotated90TextOp,
  pdfTextOp,
} from "./helpers/synthetic-pdf.js";

function assertCanonicalValid(doc: SourceDocument): void {
  const parsed = SourceDocumentSchema.safeParse(doc);
  expect(parsed.success).toBe(true);
  expect(doc.format).toBe("pdf");
  expect(doc.ingestion?.version).toBe(1);
  expect(doc.ingestion?.visualAssets).toStrictEqual([]);
  expect(doc.ingestion?.segmentEvidence).toHaveLength(doc.segments.length);
  for (let i = 0; i < doc.segments.length; i += 1) {
    const seg = doc.segments[i]!;
    const ev = doc.ingestion!.segmentEvidence[i]!;
    expect(ev.segmentId).toBe(seg.id);
    expect(ev.origin).toBe("native");
    expect(ev.kind).toBe("text");
    expect(ev.provenance.kind).toBe("pdf");
  }
}

describe("Native PDF extraction engine (PF-04.3-B1)", () => {
  it("resolves pdfjs-dist native absolute resource directories with trailing path separators", () => {
    const resources = resolvePdfJsResourcePaths();
    expect(resources.cMapUrl.startsWith("file://")).toBe(false);
    expect(resources.standardFontDataUrl.startsWith("file://")).toBe(false);
    expect(resources.iccUrl.startsWith("file://")).toBe(false);
    expect(resources.wasmUrl.startsWith("file://")).toBe(false);
    expect(resources.cMapUrl.endsWith("/") || resources.cMapUrl.endsWith("\\")).toBe(true);
    expect(
      resources.standardFontDataUrl.endsWith("/") || resources.standardFontDataUrl.endsWith("\\"),
    ).toBe(true);
    expect(resources.iccUrl.endsWith("/") || resources.iccUrl.endsWith("\\")).toBe(true);
    expect(resources.wasmUrl.endsWith("/") || resources.wasmUrl.endsWith("\\")).toBe(true);
  });

  it("extracts a native-only text PDF cleanly with ready status, zero missing-font warnings, intact caller bytes, and resolveSourceContext compatibility", async () => {
    const pdfBytes = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Lecture 1: Operating Systems Scheduling", 72, 720, 18, "F2"),
          pdfTextOp("Round-robin scheduling allocates a fixed time quantum q.", 72, 680, 12, "F1"),
          pdfTextOp("Average waiting time depends on arrival and burst times.", 72, 656, 12, "F1"),
        ],
      },
    ]);
    const originalCopy = new Uint8Array(pdfBytes);

    const { document, diagnostics } = await extractNativePdfDocument({
      fileName: "os-scheduling.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("ready");
    expect(document.warnings).toStrictEqual([]);
    expect(document.ingestion?.unresolvedVisuals).toStrictEqual([]);
    expect(document.segments.map((s) => s.text)).toStrictEqual([
      "Lecture 1: Operating Systems Scheduling",
      "Round-robin scheduling allocates a fixed time quantum q.",
      "Average waiting time depends on arrival and burst times.",
    ]);
    expect(
      document.segments.every((s) => s.locator?.kind === "pdf-page" && s.locator.pageNumber === 1),
    ).toBe(true);
    expect(
      document.ingestion!.segmentEvidence.every(
        (ev) =>
          ev.provenance.kind === "pdf" &&
          ev.provenance.granularity === "region" &&
          ev.provenance.bounds !== undefined,
      ),
    ).toBe(true);

    // Verify caller-owned Uint8Array bytes were neither detached nor mutated
    expect(pdfBytes.byteLength).toBe(originalCopy.byteLength);
    expect(Buffer.compare(Buffer.from(pdfBytes), Buffer.from(originalCopy))).toBe(0);

    // Verify single-page canvas cleanup returned live surfaces to zero and no missing-font warnings occurred
    expect(diagnostics.finalLiveSurfaces).toBe(0);
    expect(diagnostics.finalLiveSurfacePixels).toBe(0);
    expect(diagnostics.peakLiveSurfacePixels).toBeLessThanOrEqual(
      DEC002_NATIVE_PDF_LIMITS.maxAggregateLiveSurfacePixels,
    );
    expect(
      diagnostics.pdfjsWarnings.some((w) => /standardFontDataUrl|fetch standard font/i.test(w)),
    ).toBe(false);

    // Verify resolveSourceContext compatibility
    const resolved = resolveSourceContext([{ documentId: document.id }], [document]);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.context.hasPartialSources).toBe(false);
      expect(resolved.context.sources[0]?.selectedSegments).toHaveLength(3);
      expect(resolved.context.sources[0]?.structuredContext?.version).toBe(1);
      expect(resolved.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(3);
    }
  });

  it("extracts a multi-page text PDF in strict physical page order while keeping peak canvas memory bounded to one page", async () => {
    const pdfBytes = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Page 1: Foundations of Algorithms", 72, 720, 16, "F2"),
          pdfTextOp("Shared course note preserved on every page.", 72, 680, 12, "F1"),
        ],
      },
      {
        operations: [
          pdfTextOp("Page 2: Asymptotic Complexity", 72, 720, 16, "F2"),
          pdfTextOp("Shared course note preserved on every page.", 72, 680, 12, "F1"),
        ],
      },
      {
        operations: [
          pdfTextOp("Page 3: Recurrence Relations", 72, 720, 16, "F2"),
          pdfTextOp("Master theorem solves divide-and-conquer recurrences.", 72, 680, 12, "F1"),
        ],
      },
    ]);

    const { document, diagnostics } = await extractNativePdfDocument({
      fileName: "algorithms-3pages.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("ready");
    expect(diagnostics.physicalPageCount).toBe(3);
    expect(
      document.segments.map((s) => (s.locator?.kind === "pdf-page" ? s.locator.pageNumber : -1)),
    ).toStrictEqual([1, 1, 2, 2, 3, 3]);
    // Identical prose across pages 1 and 2 must NOT be deduplicated
    expect(
      document.segments.filter((s) => s.text === "Shared course note preserved on every page."),
    ).toHaveLength(2);
    // Peak pixels across 3 letter pages at 150 DPI stays at single-page size (~2.1 MP), not 3x (~6.3 MP)
    expect(diagnostics.peakLiveSurfacePixels).toBeLessThan(3_000_000);
    expect(diagnostics.finalLiveSurfacePixels).toBe(0);
    expect(diagnostics.finalLiveSurfaces).toBe(0);
  });

  it("handles rotated (/Rotate 90) and cropped (/CropBox inset) pages using displayed viewport geometry and excludes out-of-crop decoys", async () => {
    const chartImg = makePatternedRgbImage("ImChart", 120, 80, "diagram-mixed");

    const pdfBytes = buildSyntheticPdf([
      // Page 1: /Rotate 90 (MediaBox 612x792 -> displayed 792x612 landscape)
      {
        width: 612,
        height: 792,
        rotate: 90,
        images: [chartImg],
        operations: [
          pdfRotated90TextOp("Rotated Landscape Heading", 90, 64, 16, "F2"),
          pdfRotated90TextOp("Displayed landscape coordinates verified.", 122, 64, 12, "F1"),
          pdfRotated90ImageOp("ImChart", 490, 420, 260, 180),
        ],
      },
      // Page 2: /CropBox [72, 100, 540, 692] (displayed 468x592) with out-of-crop text/rect
      {
        width: 612,
        height: 792,
        cropBox: [72, 100, 540, 692],
        operations: [
          // Outside CropBox (y=740 > 692 and rect at 10..55 < 72): must NOT be extracted
          pdfTextOp("OUTSIDE CROPBOX PRINTER MARK", 80, 740, 12, "F2"),
          pdfRectOp({ x: 10, y: 10, width: 45, height: 45, fillRgb: [0.9, 0.2, 0.2] }),
          // Inside CropBox
          pdfTextOp("Visible Cropped Section Title", 100, 642, 15, "F2"),
          pdfTextOp("Normalized bounds use CropBox origin.", 100, 610, 11, "F1"),
        ],
      },
    ]);

    const { document } = await extractNativePdfDocument({
      fileName: "rotated-and-cropped.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("partial"); // Page 1 has raster chart unresolved visual

    const allText = document.segments.map((s) => s.text).join("\n");
    expect(allText).toContain("Rotated Landscape Heading");
    expect(allText).toContain("Visible Cropped Section Title");
    expect(allText).not.toContain("OUTSIDE CROPBOX PRINTER MARK");

    // Page 1 rotated chart should map into right half of displayed 792x612 landscape page (x0 > 0.45)
    const p1Unresolved = document.ingestion!.unresolvedVisuals.filter(
      (uv) => uv.provenance.kind === "pdf" && uv.provenance.pageNumber === 1,
    );
    expect(p1Unresolved.length).toBeGreaterThanOrEqual(1);
    const chartRegion = p1Unresolved[0]!;
    expect(chartRegion.provenance.kind).toBe("pdf");
    if (chartRegion.provenance.kind === "pdf" && chartRegion.provenance.granularity === "region") {
      expect(chartRegion.provenance.bounds!.x0).toBeGreaterThan(0.45);
      expect(chartRegion.provenance.bounds!.x1).toBeGreaterThan(0.8);
    }

    // Page 2 out-of-crop red rectangle was excluded, so page 2 has zero unresolved visuals
    const p2Unresolved = document.ingestion!.unresolvedVisuals.filter(
      (uv) => uv.provenance.kind === "pdf" && uv.provenance.pageNumber === 2,
    );
    expect(p2Unresolved).toStrictEqual([]);

    // Page 2 visible heading at PDF (100, 642) inside CropBox [72..540, 100..692] -> near top-left (x0 < 0.1, y0 < 0.15)
    const p2HeadingIdx = document.segments.findIndex((s) =>
      s.text.includes("Visible Cropped Section Title"),
    );
    const p2HeadingEv = document.ingestion!.segmentEvidence[p2HeadingIdx]!;
    expect(p2HeadingEv.provenance.kind).toBe("pdf");
    if (p2HeadingEv.provenance.kind === "pdf" && p2HeadingEv.provenance.granularity === "region") {
      expect(p2HeadingEv.provenance.bounds!.x0).toBeLessThan(0.1);
      expect(p2HeadingEv.provenance.bounds!.y0).toBeLessThan(0.15);
    }
  });

  it("detects meaningful embedded raster and vector diagrams alongside native text as unresolved visuals with partial status", async () => {
    const diagramImg = makePatternedRgbImage("ImDiag", 160, 100, "diagram-mixed");

    const pdfBytes = buildSyntheticPdf([
      // Page 1: Native text + embedded raster diagram + Figure caption
      {
        images: [diagramImg],
        operations: [
          pdfTextOp("Section 1: Embedded Raster Diagram", 64, 720, 16, "F2"),
          pdfTextOp("Examine the force diagram shown below.", 64, 688, 12, "F1"),
          pdfImageOp("ImDiag", 64, 440, 260, 170),
          pdfTextOp("Figure 1: Free-body diagram on an incline.", 64, 418, 11, "F2"),
        ],
      },
      // Page 2: Native text + vector flowchart (boxes + arrows)
      {
        operations: [
          pdfTextOp("Section 2: Vector Flowchart", 64, 720, 16, "F2"),
          pdfRectOp({
            x: 180,
            y: 560,
            width: 220,
            height: 48,
            fillRgb: [0.9, 0.95, 1],
            strokeRgb: [0.15, 0.25, 0.4],
            lineWidth: 1.6,
          }),
          pdfTextOp("1. Parse Input PDF", 215, 578, 12, "F2"),
          pdfLineOp(290, 560, 290, 508, 1.8),
          pdfRectOp({
            x: 180,
            y: 460,
            width: 220,
            height: 48,
            fillRgb: [0.9, 0.98, 0.92],
            strokeRgb: [0.15, 0.25, 0.4],
            lineWidth: 1.6,
          }),
          pdfTextOp("2. Build Snapshot", 215, 478, 12, "F2"),
          pdfTextOp("Figure 2: Processing pipeline flowchart.", 180, 434, 11, "F2"),
        ],
      },
    ]);

    const { document } = await extractNativePdfDocument({
      fileName: "diagrams-mixed.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("partial");
    expect(
      document.segments.some((s) => s.text.includes("Section 1: Embedded Raster Diagram")),
    ).toBe(true);
    expect(document.segments.some((s) => s.text.includes("Section 2: Vector Flowchart"))).toBe(
      true,
    );

    const p1Visuals = document.ingestion!.unresolvedVisuals.filter(
      (uv) => uv.provenance.kind === "pdf" && uv.provenance.pageNumber === 1,
    );
    const p2Visuals = document.ingestion!.unresolvedVisuals.filter(
      (uv) => uv.provenance.kind === "pdf" && uv.provenance.pageNumber === 2,
    );
    expect(p1Visuals.length).toBeGreaterThanOrEqual(1);
    expect(p2Visuals.length).toBeGreaterThanOrEqual(1);
    expect(p1Visuals[0]!.reasonCode).toBe("VISUAL_PROCESSING_DISABLED");
    expect(p2Visuals[0]!.reasonCode).toBe("VISUAL_PROCESSING_DISABLED");
    expect(document.warnings[p1Visuals[0]!.warningIndex]?.code).toBe("OMITTED_VISUAL_CONTENT");
    expect(document.warnings[p2Visuals[0]!.warningIndex]?.code).toBe("OMITTED_VISUAL_CONTENT");
  });

  it("detects grid-like table regions as candidate unresolved visuals without inventing structured table cells", async () => {
    const tx = 72;
    const ty = 460;
    const colWidths = [115, 115, 115, 115];
    const rowH = 34;
    const rows = [
      ["Trial", "Temp", "Press", "Yield"],
      ["Run A", "20.0", "101.3", "84.2"],
      ["Run B", "45.5", "118.6", "91.7"],
      ["Run C", "60.0", "125.0", "96.4"],
    ];
    const totalW = colWidths.reduce((a, b) => a + b, 0);
    const totalH = rows.length * rowH;

    const ops: string[] = [
      pdfTextOp("Experimental Results Summary", 72, 720, 16, "F2"),
      pdfRectOp({
        x: tx,
        y: ty + totalH - rowH,
        width: totalW,
        height: rowH,
        fillRgb: [0.88, 0.92, 0.97],
      }),
    ];
    for (let r = 0; r <= rows.length; r += 1) {
      ops.push(pdfLineOp(tx, ty + r * rowH, tx + totalW, ty + r * rowH, 1.2));
    }
    let cx = tx;
    for (let c = 0; c <= colWidths.length; c += 1) {
      ops.push(pdfLineOp(cx, ty, cx, ty + totalH, 1.2));
      if (c < colWidths.length) cx += colWidths[c]!;
    }
    rows.forEach((row, rIdx) => {
      let cellX = tx;
      const cellY = ty + totalH - (rIdx + 1) * rowH + 12;
      row.forEach((cell, cIdx) => {
        ops.push(pdfTextOp(cell, cellX + 8, cellY, 11, rIdx === 0 ? "F2" : "F1"));
        cellX += colWidths[cIdx]!;
      });
    });
    ops.push(pdfTextOp("Table 1: Controlled trial measurements.", 72, ty - 24, 10.5, "F2"));

    const pdfBytes = buildSyntheticPdf([{ operations: ops }]);
    const { document } = await extractNativePdfDocument({
      fileName: "vector-table.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("partial");
    // Must NEVER fabricate structured table evidence in native-only PDF B1
    expect(document.ingestion!.segmentEvidence.every((ev) => ev.kind === "text")).toBe(true);
    const tableUnresolved = document.ingestion!.unresolvedVisuals.find((uv) =>
      /table/i.test(uv.explanation),
    );
    expect(tableUnresolved).toBeDefined();
    expect(tableUnresolved?.reasonCode).toBe("VISUAL_PROCESSING_DISABLED");
  });

  it("returns an ordinary unusable SourceDocument (not an error) for an image-only PDF", async () => {
    const scanImg = makePatternedRgbImage("ImScan", 300, 390, "diagram-mixed");
    const pdfBytes = buildSyntheticPdf([
      {
        images: [scanImg],
        operations: [pdfImageOp("ImScan", 0, 0, 612, 792)],
      },
    ]);

    const { document } = await extractNativePdfDocument({
      fileName: "scanned-exam.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("unusable");
    expect(document.segments).toStrictEqual([]);
    expect(document.ingestion?.segmentEvidence).toStrictEqual([]);
    expect(document.warnings.some((w) => w.code === "NO_USABLE_TEXT")).toBe(true);
    expect(document.ingestion!.unresolvedVisuals).toHaveLength(1);
    const uv = document.ingestion!.unresolvedVisuals[0]!;
    expect(uv.reasonCode).toBe("VISUAL_PROCESSING_DISABLED");
    expect(uv.provenance).toStrictEqual({ kind: "pdf", pageNumber: 1, granularity: "page" });
    // Unresolved visual warningIndex must point to OMITTED_VISUAL_CONTENT, never NO_USABLE_TEXT
    expect(document.warnings[uv.warningIndex]?.code).toBe("OMITTED_VISUAL_CONTENT");

    // Verify compatibility with sourceReferenceResolves & resolveSourceContext
    expect(sourceReferenceResolves({ documentId: document.id }, document)).toBe(true);
    const resolution = resolveSourceContext([{ documentId: document.id }], [document]);
    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.issues[0]?.code).toBe("UNUSABLE_SOURCE_DOCUMENT");
    }
  });

  it("handles mixed blank and nonblank pages without inventing segments or warnings, and marks completely blank PDFs unusable", async () => {
    const mixedBlankPdf = buildSyntheticPdf([
      { operations: [pdfTextOp("Page 1 content before blank page.", 72, 720, 12)] },
      { operations: [] }, // genuinely blank page 2
      { operations: [pdfTextOp("Page 3 content after blank page.", 72, 720, 12)] },
    ]);

    const { document: mixedDoc } = await extractNativePdfDocument({
      fileName: "mixed-blank.pdf",
      content: mixedBlankPdf,
    });

    assertCanonicalValid(mixedDoc);
    expect(mixedDoc.status).toBe("ready");
    expect(mixedDoc.warnings).toStrictEqual([]);
    expect(mixedDoc.segments).toHaveLength(2);
    expect(
      mixedDoc.segments.map((s) => (s.locator?.kind === "pdf-page" ? s.locator.pageNumber : -1)),
    ).toStrictEqual([1, 3]);

    const allBlankPdf = buildSyntheticPdf([{ operations: [] }, { operations: [] }]);
    const { document: blankDoc } = await extractNativePdfDocument({
      fileName: "all-blank.pdf",
      content: allBlankPdf,
    });

    assertCanonicalValid(blankDoc);
    expect(blankDoc.status).toBe("unusable");
    expect(blankDoc.segments).toStrictEqual([]);
    expect(blankDoc.ingestion?.unresolvedVisuals).toStrictEqual([]);
    expect(blankDoc.warnings).toHaveLength(1);
    expect(blankDoc.warnings[0]?.code).toBe("NO_USABLE_TEXT");
  });

  it("rejects malformed PDFs, encrypted PDFs, invalid file signatures, and unsupported formats with ServiceError", async () => {
    const malformedPdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 99 0 R >>\nendobj\n%%CORRUPT_TRUNCATED",
    );
    await expect(
      extractNativePdfDocument({ fileName: "corrupt.pdf", content: malformedPdf }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_INPUT",
    );

    const encryptedPdf = buildSyntheticPdf(
      [{ operations: [pdfTextOp("Secret text", 72, 720, 12)] }],
      { encrypted: true },
    );
    await expect(
      extractNativePdfDocument({ fileName: "encrypted.pdf", content: encryptedPdf }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /encrypted|password/i.test(err.message),
    );

    const zipSignatureBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    await expect(
      extractNativePdfDocument({ fileName: "actually-docx.pdf", content: zipSignatureBytes }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError && err.code === "INVALID_INPUT" && /%PDF-/i.test(err.message),
    );

    await expect(
      extractNativePdfDocument({ fileName: "empty.pdf", content: new Uint8Array(0) }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "INVALID_INPUT",
    );

    const supervised = createNativePdfDocumentExtractor();
    await expect(
      supervised.extract({
        fileName: "notes.docx",
        format: "docx",
        content: zipSignatureBytes,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServiceError && err.code === "UNSUPPORTED_FORMAT",
    );
  });

  it("enforces file size, physical page, extracted character, and extracted block limits without silent truncation", async () => {
    const fivePagePdf = buildSyntheticPdf(
      Array.from({ length: 5 }, (_, idx) => ({
        operations: [
          pdfTextOp(`Page ${idx + 1} Line A: Deterministic native content`, 72, 720, 12),
          pdfTextOp(`Page ${idx + 1} Line B: Additional verification text`, 72, 690, 12),
        ],
      })),
    );

    // Input file byte limit
    await expect(
      extractNativePdfDocument({
        fileName: "oversized-bytes.pdf",
        content: fivePagePdf,
        limits: { maxInputFileBytes: 128 },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /byte limit/i.test(err.message),
    );

    // Physical page limit
    await expect(
      extractNativePdfDocument({
        fileName: "too-many-pages.pdf",
        content: fivePagePdf,
        limits: { maxPhysicalPages: 3 },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /physical pages/i.test(err.message),
    );

    // Extracted character limit
    await expect(
      extractNativePdfDocument({
        fileName: "too-many-chars.pdf",
        content: fivePagePdf,
        limits: { maxExtractedCharacters: 60 },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /character limit/i.test(err.message),
    );

    // Extracted block limit
    await expect(
      extractNativePdfDocument({
        fileName: "too-many-blocks.pdf",
        content: fivePagePdf,
        limits: { maxExtractedBlocks: 3 },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /block limit/i.test(err.message),
    );
  });

  it("handles oversized page rendering dimensions and oversized embedded images safely while preserving native text", async () => {
    // 1. Oversized 14400 x 14400 pt page (900 MP at 150 DPI) clamped strictly within pixel budget
    const hugePagePdf = buildSyntheticPdf([
      {
        width: 14400,
        height: 14400,
        operations: [
          pdfTextOp("Huge page text remains readable after render clamping.", 200, 14000, 72),
        ],
      },
    ]);

    const capPixels = 1_500_000;
    const { document: hugeDoc, diagnostics: hugeDiag } = await extractNativePdfDocument({
      fileName: "huge-page.pdf",
      content: hugePagePdf,
      limits: {
        maxImageOrRenderPixels: capPixels,
        maxAggregateLiveSurfacePixels: capPixels * 2,
      },
    });

    assertCanonicalValid(hugeDoc);
    expect(hugeDoc.segments.some((s) => s.text.includes("Huge page text remains readable"))).toBe(
      true,
    );
    expect(hugeDiag.peakLiveSurfacePixels).toBeLessThanOrEqual(capPixels);
    expect(hugeDiag.finalLiveSurfacePixels).toBe(0);
    expect(
      hugeDoc.warnings.some((w) => w.code === "OTHER_LIMITATION" && /clamped/i.test(w.message)),
    ).toBe(true);

    // 2. Oversized embedded image (4100 x 4100 = 16.81 MP > DEC-002 16,000,000 px limit!)
    // Zlib-compressed solid RGB buffer is ~25 KB on disk/RAM yet exceeds 16 MP decoded pixel cap.
    const oversizedImg = makeSolidRgbImage("ImHuge", 4100, 4100, [30, 90, 180]);
    const oversizedImagePdf = buildSyntheticPdf([
      {
        images: [oversizedImg],
        operations: [
          pdfTextOp("Native heading preserved beside oversized image.", 72, 720, 14, "F2"),
          pdfImageOp("ImHuge", 72, 260, 460, 420),
        ],
      },
    ]);

    const { document: imgCapDoc, diagnostics: imgCapDiag } = await extractNativePdfDocument({
      fileName: "oversized-embedded-image.pdf",
      content: oversizedImagePdf,
    });

    assertCanonicalValid(imgCapDoc);
    expect(imgCapDoc.status).toBe("partial");
    expect(
      imgCapDoc.segments.some((s) =>
        s.text.includes("Native heading preserved beside oversized image."),
      ),
    ).toBe(true);
    expect(
      imgCapDoc.ingestion!.unresolvedVisuals.some(
        (uv) => uv.reasonCode === "PROCESSING_LIMIT_EXCEEDED",
      ),
    ).toBe(true);
    expect(imgCapDiag.finalLiveSurfacePixels).toBe(0);
  });

  it("retains distinct images at repeated margin slots (Preflight Correction 1) while suppressing confirmed identical repeated decorative logos", async () => {
    const slot = { x: 520, y: 734, w: 54, h: 36 };

    // A. Distinct images at the exact same corner slot on 4 pages -> NONE suppressed!
    const distinctImgs = [
      makePatternedRgbImage("ImD1", 60, 40, "stripes-red"),
      makePatternedRgbImage("ImD2", 60, 40, "checker-green"),
      makePatternedRgbImage("ImD3", 60, 40, "diag-blue"),
      makePatternedRgbImage("ImD4", 60, 40, "border-gold"),
    ];
    const distinctPdf = buildSyntheticPdf(
      distinctImgs.map((img, idx) => ({
        images: [img],
        operations: [
          pdfTextOp(`Page ${idx + 1}: Distinct badge at repeated corner slot.`, 72, 700, 12),
          pdfImageOp(img.name, slot.x, slot.y, slot.w, slot.h),
        ],
      })),
    );

    const { document: distinctDoc } = await extractNativePdfDocument({
      fileName: "distinct-repeated-slot.pdf",
      content: distinctPdf,
    });

    assertCanonicalValid(distinctDoc);
    expect(distinctDoc.status).toBe("partial");
    expect(distinctDoc.ingestion!.unresolvedVisuals).toHaveLength(4);
    expect(
      distinctDoc.ingestion!.unresolvedVisuals.map((uv) =>
        uv.provenance.kind === "pdf" ? uv.provenance.pageNumber : -1,
      ),
    ).toStrictEqual([1, 2, 3, 4]);

    // B. Confirmed identical repeated decorative logo across 4 pages -> suppressed -> status: ready!
    const identicalLogo = makePatternedRgbImage("ImLogo", 60, 40, "border-gold");
    const decorativePdf = buildSyntheticPdf(
      Array.from({ length: 4 }, (_, idx) => ({
        images: [identicalLogo],
        operations: [
          pdfTextOp(`Page ${idx + 1}: Clean native text with identical corner logo.`, 72, 700, 12),
          pdfImageOp("ImLogo", slot.x, slot.y, slot.w, slot.h),
        ],
      })),
    );

    const { document: decorativeDoc } = await extractNativePdfDocument({
      fileName: "confirmed-decorative-logo.pdf",
      content: decorativePdf,
    });

    assertCanonicalValid(decorativeDoc);
    expect(decorativeDoc.status).toBe("ready");
    expect(decorativeDoc.warnings).toStrictEqual([]);
    expect(decorativeDoc.ingestion!.unresolvedVisuals).toStrictEqual([]);
    expect(decorativeDoc.segments).toHaveLength(4);
  });

  it("never classifies a page containing unsupported visual operators (shadingFill) as blank (Preflight Correction 2)", async () => {
    const shadingOnlyPdf = buildSyntheticPdf([
      {
        operations: [pdfTextOp("Page 1: Readable text page.", 72, 720, 12)],
      },
      {
        // Page 2 has ZERO native text, ZERO images, ZERO vector paths — ONLY an axial shading operator (`/Sh1 sh`).
        shadings: [{ name: "Sh1" }],
        operations: ["q /Sh1 sh Q"],
      },
    ]);

    const { document } = await extractNativePdfDocument({
      fileName: "unsupported-shading.pdf",
      content: shadingOnlyPdf,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("partial");
    const p2Unresolved = document.ingestion!.unresolvedVisuals.filter(
      (uv) => uv.provenance.kind === "pdf" && uv.provenance.pageNumber === 2,
    );
    expect(p2Unresolved).toHaveLength(1);
    expect(p2Unresolved[0]!.reasonCode).toBe("UNSUPPORTED_VISUAL_STRUCTURE");
    expect(document.warnings[p2Unresolved[0]!.warningIndex]?.code).toBe("OMITTED_VISUAL_CONTENT");
  });

  it("preserves kerning runs without inserting spaces, honors explicit EOL markers, retains unattributed text at page-level provenance, and reports reading-order uncertainty", () => {
    const limits = resolveNativePdfLimits();
    const budget = { totalCharacters: 0, totalBlocks: 0 };

    // Synthetic PDF.js TextContent exercising edge cases directly
    const textContent = {
      items: [
        // Tight kerning split ("Te" + "xt" with 0pt gap -> "Text", NOT "Te xt")
        {
          str: "Te",
          dir: "ltr",
          width: 14,
          height: 12,
          transform: [12, 0, 0, 12, 72, 700],
          fontName: "g_1",
          hasEOL: false,
        },
        {
          str: "xt",
          dir: "ltr",
          width: 12,
          height: 12,
          transform: [12, 0, 0, 12, 86, 700],
          fontName: "g_1",
          hasEOL: false,
        },
        // Visual word gap (+6pt gap -> inserts single space)
        {
          str: "preserved",
          dir: "ltr",
          width: 52,
          height: 12,
          transform: [12, 0, 0, 12, 104, 700],
          fontName: "g_1",
          hasEOL: false,
        },
        // Empty explicit EOL marker from PDF.js must break the line
        {
          str: "",
          dir: "ltr",
          width: 0,
          height: 0,
          transform: [12, 0, 0, 12, 156, 700],
          fontName: "g_1",
          hasEOL: true,
        },
        // Multi-space & tab inside a TextItem must be preserved verbatim (no indiscriminate whitespace collapse)
        {
          str: "Item  1:\tspaced",
          dir: "ltr",
          width: 90,
          height: 12,
          transform: [12, 0, 0, 12, 72, 680],
          fontName: "g_1",
          hasEOL: true,
        },
        // Degenerate/NaN geometry: MUST retain readable text at page-level provenance (never discard or fabricate bounds)
        {
          str: "Unattributed fallback text",
          dir: "ltr",
          width: 80,
          height: 12,
          transform: [Number.NaN, 0, 0, 12, 72, 660],
          fontName: "g_1",
          hasEOL: true,
        },
        // Backward vertical jump (y=740 above previous y=700 in PDF user space -> displayed y0 jumps up!)
        {
          str: "Column 2 top heading",
          dir: "ltr",
          width: 110,
          height: 12,
          transform: [12, 0, 0, 12, 340, 770],
          fontName: "g_1",
          hasEOL: true,
        },
      ],
      styles: {},
      lang: null,
    };

    // Standard unrotated 612x792 viewport transform: [1, 0, 0, -1, 0, 792]
    const assembled = assemblePageNativeText({
      textContent: textContent as never,
      viewportTransform: [1, 0, 0, -1, 0, 792],
      displayedWidthPt: 612,
      displayedHeightPt: 792,
      pageNumber: 1,
      limits,
      budget,
    });

    expect(assembled.blocks.map((b) => b.text)).toStrictEqual([
      "Text preserved",
      "Item  1:\tspaced",
      "Unattributed fallback text",
      "Column 2 top heading",
    ]);
    expect(assembled.blocks[0]!.bounds).toBeDefined();
    expect(assembled.blocks[0]!.hasProvenanceLoss).toBe(false);
    expect(assembled.blocks[1]!.bounds).toBeDefined();
    expect(assembled.blocks[2]!.bounds).toBeUndefined();
    expect(assembled.blocks[2]!.hasProvenanceLoss).toBe(true);
    expect(assembled.hasProvenanceLossBlocks).toBe(true);
    expect(assembled.readingOrderUncertain).toBe(true);
  });

  it("enforces shared live-surface canvas budget across application and PDF.js scratch canvases before allocation", () => {
    const budget = new LiveSurfaceBudget({
      maxSingleSurfacePixels: 10_000,
      maxAggregateLiveSurfacePixels: 15_000,
      maxLiveSurfaces: 3,
      maxSurfaceDimensionPx: 500,
    });
    const FactoryClass = createBudgetedPdfJsCanvasFactory(budget);
    const factory = new FactoryClass();

    const appSurface = budget.allocate(100, 80); // 8,000 px
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 1, livePixels: 8_000 });

    const scratch = factory.create(60.4, 100); // rounded to 61x100 = 6,100 px -> total 14,100 px <= 15,000
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 2, livePixels: 14_100 });

    // Exceeds aggregate budget (14,100 + 2,500 > 15,000) before allocation
    expect(() => factory.create(50, 50)).toThrow(SurfaceBudgetExceededError);
    // Exceeds single-surface pixel limit (120 * 100 = 12,000 > 10,000)
    expect(() => budget.allocate(120, 100)).toThrow(SurfaceBudgetExceededError);

    factory.destroy(scratch);
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 1, livePixels: 8_000 });

    budget.release(appSurface.canvas);
    expect(budget.snapshot()).toMatchObject({
      liveSurfaces: 0,
      livePixels: 0,
      peakLiveSurfaces: 2,
      peakLivePixels: 14_100,
    });
  });

  it("preserves non-ASCII characters and line boundaries, and reports LAYOUT_UNCERTAIN on multi-column PDFs end-to-end", async () => {
    // WinAnsi Latin-1 characters (degree ° = \xB0, plus-minus ± = \xB1, accented é = \xE9)
    const pdfBytes = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Thermodynamics: 25\xB0C \xB1 0.5\xB0C (Caf\xE9 model)", 72, 720, 12, "F1"),
          pdfTextOp("Left column line 1", 72, 660, 12, "F1"),
          pdfTextOp("Left column line 2", 72, 560, 12, "F1"),
          // Jumps back up to top of right column (non-monotonic PDF stream order)
          pdfTextOp("Right column top heading", 340, 700, 12, "F2"),
          pdfTextOp("Right column detail text", 340, 660, 12, "F1"),
        ],
      },
    ]);

    const { document } = await extractNativePdfDocument({
      fileName: "unicode-and-multicolumn.pdf",
      content: pdfBytes,
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("partial");
    expect(document.segments[0]?.text).toBe("Thermodynamics: 25°C ± 0.5°C (Café model)");
    expect(document.warnings.some((w) => w.code === "LAYOUT_UNCERTAIN")).toBe(true);
    expect(document.ingestion?.segmentEvidence[0]?.uncertainty?.level).toBe("medium");
  });

  it("falls back conservatively on malformed OPS.constructPath payloads and bounded vector primitive overflow while preserving native text", async () => {
    const limits = resolveNativePdfLimits();

    // Direct defensive validation of pdfjs-dist 6.5.438 OPS.constructPath malformed layouts
    const badOpList = {
      fnArray: [
        pdfjsLib.OPS.constructPath,
        pdfjsLib.OPS.constructPath,
        pdfjsLib.OPS.constructPath,
        pdfjsLib.OPS.constructPath,
      ],
      argsArray: [
        ["not-a-paint-op"], // unexpected-arg-shape
        [pdfjsLib.OPS.stroke, [new Float32Array([0, 10, 10])], [Number.NaN, 0, 10, 10]], // invalid-minMax
        [pdfjsLib.OPS.stroke, "not-an-array", [0, 0, 50, 50]], // unexpected-path-wrapper
        [pdfjsLib.OPS.stroke, [new Float32Array([99, 10, 10])], [0, 0, 50, 50]], // unknown-path-cmd
      ],
    };

    const inspection = inspectPdfOperatorList({
      opList: badOpList as never,
      viewportTransform: [1, 0, 0, -1, 0, 792],
      displayedWidthPt: 612,
      displayedHeightPt: 792,
      pageNumber: 1,
      limits,
    });

    expect(inspection.unsupportedVisualOperators.map((o) => o.opName).sort()).toStrictEqual([
      "constructPath(invalid-minMax)",
      "constructPath(unexpected-arg-shape)",
      "constructPath(unexpected-path-wrapper)",
      "constructPath(unknown-path-cmd)",
    ]);

    // End-to-end per-page vector primitive cap: native text preserved + page-level PROCESSING_LIMIT_EXCEEDED
    const denseVectorOps: string[] = [
      pdfTextOp("Readable text over dense vector hatch.", 72, 720, 12),
    ];
    for (let i = 0; i < 30; i += 1) {
      denseVectorOps.push(
        pdfRectOp({
          x: 72 + (i % 6) * 40,
          y: 300 + Math.floor(i / 6) * 40,
          width: 24,
          height: 24,
          strokeRgb: [0.1, 0.2, 0.3],
        }),
      );
    }
    const denseVectorPdf = buildSyntheticPdf([{ operations: denseVectorOps }]);
    const { document } = await extractNativePdfDocument({
      fileName: "dense-vectors.pdf",
      content: denseVectorPdf,
      limits: { maxVectorPrimitivesPerPage: 10 },
    });

    assertCanonicalValid(document);
    expect(document.status).toBe("partial");
    expect(document.segments[0]?.text).toBe("Readable text over dense vector hatch.");
    expect(
      document.ingestion!.unresolvedVisuals.some(
        (uv) => uv.reasonCode === "PROCESSING_LIMIT_EXCEEDED",
      ),
    ).toBe(true);

    // Single-page shading-only PDF (zero text) must NOT be classified as blank
    const shadingOnlySinglePage = buildSyntheticPdf([
      { shadings: [{ name: "Sh1" }], operations: ["q /Sh1 sh Q"] },
    ]);
    const { document: shadingDoc } = await extractNativePdfDocument({
      fileName: "shading-only.pdf",
      content: shadingOnlySinglePage,
    });
    assertCanonicalValid(shadingDoc);
    expect(shadingDoc.status).toBe("unusable");
    expect(shadingDoc.warnings.some((w) => w.code === "NO_USABLE_TEXT")).toBe(true);
    expect(shadingDoc.ingestion!.unresolvedVisuals).toHaveLength(1);
    expect(shadingDoc.ingestion!.unresolvedVisuals[0]?.reasonCode).toBe(
      "UNSUPPORTED_VISUAL_STRUCTURE",
    );
  });
});
