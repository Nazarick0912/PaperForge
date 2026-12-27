import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  projectSourceSegmentText,
  SourceDocumentSchema,
  type SourceDocument,
  type UnresolvedSourceVisual,
} from "@paperforge/shared";
import { unzipSync, zipSync } from "fflate";
import { expect, it } from "vitest";
import { openLocalPersistence, runAsOwner } from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { buildSourceUnderstanding as build } from "../src/services/documents/understanding/builder.js";
import { extractNativePptxDocument } from "../src/services/documents/index.js";
import { testAuth } from "./helpers/auth.js";
import { persistEnrichedSource } from "./helpers/enriched-instructional-source.js";
import { applyCanonicalUpTo } from "./helpers/database-migrations.js";
import { buildSimplePptx } from "./helpers/synthetic-pptx.js";

function pdf(...pages: string[][]): SourceDocument {
  const segments = pages.flatMap((lines, index) =>
    lines.map((text) => ({
      id: randomUUID(),
      text,
      locator: { kind: "pdf-page" as const, pageNumber: index + 1 },
    })),
  );
  return SourceDocumentSchema.parse({
    id: randomUUID(),
    fileName: "Synthetic.pdf",
    format: "pdf",
    status: "ready",
    segments,
    warnings: [],
    ingestion: {
      version: 1,
      unresolvedVisuals: [],
      auxiliaryContent: [],
      visualAssets: [],
      segmentEvidence: segments.map(({ id, locator }) => ({
        kind: "text",
        segmentId: id,
        origin: "native",
        provenance: { kind: "pdf", pageNumber: locator.pageNumber, granularity: "page" },
      })),
    },
  });
}

function visual(
  doc: SourceDocument,
  pageNumber: number,
  reasonCode: UnresolvedSourceVisual["reasonCode"],
  explanation = "Incomplete image.",
) {
  doc.status = "partial";
  doc.ingestion!.unresolvedVisuals.push({
    id: randomUUID(),
    reasonCode,
    explanation,
    provenance: { kind: "pdf", pageNumber, granularity: "page" },
    warningIndex: doc.warnings.length,
  });
  doc.warnings.push({
    code: "OMITTED_VISUAL_CONTENT",
    message: explanation,
    locator: { kind: "pdf-page", pageNumber },
  });
}

function scan(...pages: string[][]): SourceDocument {
  return recoveredPdf(...pages.map((lines) => ["Prepared by Dr A", ...lines]));
}

function recoveredPdf(...pages: string[][]): SourceDocument {
  const doc = pdf(...pages);
  const asset = persistEnrichedSource({ persistPdfImportWithVisualAssets: () => [] }).ingestion!
    .visualAssets[0]!;
  doc.ingestion!.visualAssets = pages.map((_, index) => ({
    ...asset,
    id: randomUUID(),
    provenance: { kind: "pdf", pageNumber: index + 1, granularity: "page" },
  }));
  for (const [index, evidence] of doc.ingestion!.segmentEvidence.entries()) {
    const segment = doc.segments[index]!;
    if (
      evidence.kind !== "text" ||
      evidence.provenance.kind !== "pdf" ||
      segment.text === "Prepared by Dr A"
    )
      continue;
    evidence.origin = "ai";
    evidence.aiProvenance = { provider: "synthetic", model: "synthetic" };
    evidence.visualAssetIds = [doc.ingestion!.visualAssets[evidence.provenance.pageNumber - 1]!.id];
    evidence.recoveredText = segment.text;
    segment.text = projectSourceSegmentText(evidence);
  }
  return doc;
}

it("groups repeating titles and keeps exact citations across splits without counting a repeated footer", () => {
  const d = pdf(
    ["Clouds", "Water droplets", "Prepared by Dr A"],
    ["Clouds", "A".repeat(1550), "Prepared by Dr A"],
    ["Rain", ...Array.from({ length: 26 }, (_, i) => "Line " + i), "Prepared by Dr A"],
  );
  const result = build(d);
  expect(build(d)).toEqual(result);
  expect(result.overview.sections.map((s) => s.title)).toEqual(["Clouds", "Rain"]);
  expect(result.overview.sections[0]).toMatchObject({
    location: { unit: "page", from: 1, to: 2 },
    segmentIds: [0, 1, 3, 4].map((i) => d.segments[i]!.id),
  });
  expect(result.passages.every((p) => p.segmentIds.length <= 24 && p.text.length <= 1500)).toBe(
    true,
  );
  expect(result.passages.map((p) => p.text).join("")).not.toContain("Dr A");
  expect(
    result.passages.flatMap((p) => p.segmentIds).filter((id) => id === d.segments[4]!.id),
  ).toHaveLength(2);
  expect(result.contentSummary).toEqual({ unit: "page", count: 3 });
});

it.each([
  [
    ["NORTH COLLEGE", "Winter examination", "BOT 410 –Plant Biology", "Test 1"],
    "BOT 410 –Plant Biology",
  ],
  [["SCHOOL OF DESIGN", "Test 1", "Answer all questions"], "Test 1"],
  [["Autumn Semester Examination", "Soil Science Final Exam"], "Soil Science Final Exam"],
  [["Cloud formation", "BIO220 Water cycles"], "Cloud formation"],
  [["Chapter 2: Weather", "Quiz 3"], "Chapter 2: Weather"],
] as const)("chooses an opening paper title from %j", (lines, expected) => {
  const document = pdf([...lines]);
  expect(build(document).overview.sections[0]?.title).toBe(expected);
});

it("joins wrapped lecture titles and keeps smaller continuation text under the last title", () => {
  const doc = pdf(["Weather:", "Cold fronts", "An approaching front"], ["The temperature falls."]);
  for (const [index, evidence] of doc.ingestion!.segmentEvidence.entries()) {
    const top = [0.07, 0.15, 0.28, 0.27][index]!;
    evidence.provenance = {
      kind: "pdf",
      pageNumber: index === 3 ? 2 : 1,
      granularity: "region",
      regionId: "line-" + index,
      bounds: { x0: 0.1, x1: 0.8, y0: top, y1: top + (index < 2 ? 0.08 : 0.05) },
    };
  }
  expect(build(SourceDocumentSchema.parse(doc)).overview.sections).toMatchObject([
    { title: "Weather: Cold fronts", location: { unit: "page", from: 1, to: 2 } },
  ]);
});

it("uses recovered scan titles and prefers a usable native title on mixed pages", () => {
  const doc = scan(
    ["Scanned with CamScanner\nPage 1\nCloud formation", "Water droplets form on particles."],
    ["Rain shadows\nMountains change local weather."],
    ["Recovered caption"],
  );
  const native = doc.ingestion!.segmentEvidence.at(-1)!;
  if (native.kind !== "text") throw Error("Missing text");
  native.origin = "native";
  delete native.aiProvenance;
  delete native.visualAssetIds;
  delete native.recoveredText;
  doc.segments.at(-1)!.text = "Wind patterns";
  expect(build(SourceDocumentSchema.parse(doc)).overview.sections.map((s) => s.title)).toEqual([
    "Cloud formation",
    "Rain shadows",
    "Wind patterns",
  ]);
});

it.each(["Test 1", "Examination Paper"])(
  "uses explicit sections on a scanned %s and skips its questions, answer choices and code",
  (paperTitle) => {
    const doc = scan(
      ["SCHOOL OF DESIGN", "DES100 Design Methods", paperTitle, "Part A (Multiple choice)"],
      ["a. First choice", "3. Choose the best answer."],
      ["Fragment", "b. Detached choice", "4. State the answer."],
      ["Part B (Short answers)", "5. Describe a method."],
      ["6. Discuss your design.", "value = 7;"],
    );
    expect(build(SourceDocumentSchema.parse(doc)).overview.sections).toMatchObject([
      { title: "DES100 Design Methods", location: { unit: "page", from: 1, to: 3 } },
      { title: "Part B (Short answers)", location: { unit: "page", from: 4, to: 5 } },
    ]);
  },
);

it("uses Word headings for sections, with paragraph spans and a fallback for older text", () => {
  const segments = [
    "Clouds",
    "Water droplets",
    "Rain",
    "Rainfall",
    "Chapter 3: Snow",
    "Ice crystals",
  ].map((text, i) => ({
    text,
    id: randomUUID(),
    locator: { kind: "docx-paragraph", paragraphNumber: i + 1 },
  }));
  const doc = SourceDocumentSchema.parse({
    id: randomUUID(),
    fileName: "Weather.docx",
    format: "docx",
    status: "ready",
    segments,
    warnings: [],
    ingestion: {
      version: 1,
      unresolvedVisuals: [],
      auxiliaryContent: [],
      visualAssets: [],
      segmentEvidence: segments.map(({ id }, i) => ({
        kind: "text",
        segmentId: id,
        origin: "native",
        provenance: {
          kind: "docx",
          section: "body",
          granularity: "structural-element",
          paragraphNumber: i + 1,
          elementId: "p" + i + ([0, 2].includes(i) ? "/heading" : ""),
        },
      })),
    },
  });
  const result = build(doc);
  expect(result.overview.sections.map((s) => s.title)).toEqual([
    "Clouds",
    "Rain",
    "Chapter 3: Snow",
  ]);
  expect(result.passages[1]?.location).toEqual({ unit: "paragraph", from: 3, to: 4 });
  expect(result.contentSummary).toEqual({ unit: "section", count: 3 });
});

it("cuts indexed Word headings at a word within 120 characters and keeps the full passage body", () => {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 15);
  const title = "Water ".repeat(19) + "temperatures";
  const id = randomUUID();
  const doc = pdf([title, "Rainfall"]);
  doc.id = id;
  doc.format = "docx";
  doc.fileName = "Synthetic.docx";
  for (const [i, segment] of doc.segments.entries()) {
    segment.locator = { kind: "docx-paragraph", paragraphNumber: i + 1 };
    doc.ingestion!.segmentEvidence[i]!.provenance = {
      kind: "docx",
      section: "body",
      granularity: "structural-element",
      paragraphNumber: i + 1,
      elementId: i === 0 ? "p0/heading" : "p1",
    };
  }
  db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)").run(
    id,
    JSON.stringify(SourceDocumentSchema.parse(doc)),
  );
  migrate(db);
  expect(db.prepare("SELECT heading, body FROM source_passages").get()).toEqual({
    heading: "Water ".repeat(19).trim(),
    body: title + "\nRainfall",
  });
});

it("distinguishes skipped reading, visual gaps, blank pages and missing symbols", () => {
  const doc = pdf(["Droplets"], ["Rain"], [], ["Hail"], ["Weather"], [], ["Clouds"]);
  visual(doc, 1, "VISUAL_PROCESSING_DISABLED");
  visual(doc, 3, "OTHER_LIMITATION", "No reading needed. Blank.");
  doc.status = "partial";
  doc.warnings.push({ code: "LAYOUT_UNCERTAIN", message: "Columns may be out of order." });
  expect(build(SourceDocumentSchema.parse(doc)).readiness).toEqual({
    state: "ready",
    reasons: [
      expect.objectContaining({
        code: "disabled",
        severity: "note",
        location: { unit: "page", numbers: [1] },
      }),
    ],
  });
  visual(doc, 4, "PROVIDER_UNAVAILABLE");
  visual(doc, 4, "PROCESSING_LIMIT_EXCEEDED");
  visual(doc, 5, "OTHER_LIMITATION", "Partially read. Axis labels missing.");
  visual(doc, 8, "VISUAL_PROCESSING_DISABLED");
  visual(doc, 6, "INVALID_EXTRACTION_RESULT");
  const result = build(SourceDocumentSchema.parse(doc));
  expect(result.contentSummary).toEqual({ unit: "page", count: 8 });
  expect(result.readiness).toMatchObject({
    state: "needs-check",
    reasons: [
      { code: "disabled", severity: "note" },
      { code: "visual", severity: "gap", location: { unit: "page", numbers: [4] } },
      { code: "partial", severity: "note", location: { unit: "page", numbers: [5] } },
      {
        code: "unread",
        severity: "gap",
        message: "Pages 6 and 8 could not be read.",
        location: { unit: "page", numbers: [6, 8] },
      },
    ],
  });
  const symbols = pdf(
    ["Readable ".repeat(60) + "\uE000"],
    ["Lost ".repeat(20) + "\uFFFD\uE000\uE000"],
  );
  expect(build(symbols).readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "loss", location: { numbers: [2] } }],
  });
});

it("keeps partial reading as a note only where usable evidence remains", () => {
  const doc = scan(["Clouds", "Droplets"], []);
  visual(doc, 1, "OTHER_LIMITATION", "Partially read. A label was unclear.");
  const order = "Some text may be out of order. Check the reading order.";
  doc.warnings.push({
    code: "LAYOUT_UNCERTAIN",
    message: order,
    locator: { kind: "pdf-page", pageNumber: 1 },
  });
  expect(build(SourceDocumentSchema.parse(doc)).readiness).toEqual({
    state: "ready",
    reasons: [
      {
        code: "partial",
        severity: "note",
        message: "Small details may be missing or uncertain.",
        location: { unit: "page", numbers: [1] },
      },
      { code: "order", severity: "note", message: order, location: { unit: "page", numbers: [1] } },
    ],
  });
  visual(doc, 2, "OTHER_LIMITATION", "Partially read. The page was unclear.");
  expect(build(SourceDocumentSchema.parse(doc)).readiness).toMatchObject({
    state: "needs-check",
    reasons: [
      { code: "partial", severity: "note", location: { numbers: [1] } },
      { code: "unread", severity: "gap", location: { numbers: [2] } },
      { code: "order", severity: "note", location: { numbers: [1] } },
    ],
  });
});

it("drops scanner watermarks and page numbers from multiline recovery while keeping teaching text", () => {
  const doc = scan(
    ["Scanned with CamScanner\nPage 1\nCloud formation"],
    ["Scanned with CamScanner\nPage 2"],
  );
  visual(doc, 2, "OTHER_LIMITATION", "Partially read. The page was unclear.");
  const result = build(SourceDocumentSchema.parse(doc));
  expect(result.readiness).toMatchObject({
    state: "needs-check",
    reasons: [{ code: "unread", severity: "gap", location: { unit: "page", numbers: [2] } }],
  });
  expect(result.passages).toMatchObject([
    { text: "Cloud formation", segmentIds: [doc.segments[1]!.id] },
  ]);
});

it("keeps scanned readings and fractions and removes page labels only at the edges", () => {
  const doc = recoveredPdf(
    ["Compute the median\n125\n142\n163"],
    ["-2\nWhat fraction is shaded?\n3/4"],
    ["3 / 12\nMeasurements\n3\n- 3 -"],
    ["Slide 12\nMake a note of the answer."],
    [],
    [],
    ["Temperature readings\n125\nPage 7", "Rainfall readings\n142\n7"],
  );
  expect(build(SourceDocumentSchema.parse(doc)).passages.map(({ text }) => text)).toEqual([
    "Compute the median\n125\n142\n163",
    "-2\nWhat fraction is shaded?\n3/4",
    "Measurements\n3",
    "Make a note of the answer.",
    "Temperature readings\n125\nRainfall readings\n142",
  ]);
});

it("keeps a scan with only teaching values usable and ignores a scan with only a page number", () => {
  const readings = build(SourceDocumentSchema.parse(recoveredPdf(["125\n142\n163"])));
  expect(readings.passages).toMatchObject([{ text: "125\n142\n163" }]);
  expect(readings.readiness.state).toBe("ready");

  const pageNumber = build(SourceDocumentSchema.parse(recoveredPdf(["1"])));
  expect(pageNumber.passages).toEqual([]);
  expect(pageNumber.readiness.state).toBe("unusable");
});

it.each(["VISUAL_PROCESSING_DISABLED", "EXTERNAL_PROCESSING_UNAUTHORIZED"] as const)(
  "keeps a readable text-only Word document ready with a note for %s",
  (reasonCode) => {
    const locator = { kind: "docx-paragraph", paragraphNumber: 2 } as const;
    const segmentId = randomUUID();
    const doc = SourceDocumentSchema.parse({
      id: randomUUID(),
      fileName: "Weather.docx",
      format: "docx",
      status: "partial",
      segments: [
        {
          id: segmentId,
          text: "Cloud formation",
          locator: { kind: "docx-paragraph", paragraphNumber: 1 },
        },
      ],
      warnings: [{ code: "OMITTED_VISUAL_CONTENT", message: "Image skipped.", locator }],
      ingestion: {
        version: 1,
        segmentEvidence: [
          {
            segmentId,
            kind: "text",
            origin: "native",
            provenance: {
              kind: "docx",
              section: "body",
              granularity: "structural-element",
              paragraphNumber: 1,
              elementId: "p1",
            },
          },
        ],
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [
          {
            id: randomUUID(),
            reasonCode,
            explanation: "Image skipped.",
            provenance: {
              kind: "docx",
              section: "body",
              granularity: "structural-element",
              paragraphNumber: 2,
              elementId: "p2/image[1]",
            },
            warningIndex: 0,
          },
        ],
      },
    });
    expect(build(doc).readiness).toMatchObject({
      state: "ready",
      reasons: [
        { code: "disabled", severity: "note", location: { unit: "paragraph", numbers: [2] } },
      ],
    });

    doc.segments[0]!.text = "Scanned with CamScanner";
    expect(build(doc).readiness.state).toBe("unusable");
  },
);

it("reports a Word image gap when only another image in the same paragraph yields usable text", () => {
  const doc = scan(["Cloud formation", "Scanned with CamScanner"]);
  doc.format = "docx";
  doc.fileName = "Weather.docx";
  doc.segments[0]!.text = "Native paragraph text.";
  const ingestion = doc.ingestion!;
  const original = ingestion.visualAssets[0]!;
  const paragraphNumber = 1;
  for (const [index, segment] of doc.segments.entries()) {
    const provenance = {
      kind: "docx",
      section: "body",
      granularity: "structural-element",
      paragraphNumber,
      elementId: index === 0 ? "p1" : `p1/image[${index}]`,
    } as const;
    segment.locator = { kind: "docx-paragraph", paragraphNumber };
    const evidence = ingestion.segmentEvidence[index]!;
    evidence.provenance = provenance;
    if (evidence.origin !== "ai") continue;
    const id = randomUUID();
    evidence.visualAssetIds = [id];
    ingestion.visualAssets[index - 1] = { ...original, id, kind: "embedded-original", provenance };
  }
  doc.status = "partial";
  const explanation = "Partially read. Some details were unclear.";
  for (const { id, provenance } of ingestion.visualAssets) {
    ingestion.unresolvedVisuals.push({
      id: randomUUID(),
      reasonCode: "OTHER_LIMITATION",
      explanation,
      provenance,
      visualAssetIds: [id],
      warningIndex: doc.warnings.length,
    });
    doc.warnings.push({
      code: "OMITTED_VISUAL_CONTENT",
      message: explanation,
      locator: { kind: "docx-paragraph", paragraphNumber },
    });
  }
  const result = build(SourceDocumentSchema.parse(doc));
  expect(result.readiness).toMatchObject({
    state: "needs-check",
    reasons: [
      { code: "partial", severity: "note", location: { unit: "paragraph", numbers: [1] } },
      { severity: "gap", location: { unit: "paragraph", numbers: [1] } },
    ],
  });
  expect(result.passages).toMatchObject([{ text: "Native paragraph text.\nCloud formation" }]);
});

it.each(["part", "relationship"])("reports a skipped slide with a missing %s", (missing) => {
  const files = unzipSync(buildSimplePptx({ includeBlankSlide: true }));
  if (missing === "part") delete files["ppt/slides/slide2.xml"];
  else {
    const path = "ppt/presentation.xml";
    files[path] = Buffer.from(Buffer.from(files[path]!).toString().replace("rIdS2", "rIdMissing"));
  }
  const doc = extractNativePptxDocument({ fileName: "Weather.pptx", content: zipSync(files) });
  expect(doc.warnings).toContainEqual(
    expect.objectContaining({
      code: "UNREADABLE_CONTENT",
      locator: { kind: "pptx-slide", slideNumber: 2 },
    }),
  );
  doc.warnings.push(
    {
      code: "UNREADABLE_CONTENT",
      message: "A note could not be read.",
      locator: { kind: "pptx-slide", slideNumber: 1 },
    },
    {
      code: "LAYOUT_UNCERTAIN",
      message: "Review placement.",
      locator: { kind: "pptx-slide", slideNumber: 3 },
    },
  );
  expect(build(doc).readiness).toEqual({
    state: "needs-check",
    reasons: [
      {
        code: "unread",
        severity: "gap",
        message: "Slide 2 could not be read.",
        location: { unit: "slide", numbers: [2] },
      },
    ],
  });
});

it("clears a damaged line only with matching full-page recovery", () => {
  const doc = persistEnrichedSource({ persistPdfImportWithVisualAssets: () => [] });
  doc.segments[0]!.text = "Alphabet \uE000 = \uE0010,1\uE002";
  const evidence = doc.ingestion!.segmentEvidence[2]!;
  function read(text: string) {
    if (evidence.kind !== "text") throw Error("Missing recovered line");
    evidence.recoveredText = text;
    doc.segments[2]!.text = projectSourceSegmentText(evidence);
    return build(SourceDocumentSchema.parse(doc)).readiness;
  }
  expect(read("Alphabet Σ = {0,2}").state).toBe("needs-check");
  expect(read("Alphabet Σ = {0,1}").state).toBe("ready");
  expect(read("Definition. Alphabet Σ = {0,1} is binary.").state).toBe("ready");
  expect(read("Definition. Alphabet Σ = {0,2} is ternary.").state).toBe("needs-check");
  expect(read("Alphabet Σ = {0,\uFFFD}").state).toBe("needs-check");
});

it("excludes watermark-only material even when extraction returned text", () => {
  const doc = pdf(["Prepared by A", ">"], ["Prepared by A", "=>"]);
  visual(doc, 1, "VISUAL_PROCESSING_DISABLED");
  visual(doc, 2, "VISUAL_PROCESSING_DISABLED");
  const result = build(doc);
  expect(result.readiness.state).toBe("unusable");
  expect(result.passages).toEqual([]);
});

it("indexes only compact observations, deduplicating recovered text at the same location", () => {
  const doc = persistEnrichedSource({ persistPdfImportWithVisualAssets: () => [] });
  const evidence = doc.ingestion!.segmentEvidence[2]!;
  if (evidence.kind !== "text") throw Error("Missing recovered line");
  const result = build(doc);
  expect(result.passages[0]).toMatchObject({
    origin: "mixed",
    kinds: ["text", "chart"],
    segmentIds: doc.segments.map((s) => s.id),
  });
  expect(result.passages[0]?.text).toContain("≈ 73");
  expect(result.passages[0]?.text).toContain(evidence.recoveredText);
  expect(JSON.stringify(result)).not.toMatch(/interpretation|Running header|SOURCE:|LIMITATIONS/);
  evidence.recoveredText = "Native instructional text. Whitespace is preserved.";
  doc.segments[2]!.text = projectSourceSegmentText(evidence);
  const deduped = build(SourceDocumentSchema.parse(doc));
  expect(deduped.passages[0]?.segmentIds).toEqual(doc.segments.slice(0, 2).map((s) => s.id));
});

it("rechecks a saved source with lost table cells without changing the saved copy", () => {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 16);
  const source = pdf(["Sorting algorithms compare values."]);
  const table = {
    kind: "table" as const,
    segmentId: randomUUID(),
    origin: "native" as const,
    provenance: { kind: "pdf" as const, pageNumber: 1, granularity: "page" as const },
    table: {
      rowCount: 1,
      columnCount: 2,
      cells: [{ state: "text" as const, text: "Merge sort" }, { state: "unreadable" as const }].map(
        (content, index) => ({
          row: 1,
          column: index + 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "data" as const,
          content,
        }),
      ),
    },
    extractionLosses: [
      { reason: "unreadable-content" as const, explanation: "One cell was lost.", warningIndex: 0 },
    ],
  };
  source.status = "partial";
  source.warnings.push({ code: "UNREADABLE_CONTENT", message: "One cell was lost." });
  source.segments.push({ id: table.segmentId, text: projectSourceSegmentText(table) });
  source.ingestion!.segmentEvidence.push(table);
  const payload = JSON.stringify(SourceDocumentSchema.parse(source));
  db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)").run(source.id, payload);
  migrate(db);
  // The state an earlier version saved.
  db.exec(
    `UPDATE source_understanding SET builder_version=6, listing=json_set(listing,'$.readiness',json('{"state":"ready","reasons":[]}'))`,
  );
  migrate(db);
  const { listing } = db.prepare("SELECT listing FROM source_understanding").get() as {
    listing: string;
  };
  expect(JSON.parse(listing).readiness).toEqual({
    state: "needs-check",
    reasons: [
      {
        code: "tables",
        severity: "gap",
        message: "1 table could not be fully read.",
        location: { unit: "page", numbers: [1] },
      },
    ],
  });
  expect(db.prepare("SELECT payload FROM source_documents").get()).toEqual({ payload });
});

it("skips a broken v15 source without rewriting it or losing healthy and repaired sources", () => {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 15);
  const first = pdf(["Spring blossoms"]),
    second = pdf(["Autumn foliage"]);
  const insert = db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)");
  insert.run(first.id, JSON.stringify(first));
  const mismatched = JSON.stringify({ ...second, id: first.id });
  insert.run(second.id, mismatched);
  insert.run(randomUUID(), "{}");
  insert.run(randomUUID(), JSON.stringify({ ...first, segments: null }));
  migrate(db);
  migrate(db);
  expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
  expect(db.prepare("SELECT payload FROM source_documents WHERE id=?").get(second.id)).toEqual({
    payload: mismatched,
  });
  expect(db.prepare("SELECT count(*) AS n FROM source_documents").get()).toEqual({ n: 4 });
  expect(
    db
      .prepare(
        "SELECT count(*) AS n FROM source_understanding WHERE json_extract(listing,'$.readiness.state')='unusable'",
      )
      .get(),
  ).toEqual({ n: 2 });
  expect(db.prepare("SELECT body FROM source_passages").all()).toEqual([
    { body: "Spring blossoms" },
  ]);
  db.prepare("UPDATE source_documents SET payload=? WHERE id=?").run(
    JSON.stringify(second),
    second.id,
  );
  migrate(db);
  expect(db.prepare("SELECT count(*) AS n FROM source_passages").get()).toEqual({ n: 2 });
  db.prepare("DELETE FROM source_understanding WHERE source_id=?").run(first.id);
  db.exec(
    "UPDATE source_understanding SET builder_version=1; UPDATE source_passages SET body='Outdated'",
  );
  migrate(db);
  migrate(db);
  expect(db.prepare("SELECT body FROM source_passages ORDER BY body").all()).toEqual([
    { body: "Autumn foliage" },
    { body: "Spring blossoms" },
  ]);
  expect(
    db.prepare("SELECT rowid FROM source_fts WHERE source_fts MATCH 'Outdated'").all(),
  ).toEqual([]);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("skips SQLite-valid payloads with a trailing NUL and indexes the healthy sources on startup", () => {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 15);
  const broken = pdf(["Winter snow"]);
  const healthy = pdf(["Summer rain"]);
  const insert = db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)");
  const payload = JSON.stringify(broken) + "\0";
  insert.run(broken.id, payload);
  insert.run(healthy.id, JSON.stringify(healthy));
  migrate(db);
  expect(db.prepare("SELECT payload FROM source_documents WHERE id=?").get(broken.id)).toEqual({
    payload,
  });
  expect(db.prepare("SELECT source_id FROM source_understanding").all()).toEqual([
    { source_id: healthy.id },
  ]);
  expect(db.prepare("SELECT body FROM source_passages").all()).toEqual([{ body: "Summer rain" }]);
});

it("scopes ranking to selected owned sources on claim and keeps FTS in sync on each deletion path", () => {
  const root = mkdtempSync(join(tmpdir(), "source-ranking-"));
  const local = openLocalPersistence(root);
  try {
    const { sources, users } = local.repositories;
    const first = pdf(["Botany", "Flower petals"], ["Anatomy", "Bones"]),
      second = pdf(["Flower flower flower"]);
    sources.save(first);
    sources.save(first);
    const owner = users.seed({
      email: "admin@example.test",
      passwordHash: "unused",
      reset: false,
    })!;
    const auth = testAuth(local.repositories);
    auth.asOwner(() => sources.save(second));
    const ids = [first.id, second.id];
    runAsOwner(owner, () => {
      expect(sources.understanding(second.id)).toBeUndefined();
      expect(sources.rankPassages(ids, "flower")).toMatchObject([
        { sourceId: first.id, ordinal: 0 },
      ]);
      for (const query of [
        '" OR NEAR ( + - NOT',
        "!",
        "水滴",
        "السلام",
        "???",
        "\0",
        "a OR ".repeat(3000),
      ]) {
        expect(sources.rankPassages(ids, query).every((p) => p.sourceId === first.id)).toBe(true);
      }
    });
    const enriched = auth.asOwner(() => persistEnrichedSource(local));
    auth.asOwner(() => {
      expect(sources.rankPassages(ids, "")).toMatchObject([{ sourceId: second.id }]);
      expect(sources.rankPassages([enriched.id], "73")).toMatchObject([{ origin: "mixed" }]);
      expect(local.deleteUploadedSource(enriched.id)).toBe("deleted");
      expect(sources.rankPassages([enriched.id], "73")).toEqual([]);
    });
    expect(users.delete(auth.user.id)).toBe(true);
    expect(sources.rankPassages(ids, "flower")).toHaveLength(1);
    expect(sources.delete(first.id)).toBe(true);
    using db = new DatabaseSync(join(root, ".data", "paperforge.sqlite"));
    for (const table of ["source_understanding", "source_passages", "source_fts_docsize"]) {
      expect(db.prepare("SELECT COUNT(*) AS n FROM " + table).get()).toEqual({ n: 0 });
    }
    db.exec("INSERT INTO source_fts(source_fts,rank) VALUES('integrity-check',1)");
  } finally {
    local.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const refreshCases = ["none", "unread", "unreadable table", "invalid table"] as const;
it.each(refreshCases)("refreshes v8 listings in place with another loss: %s", (loss) => {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 16);
  const saved = pdf(["Harbour pilots", "The boat sends its length to the", "pilot, who checks."]);
  saved.status = "partial";
  saved.warnings.push({
    code: "LAYOUT_UNCERTAIN",
    message: "The questions may be mixed up. Check their reading order.",
    locator: { kind: "pdf-page", pageNumber: 1 },
  });
  if (loss === "unread") visual(saved, 2, "PROVIDER_UNAVAILABLE");
  if (loss === "unreadable table" || loss === "invalid table") {
    visual(
      saved,
      1,
      loss === "unreadable table" ? "UNREADABLE_SOURCE" : "UNSUPPORTED_VISUAL_STRUCTURE",
      loss === "unreadable table"
        ? "Partially read. Some details could not be read with confidence."
        : "Partially read. Some of the layout or math could not be saved accurately.",
    );
    saved.ingestion!.unresolvedVisuals[0]!.limitations = [
      loss === "unreadable table"
        ? "Table contained no readable text cells and could not be emitted as canonical SourceTable evidence."
        : "Table observation failed canonical SourceTable validation and was omitted rather than coerced.",
    ];
  }
  db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)").run(
    saved.id,
    JSON.stringify(SourceDocumentSchema.parse(saved)),
  );
  migrate(db);
  const built = build(saved);
  const overview = JSON.stringify({
    ...built.overview,
    origin: "ai",
    summary: "Custom saved AI overview.",
  });
  const old = {
    state: "needs-check",
    reasons: built.readiness.reasons.map((reason) =>
      reason.code === "tables"
        ? {
            ...reason,
            code: "partial",
            severity: "note",
            message: "Small details may be missing or uncertain.",
          }
        : { ...reason, severity: "gap" },
    ),
  };
  db.prepare(
    `UPDATE source_understanding SET builder_version=8, overview=?,
     listing=json_set(listing,'$.readiness',json(?))`,
  ).run(overview, JSON.stringify(old));
  db.exec("UPDATE source_passages SET heading='AI heading',topics='pilotage'");
  const passages = () => db.prepare("SELECT * FROM source_passages ORDER BY id").all();
  const before = passages();
  expect(before.length).toBeGreaterThan(0);
  const read = () => db.prepare("SELECT * FROM source_understanding").get()!;
  migrate(db);
  const row = read();
  expect(row).toMatchObject({ overview, builder_version: 9 });
  const readiness = JSON.parse(String(row.listing)).readiness;
  expect(readiness.state).toBe(loss === "none" ? "ready" : "needs-check");
  expect(readiness.reasons).toContainEqual(
    expect.objectContaining({ code: "order", severity: "note" }),
  );
  if (loss === "unread")
    expect(readiness.reasons).toContainEqual(
      expect.objectContaining({ code: "unread", severity: "gap" }),
    );
  if (loss === "unreadable table" || loss === "invalid table")
    expect(readiness.reasons).toContainEqual({
      code: "tables",
      severity: "gap",
      message: "Some tables could not be fully read.",
      location: { unit: "page", numbers: [1] },
    });
  expect(passages()).toEqual(before);
  migrate(db);
  expect(read()).toEqual(row);
  expect(passages()).toEqual(before);
});

it("rebuilds the overview and passages from a v7 snapshot", () => {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 16);
  const saved = pdf(["Harbour pilots"]);
  db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)").run(
    saved.id,
    JSON.stringify(saved),
  );
  migrate(db);
  db.exec(`UPDATE source_understanding SET builder_version=7,
    overview=json_set(overview,'$.origin','ai');
    UPDATE source_passages SET body='Outdated'`);
  migrate(db);
  expect(
    db
      .prepare(
        "SELECT builder_version,json_extract(overview,'$.origin') AS origin FROM source_understanding",
      )
      .get(),
  ).toEqual({ builder_version: 9, origin: "structural" });
  expect(db.prepare("SELECT body FROM source_passages").all()).toEqual([
    { body: "Harbour pilots" },
  ]);
});
