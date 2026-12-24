import { randomUUID } from "node:crypto";
import {
  projectSourceSegmentText,
  SourceDocumentSchema,
  type Slide,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { expect, it, vi } from "vitest";
import { createGeminiDeckGenerator } from "../src/modules/slides/gemini-deck.js";
import type { GeminiSlideTransport } from "../src/services/ai/gemini-slide-transport.js";

function fixture(point = "North: 12.50 kg, recovery 7.00% and South ≈8.30% from bar height.") {
  const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
  const table: SourceSegmentEvidence = {
    segmentId: randomUUID(),
    origin: "native",
    kind: "table",
    provenance,
    table: {
      rowCount: 2,
      columnCount: 2,
      caption: "Regional mass",
      cells: ["Region", "Mass (kg)", "North", "12.50 kg"].map((text, i) => ({
        role: i < 2 ? "header" : "data",
        row: Math.floor(i / 2) + 1,
        column: (i % 2) + 1,
        rowSpan: 1,
        columnSpan: 1,
        content: { state: "text", text },
      })),
    },
  };
  const chart: SourceSegmentEvidence = {
    segmentId: randomUUID(),
    origin: "native",
    kind: "chart",
    provenance,
    chart: {
      chartType: "bar",
      title: "Recovery",
      xAxis: { label: "Region", scaleAvailable: false },
      yAxis: { label: "Rate", unit: "%", scaleAvailable: true },
      seriesLabels: ["Recovered"],
      observedValues: [
        {
          precision: "exact",
          category: "North",
          series: "Recovered",
          valueText: "7.00",
          unit: "%",
        },
        {
          precision: "approximate",
          category: "South",
          series: "Recovered",
          estimate: "8.30%",
          basis: "bar height",
        },
      ],
    },
    interpretation: { summary: "Private interpretation" },
  };
  const uncertain: SourceSegmentEvidence = {
    segmentId: randomUUID(),
    origin: "native",
    kind: "text",
    provenance,
    uncertainty: { level: "high", notes: ["Obscured number"] },
    limitations: ["Faint label"],
    extractionLosses: [
      { reason: "unreadable-content", explanation: "Partly obscured", warningIndex: 0 },
    ],
  };
  const segmentEvidence = [table, chart, uncertain];
  const document = SourceDocumentSchema.parse({
    id: randomUUID(),
    fileName: "private.pdf",
    format: "pdf",
    status: "partial",
    segments: segmentEvidence.map((item) => ({
      id: item.segmentId,
      locator: { kind: "pdf-page", pageNumber: 1 },
      text:
        item.kind === "text"
          ? "Label reads 4.00 kg \uFFFD\uE000\uE000"
          : projectSourceSegmentText(item),
    })),
    warnings: [{ code: "UNREADABLE_CONTENT", message: "Internal diagnostic" }],
    ingestion: {
      version: 1,
      segmentEvidence,
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals: [],
    },
  });
  const config = {
    title: "Measurements",
    targetSlideCount: 1,
    sourceReferences: [{ documentId: document.id }],
  };
  const row = {
    id: 1,
    section: "Results",
    title: "Recovery",
    layout: "titleAndContent",
    points: [point],
    refs: [1, 2, 3],
  };
  const transport = vi
    .fn<GeminiSlideTransport>()
    .mockResolvedValue(JSON.stringify({ slides: [row] }));
  const generator = createGeminiDeckGenerator(transport, {
    get: () => ({ document, originalFileKey: null }),
  });
  return {
    document,
    transport,
    generator,
    config,
    table,
    chart,
    row,
    signal: new AbortController().signal,
  };
}

it("retains exact cells, units, labels, point precision and uncertainty on both generation and revision", async () => {
  const { generator, config, transport, signal, table, chart, document, row } = fixture();
  await expect(generator.generate(config, false, signal)).rejects.toMatchObject({
    code: "SOURCE_UNUSABLE",
  });
  expect(transport).not.toHaveBeenCalled();
  const deck = await generator.generate(config, true, signal);
  const slide = deck.sections[0]!.slides[0]!;
  expect(slide.sourceReferences).toEqual(
    document.segments.map(({ id }) => ({ documentId: document.id, segmentId: id })),
  );
  expect(slide.speakerNotes).toContain("partial extraction");
  transport.mockResolvedValueOnce(
    JSON.stringify({ slides: [{ ...row, points: ["South recovered 8.30%."] }] }),
  );
  await expect(generator.revise([slide], "Shorten", signal)).rejects.toMatchObject({
    code: "INVALID_OUTPUT",
  });
  expect(transport).toHaveBeenCalledTimes(2);
  for (const [request] of transport.mock.calls) {
    expect(request.contents).not.toMatch(/private.pdf|Private interpretation|Internal diagnostic/u);
    const { evidence } = JSON.parse(request.contents);
    expect(evidence[0].table).toEqual(table.table);
    expect(evidence[1].chart).toEqual(chart.chart);
    expect(evidence[2]).toMatchObject({
      partial: true,
      uncertain: { level: "high", notes: ["Obscured number"] },
      limitations: ["Faint label"],
      losses: ["unreadable-content"],
    });
  }
});

it("keeps the units of bare cell values and approximate chart points from the heading and axis", async () => {
  const { generator, config, signal, document, transport, row } = fixture();
  const [table, chart] = document.ingestion!.segmentEvidence;
  if (table?.kind !== "table" || chart?.kind !== "chart")
    throw new Error("Expected structured data");
  const point = chart.chart.observedValues[1];
  if (point?.precision !== "approximate") throw new Error("Expected an estimate");
  table.table.cells[3]!.content = { state: "text", text: "12.50" };
  point.estimate = "8.30";
  document.segments[0]!.text = projectSourceSegmentText(table);
  document.segments[1]!.text = projectSourceSegmentText(chart);
  for (const text of ["North: 12.50 g", "South: ≈8.30 from bar height"]) {
    transport.mockResolvedValueOnce(JSON.stringify({ slides: [{ ...row, points: [text] }] }));
    await expect(generator.generate(config, true, signal)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
  }
  await expect(generator.generate(config, true, signal)).resolves.toMatchObject({
    title: config.title,
  });
});

it.each(["12.5 kg", "12.50 g", "7.00", "8.30%", "4.00 kg", "91.00%"])(
  "rejects changed or unsupported evidence: %s",
  async (point) => {
    const { generator, config, signal } = fixture(point);
    await expect(generator.generate(config, true, signal)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
  },
);

function revisionFixture(points: string[]) {
  const { generator, transport, signal, document, row } = fixture();
  const slide = {
    id: randomUUID(),
    title: row.title,
    layout: "titleAndContent",
    sourceReferences: document.segments.map(({ id }) => ({
      documentId: document.id,
      segmentId: id,
    })),
    body: {
      blocks: points.map((text) => ({ type: "paragraph", inlines: [{ type: "text", text }] })),
    },
  } satisfies Slide;
  const title = "Regional results";
  const revise = (refs: number[], revisedPoints = points) => {
    transport.mockResolvedValueOnce(
      JSON.stringify({ slides: [{ ...row, title, points: revisedPoints, refs }] }),
    );
    return generator.revise([slide], "Clarify the title", signal);
  };
  return { document, slide, title, revise };
}

it.each(["structured", "plain text"])(
  "rejects keeping a measurement after dropping its %s citation",
  async (kind) => {
    const { document, slide, title, revise } = revisionFixture(["North: 12.50 kg"]);
    if (kind === "plain text") {
      document.status = "ready";
      document.ingestion = undefined;
      document.warnings = [];
    }

    await expect(revise([2])).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    await expect(revise([1])).resolves.toEqual([
      { ...slide, title, sourceReferences: [slide.sourceReferences[0]] },
    ]);
  },
);

it("can keep a lecturer's unsupported number when narrowing the citations", async () => {
  const { slide, title, revise } = revisionFixture(["Discuss trial 91."]);

  await expect(revise([2])).resolves.toEqual([
    { ...slide, title, sourceReferences: [slide.sourceReferences[1]] },
  ]);
});

it("checks mixed kept lines separately when narrowing the citations", async () => {
  const { slide, title, revise } = revisionFixture(["Discuss trial 91.", "North: 12.50 kg"]);

  await expect(revise([2])).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  await expect(revise([1, 2])).resolves.toEqual([
    { ...slide, title, sourceReferences: slide.sourceReferences.slice(0, 2) },
  ]);
});

it("allows the existing number of lecturer-authored lines but checks an added copy", async () => {
  const point = "Discuss trial 91.";
  const { slide, title, revise } = revisionFixture([point, point]);

  await expect(revise([2], [point, point, point])).rejects.toMatchObject({
    code: "INVALID_OUTPUT",
  });
  await expect(revise([2])).resolves.toEqual([
    { ...slide, title, sourceReferences: [slide.sourceReferences[1]] },
  ]);
});

it.each(["omitted", "echoed", "blank"])(
  "revises a title with unsupported text kept in its own columns (headings: %s)",
  async (headings) => {
    const { generator, transport, signal, document, row } = fixture();
    const slide: Slide = {
      id: randomUUID(),
      title: "Compare methods",
      layout: "twoColumn",
      sourceReferences: document.segments.map(({ id }) => ({
        documentId: document.id,
        segmentId: id,
      })),
      subtitle: "Results from trial 3",
      leftColumn: {
        heading: headings === "blank" ? undefined : "Method 1",
        content: {
          blocks: [
            { type: "paragraph", inlines: [{ type: "text", text: "Trial 14", marks: ["bold"] }] },
          ],
        },
      },
      rightColumn: {
        heading: headings === "blank" ? undefined : "Method 2",
        content: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Trial 15" }] }] },
      },
    };
    const revision = {
      ...row,
      section: "Part 6",
      title: "Compare recovery methods",
      layout: "twoColumn",
      points: ["Trial 14"],
      right: ["Trial 15"],
      ...(headings === "echoed" ? { leftHeading: "Method 1", rightHeading: "Method 2" } : {}),
    };
    const reply = (fields: Partial<typeof revision>) =>
      transport.mockResolvedValueOnce(JSON.stringify({ slides: [{ ...revision, ...fields }] }));

    reply({});
    await expect(generator.revise([slide], "Clarify the title", signal)).resolves.toEqual([
      { ...slide, title: revision.title },
    ]);

    reply({ leftHeading: "Method 2" });
    await expect(
      generator.revise([slide], "Change the left heading", signal),
    ).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });

    reply({ points: ["Trial 91"] });
    await expect(generator.revise([slide], "Change the left point", signal)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
  },
);
