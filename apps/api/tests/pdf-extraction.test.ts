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
  buildAes256EncryptedPdf,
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

  it("OBS-P043-001: retains identical captioned interior diagrams, repeated meaningful vector diagrams, and uncertain repeated margin visuals", async () => {
    // 1. Identical small interior teaching diagram beside a Figure caption across 3 pages -> all 3 retained!
    const teachingImg = makePatternedRgbImage("ImTeach", 80, 60, "diagram-mixed");
    const identicalInteriorCaptionedPdf = buildSyntheticPdf(
      Array.from({ length: 3 }, (_, idx) => ({
        images: [teachingImg],
        operations: [
          pdfTextOp(`Lecture Page ${idx + 1}: Equilibrium State`, 72, 710, 14, "F2"),
          // Small interior diagram (~2.8% of page area) placed beside a Figure caption
          pdfImageOp("ImTeach", 80, 420, 110, 80),
          pdfTextOp(`Figure ${idx + 1}: Equilibrium feedback loop.`, 205, 455, 11, "F2"),
        ],
      })),
    );

    const { document: interiorDoc } = await extractNativePdfDocument({
      fileName: "repeated-interior-captioned.pdf",
      content: identicalInteriorCaptionedPdf,
    });

    assertCanonicalValid(interiorDoc);
    expect(interiorDoc.status).toBe("partial");
    expect(interiorDoc.ingestion!.unresolvedVisuals).toHaveLength(3);
    expect(
      interiorDoc.ingestion!.unresolvedVisuals.map((uv) =>
        uv.provenance.kind === "pdf" ? uv.provenance.pageNumber : -1,
      ),
    ).toStrictEqual([1, 2, 3]);

    // 2. Repeated meaningful interior vector diagrams across 3 pages -> all 3 retained!
    const repeatedVectorDiagramPdf = buildSyntheticPdf(
      Array.from({ length: 3 }, (_, idx) => ({
        operations: [
          pdfTextOp(`Problem Set Page ${idx + 1}: Circuit Topology`, 72, 710, 14, "F2"),
          pdfRectOp({
            x: 110,
            y: 460,
            width: 90,
            height: 44,
            fillRgb: [0.92, 0.96, 1],
            strokeRgb: [0.15, 0.25, 0.45],
            lineWidth: 1.5,
          }),
          pdfLineOp(200, 482, 240, 482, 1.5),
          pdfRectOp({
            x: 240,
            y: 460,
            width: 90,
            height: 44,
            fillRgb: [0.94, 0.98, 0.92],
            strokeRgb: [0.15, 0.35, 0.25],
            lineWidth: 1.5,
          }),
          pdfTextOp("R1", 145, 478, 10, "F2"),
          pdfTextOp("C1", 275, 478, 10, "F2"),
        ],
      })),
    );

    const { document: vectorDoc } = await extractNativePdfDocument({
      fileName: "repeated-vector-diagrams.pdf",
      content: repeatedVectorDiagramPdf,
    });

    assertCanonicalValid(vectorDoc);
    expect(vectorDoc.status).toBe("partial");
    expect(vectorDoc.ingestion!.unresolvedVisuals).toHaveLength(3);
    expect(
      vectorDoc.ingestion!.unresolvedVisuals.map((uv) =>
        uv.provenance.kind === "pdf" ? uv.provenance.pageNumber : -1,
      ),
    ).toStrictEqual([1, 2, 3]);

    // 3. Uncertain repeated side-margin visual across 4 pages (not in top/bottom header/footer band) -> retained!
    const marginIcon = makePatternedRgbImage("ImSide", 48, 48, "stripes-red");
    const sideMarginRepeatedPdf = buildSyntheticPdf(
      Array.from({ length: 4 }, (_, idx) => ({
        images: [marginIcon],
        operations: [
          pdfTextOp(`Page ${idx + 1}: Worked example alongside margin callout icon.`, 96, 500, 12),
          // Placed in left side margin (x = 18..58 -> x1 = 0.095 <= 0.12) at mid-page height (y = 480 -> y_norm ~ 0.34..0.39)
          pdfImageOp("ImSide", 18, 480, 40, 40),
        ],
      })),
    );

    const { document: sideMarginDoc } = await extractNativePdfDocument({
      fileName: "uncertain-side-margin-repeated.pdf",
      content: sideMarginRepeatedPdf,
    });

    assertCanonicalValid(sideMarginDoc);
    expect(sideMarginDoc.status).toBe("partial");
    expect(sideMarginDoc.ingestion!.unresolvedVisuals).toHaveLength(4);
    expect(
      sideMarginDoc.ingestion!.unresolvedVisuals.every((uv) => /uncertain/i.test(uv.explanation)),
    ).toBe(true);
  });

  it("OBS-P043-002: rejects genuine AES-256 encrypted PDFs with empty user passwords while preserving unencrypted PDFs and cleaning up", async () => {
    const emptyUserAesPdf = buildAes256EncryptedPdf({
      text: "Secret AES-256 text unlocked silently by empty user password",
      userPassword: "",
      ownerPassword: "owner-only-password",
    });

    // Control proof: raw PDF.js opens this exact fixture without a password and reports EncryptFilterName: "Standard".
    const resources = resolvePdfJsResourcePaths();
    const probeTask = pdfjsLib.getDocument({
      data: new Uint8Array(emptyUserAesPdf),
      verbosity: pdfjsLib.VerbosityLevel.ERRORS,
      cMapUrl: resources.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: resources.standardFontDataUrl,
      iccUrl: resources.iccUrl,
      wasmUrl: resources.wasmUrl,
      useWorkerFetch: false,
      useSystemFonts: false,
      enableXfa: false,
    });
    const probeDoc = await probeTask.promise;
    const probeMeta = await probeDoc.getMetadata();
    const probePerms = await probeDoc.getPermissions();
    expect((probeMeta.info as Record<string, unknown>).EncryptFilterName).toBe("Standard");
    expect(probePerms).not.toBeNull();
    await probeDoc.cleanup();
    await probeTask.destroy();

    // 1. Genuine AES-256 encrypted PDF with empty user password -> REJECTED both directly and via supervisor!
    await expect(
      extractNativePdfDocument({
        fileName: "aes256-empty-user-password.pdf",
        content: emptyUserAesPdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /encrypted|password/i.test(err.message),
    );

    const supervised = createNativePdfDocumentExtractor();
    await expect(
      supervised.extract({
        fileName: "aes256-empty-user-password.pdf",
        format: "pdf",
        content: emptyUserAesPdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /encrypted|password/i.test(err.message),
    );

    // 2. Password-required AES-256 encrypted PDF -> REJECTED!
    const passwordRequiredAesPdf = buildAes256EncryptedPdf({
      text: "Locked AES-256 text requiring user password",
      userPassword: "student-password-123",
      ownerPassword: "owner-only-password",
    });
    await expect(
      extractNativePdfDocument({
        fileName: "aes256-user-password.pdf",
        content: passwordRequiredAesPdf,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.code === "INVALID_INPUT" &&
        /encrypted|password/i.test(err.message),
    );

    // 3. Ordinary unencrypted PDF -> ACCEPTED cleanly afterward!
    const unencryptedPdf = buildSyntheticPdf([
      { operations: [pdfTextOp("Unencrypted lecture handout.", 72, 720, 12)] },
    ]);
    const cleanDoc = await supervised.extract({
      fileName: "unencrypted.pdf",
      format: "pdf",
      content: unencryptedPdf,
    });
    assertCanonicalValid(cleanDoc);
    expect(cleanDoc.status).toBe("ready");
    expect(cleanDoc.segments[0]?.text).toBe("Unencrypted lecture handout.");
  }, 20_000);

  it("OBS-P043-003: enforces single-surface and aggregate Canvas pixel budgets across all intermediate native setter steps and handles partial resize failures", () => {
    interface SetterStep {
      readonly prop: "width" | "height";
      readonly assignedValue: number;
      readonly actualWidth: number;
      readonly actualHeight: number;
      readonly actualPixels: number;
      readonly trackedLivePixelsAfterSetter?: number;
    }

    const instrumentNativeCanvasSetters = (
      canvas: ReturnType<LiveSurfaceBudget["allocate"]>["canvas"],
      options: {
        readonly steps: SetterStep[];
        readonly failOnWidth?: number;
        readonly failZeroCleanup?: boolean;
      },
    ): void => {
      const proto = Object.getPrototypeOf(canvas) as object;
      const widthDesc = Object.getOwnPropertyDescriptor(proto, "width");
      const heightDesc = Object.getOwnPropertyDescriptor(proto, "height");
      expect(widthDesc?.set).toBeTypeOf("function");
      expect(heightDesc?.set).toBeTypeOf("function");

      Object.defineProperty(canvas, "width", {
        configurable: true,
        get() {
          return widthDesc!.get!.call(this) as number;
        },
        set(v: number) {
          if (options.failOnWidth !== undefined && v === options.failOnWidth) {
            throw new Error(`Simulated native width setter failure (${v})`);
          }
          if (options.failZeroCleanup && v === 0) {
            throw new Error("Simulated native zero-width cleanup failure");
          }
          widthDesc!.set!.call(this, v);
          const w = widthDesc!.get!.call(this) as number;
          const h = heightDesc!.get!.call(this) as number;
          options.steps.push({
            prop: "width",
            assignedValue: v,
            actualWidth: w,
            actualHeight: h,
            actualPixels: w * h,
          });
        },
      });

      Object.defineProperty(canvas, "height", {
        configurable: true,
        get() {
          return heightDesc!.get!.call(this) as number;
        },
        set(v: number) {
          if (options.failZeroCleanup && v === 0) {
            throw new Error("Simulated native zero-height cleanup failure");
          }
          heightDesc!.set!.call(this, v);
          const w = widthDesc!.get!.call(this) as number;
          const h = heightDesc!.get!.call(this) as number;
          options.steps.push({
            prop: "height",
            assignedValue: v,
            actualWidth: w,
            actualHeight: h,
            actualPixels: w * h,
          });
        },
      });
    };

    const budget = new LiveSurfaceBudget({
      maxSingleSurfacePixels: 1_000,
      maxAggregateLiveSurfacePixels: 1_400,
      maxLiveSurfaces: 3,
      maxSurfaceDimensionPx: 500,
    });

    // 1. Opposite-aspect resize 10x100 -> 100x10 AND 100x10 -> 10x100 under a 1,000-pixel limit
    const { canvas } = budget.allocate(10, 100);
    const steps: SetterStep[] = [];
    instrumentNativeCanvasSetters(canvas, { steps });

    budget.resize(canvas, 100, 10);
    expect(
      steps.map((s) => `${s.prop}:${s.actualWidth}x${s.actualHeight}=${s.actualPixels}`),
    ).toStrictEqual(["height:10x10=100", "width:100x10=1000"]);
    expect(Math.max(...steps.map((s) => s.actualPixels))).toBeLessThanOrEqual(1_000);
    expect(budget.snapshot()).toMatchObject({
      liveSurfaces: 1,
      livePixels: 1_000,
      peakLivePixels: 1_000,
    });

    // Reverse direction: 100x10 -> 10x100
    steps.length = 0;
    budget.resize(canvas, 10, 100);
    expect(
      steps.map((s) => `${s.prop}:${s.actualWidth}x${s.actualHeight}=${s.actualPixels}`),
    ).toStrictEqual(["width:10x10=100", "height:10x100=1000"]);
    expect(Math.max(...steps.map((s) => s.actualPixels))).toBeLessThanOrEqual(1_000);

    // 2. Decreasing both dimensions (10x100 -> 8x20 = 160 px)
    steps.length = 0;
    budget.resize(canvas, 8, 20);
    expect(Math.max(...steps.map((s) => s.actualPixels))).toBeLessThanOrEqual(1_000);
    expect(budget.snapshot().livePixels).toBe(160);

    // 3. Increasing both dimensions (8x20 -> 25x30 = 750 px)
    steps.length = 0;
    budget.resize(canvas, 25, 30);
    expect(Math.max(...steps.map((s) => s.actualPixels))).toBeLessThanOrEqual(750);
    expect(budget.snapshot().livePixels).toBe(750);

    // 4. Aggregate budget enforcement alongside another live surface (other = 400 px, limit = 1,400 px)
    const { canvas: otherCanvas } = budget.allocate(20, 20); // 400 px -> total 1,150 px
    budget.resize(canvas, 10, 100); // 1,000 + 400 = 1,400 px
    steps.length = 0;
    budget.resize(canvas, 100, 10); // intermediate 10x10 (100 + 400 = 500) -> 100x10 (1,000 + 400 = 1,400)
    expect(Math.max(...steps.map((s) => 400 + s.actualPixels))).toBeLessThanOrEqual(1_400);

    // Verify resizing otherCanvas from 400 -> 500 while canvas=1,000 (1,000 + 500 = 1,500 > 1,400)
    // fails BEFORE any native setter runs!
    const otherSteps: SetterStep[] = [];
    instrumentNativeCanvasSetters(otherCanvas, { steps: otherSteps });
    expect(() => budget.resize(otherCanvas, 25, 20)).toThrow(SurfaceBudgetExceededError);
    expect(otherSteps).toStrictEqual([]);
    expect(otherCanvas.width * otherCanvas.height).toBe(400);
    expect(budget.snapshot().livePixels).toBe(1_400);

    // 5a. Partial resize failure where zero-cleanup succeeds -> accounting reconciles cleanly
    const { canvas: failingCleanCanvas } = (() => {
      budget.release(canvas); // leaves otherCanvas = 400 px
      return budget.allocate(10, 100); // 1,000 + 400 = 1,400 px
    })();
    const failCleanSteps: SetterStep[] = [];
    instrumentNativeCanvasSetters(failingCleanCanvas, {
      steps: failCleanSteps,
      failOnWidth: 100,
    });
    expect(() => budget.resize(failingCleanCanvas, 100, 10)).toThrow(
      /Simulated native width setter failure/,
    );
    expect(failingCleanCanvas.width * failingCleanCanvas.height).toBe(0);
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 1, livePixels: 400 });
    budget.release(failingCleanCanvas);
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 1, livePixels: 400 });

    // 5b. A failed zero-reset after a partial resize keeps the surviving 10x10 surface tracked.
    const { canvas: failingSurvivingCanvas } = budget.allocate(10, 100);
    const failSurviveSteps: SetterStep[] = [];
    instrumentNativeCanvasSetters(failingSurvivingCanvas, {
      steps: failSurviveSteps,
      failOnWidth: 100,
      failZeroCleanup: true,
    });
    expect(() => budget.resize(failingSurvivingCanvas, 100, 10)).toThrow(
      /Simulated native width setter failure/,
    );
    // Surface shrunk height to 10 before width=100 threw, so surviving dimensions are 10x10 = 100 px (+ otherCanvas 400 px = 500 px)
    expect(failingSurvivingCanvas.width).toBe(10);
    expect(failingSurvivingCanvas.height).toBe(10);
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 2, livePixels: 500 });

    budget.release(failingSurvivingCanvas);
    budget.release(otherCanvas);
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 1, livePixels: 100 });

    Reflect.deleteProperty(failingSurvivingCanvas, "width");
    Reflect.deleteProperty(failingSurvivingCanvas, "height");
    budget.release(failingSurvivingCanvas);
    expect(budget.snapshot()).toMatchObject({ liveSurfaces: 0, livePixels: 0 });
  });

  it.each(["width", "height"] as const)(
    "OBS-P043-003: a failed %s reset still releases the painted backing surface via the other axis",
    (failedAxis) => {
      const budget = new LiveSurfaceBudget({
        maxSingleSurfacePixels: 400,
        maxAggregateLiveSurfacePixels: 400,
        maxLiveSurfaces: 1,
        maxSurfaceDimensionPx: 20,
      });
      const { canvas, context } = budget.allocate(20, 20);
      context.fillRect(0, 0, 20, 20);
      expect(context.getImageData(0, 0, 1, 1).data[3]).toBe(255);
      const native = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(canvas), failedAxis)!;
      Object.defineProperty(canvas, failedAxis, {
        get: native.get,
        set: () => {
          throw new Error("Injected native reset failure");
        },
      });

      budget.release(canvas);

      expect(canvas[failedAxis === "width" ? "height" : "width"]).toBe(0);
      expect(() => canvas.toBuffer("image/png")).toThrow(/no pixels/i);
      expect(budget.snapshot()).toMatchObject({ livePixels: 0, liveSurfaces: 0 });
    },
  );

  it.each([false, true])(
    "OBS-P043-003: releaseAll retains a drawable surface when both resets fail (getter fails: %s)",
    (failInspection) => {
      const budget = new LiveSurfaceBudget({
        maxSingleSurfacePixels: 400,
        maxAggregateLiveSurfacePixels: 500,
        maxLiveSurfaces: 2,
        maxSurfaceDimensionPx: 20,
      });
      const { canvas, context } = budget.allocate(20, 20);
      const ordinary = budget.allocate(10, 10).canvas;
      let failResets = true;
      for (const axis of ["width", "height"] as const) {
        const native = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(canvas), axis)!;
        Object.defineProperty(canvas, axis, {
          get() {
            if (failResets && failInspection) throw new Error("Injected native getter failure");
            return native.get!.call(canvas) as number;
          },
          set(value: number) {
            if (failResets) throw new Error("Injected native setter failure");
            native.set!.call(canvas, value);
          },
        });
      }

      budget.releaseAll();

      expect(() => ordinary.toBuffer("image/png")).toThrow(/no pixels/i);
      context.fillRect(0, 0, 20, 20);
      expect(context.getImageData(19, 19, 1, 1).data[3]).toBe(255);
      expect(budget.snapshot()).toMatchObject({ livePixels: 400, liveSurfaces: 1 });
      expect(() => budget.allocate(11, 10)).toThrow(/aggregate live canvas pixels/i);
      const second = budget.allocate(10, 10).canvas;
      expect(() => budget.allocate(1, 1)).toThrow(/live canvas surface count/i);
      budget.release(second);

      failResets = false;
      budget.release(canvas);
      budget.release(canvas);
      expect(() => canvas.toBuffer("image/png")).toThrow(/no pixels/i);
      expect(budget.snapshot()).toMatchObject({ livePixels: 0, liveSurfaces: 0 });
    },
  );

  it("OBS-P043-006: marks short native text-only pages ready while preserving raster, vector, scan, overlay-scan, and unsupported-visual fallbacks", async () => {
    // 1. Short native text-only 100x100 pt page containing "12345" -> status: "ready", zero unresolved visuals!
    const tinyShortTextPdf = buildSyntheticPdf([
      {
        width: 100,
        height: 100,
        operations: [pdfTextOp("12345", 18, 48, 14, "F2")],
      },
    ]);
    const { document: shortReadyDoc } = await extractNativePdfDocument({
      fileName: "short-text-100x100.pdf",
      content: tinyShortTextPdf,
    });
    assertCanonicalValid(shortReadyDoc);
    expect(shortReadyDoc.status).toBe("ready");
    expect(shortReadyDoc.segments.map((s) => s.text)).toStrictEqual(["12345"]);
    expect(shortReadyDoc.warnings).toStrictEqual([]);
    expect(shortReadyDoc.ingestion!.unresolvedVisuals).toStrictEqual([]);

    // 2. Short text + meaningful raster diagram -> status: "partial" with unresolved visual
    const smallDiagram = makePatternedRgbImage("ImShort", 80, 60, "diagram-mixed");
    const shortPlusRasterPdf = buildSyntheticPdf([
      {
        images: [smallDiagram],
        operations: [pdfTextOp("Q1.", 72, 700, 12, "F2"), pdfImageOp("ImShort", 72, 500, 180, 130)],
      },
    ]);
    const { document: shortRasterDoc } = await extractNativePdfDocument({
      fileName: "short-plus-raster.pdf",
      content: shortPlusRasterPdf,
    });
    assertCanonicalValid(shortRasterDoc);
    expect(shortRasterDoc.status).toBe("partial");
    expect(shortRasterDoc.segments.map((s) => s.text)).toStrictEqual(["Q1."]);
    expect(shortRasterDoc.ingestion!.unresolvedVisuals).toHaveLength(1);

    // 3. Short text + vector diagram -> status: "partial" with unresolved visual
    const shortPlusVectorPdf = buildSyntheticPdf([
      {
        operations: [
          pdfTextOp("Q2.", 72, 700, 12, "F2"),
          pdfRectOp({
            x: 100,
            y: 520,
            width: 140,
            height: 80,
            fillRgb: [0.9, 0.95, 1],
            strokeRgb: [0.1, 0.2, 0.4],
          }),
          pdfLineOp(100, 520, 240, 600, 1.5),
        ],
      },
    ]);
    const { document: shortVectorDoc } = await extractNativePdfDocument({
      fileName: "short-plus-vector.pdf",
      content: shortPlusVectorPdf,
    });
    assertCanonicalValid(shortVectorDoc);
    expect(shortVectorDoc.status).toBe("partial");
    expect(shortVectorDoc.segments.map((s) => s.text)).toStrictEqual(["Q2."]);
    expect(shortVectorDoc.ingestion!.unresolvedVisuals).toHaveLength(1);

    // 4. Image-only scan -> status: "unusable" with NO_USABLE_TEXT + OMITTED_VISUAL_CONTENT
    const fullScanImg = makePatternedRgbImage("ImFullScan", 240, 320, "checker-green");
    const imageOnlyScanPdf = buildSyntheticPdf([
      {
        images: [fullScanImg],
        operations: [pdfImageOp("ImFullScan", 0, 0, 612, 792)],
      },
    ]);
    const { document: scanOnlyDoc } = await extractNativePdfDocument({
      fileName: "scan-only-control.pdf",
      content: imageOnlyScanPdf,
    });
    assertCanonicalValid(scanOnlyDoc);
    expect(scanOnlyDoc.status).toBe("unusable");
    expect(scanOnlyDoc.warnings.some((w) => w.code === "NO_USABLE_TEXT")).toBe(true);
    expect(scanOnlyDoc.ingestion!.unresolvedVisuals).toHaveLength(1);

    // 5. Full-page scan with a short native text overlay (e.g. stamp/page number) -> retains BOTH text and full-page unresolved visual!
    const scanWithOverlayPdf = buildSyntheticPdf([
      {
        images: [fullScanImg],
        operations: [
          pdfImageOp("ImFullScan", 0, 0, 612, 792),
          pdfTextOp("SCAN-P1", 48, 756, 11, "F2"),
        ],
      },
    ]);
    const { document: overlayScanDoc } = await extractNativePdfDocument({
      fileName: "scan-with-short-overlay.pdf",
      content: scanWithOverlayPdf,
    });
    assertCanonicalValid(overlayScanDoc);
    expect(overlayScanDoc.status).toBe("partial");
    expect(overlayScanDoc.segments.map((s) => s.text)).toStrictEqual(["SCAN-P1"]);
    expect(overlayScanDoc.ingestion!.unresolvedVisuals).toHaveLength(1);
    expect(overlayScanDoc.ingestion!.unresolvedVisuals[0]?.provenance).toStrictEqual({
      kind: "pdf",
      pageNumber: 1,
      granularity: "page",
    });

    // 6. Short native text + unsupported shading operator -> explicit UNSUPPORTED_VISUAL_STRUCTURE fallback
    const shortPlusShadingPdf = buildSyntheticPdf([
      {
        shadings: [{ name: "Sh1" }],
        operations: ["q /Sh1 sh Q", pdfTextOp("12345", 72, 720, 12, "F2")],
      },
    ]);
    const { document: shortShadingDoc } = await extractNativePdfDocument({
      fileName: "short-plus-shading.pdf",
      content: shortPlusShadingPdf,
    });
    assertCanonicalValid(shortShadingDoc);
    expect(shortShadingDoc.status).toBe("partial");
    expect(shortShadingDoc.segments.map((s) => s.text)).toStrictEqual(["12345"]);
    expect(shortShadingDoc.ingestion!.unresolvedVisuals[0]?.reasonCode).toBe(
      "UNSUPPORTED_VISUAL_STRUCTURE",
    );
  });
});
