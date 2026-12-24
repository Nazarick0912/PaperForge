import { createCanvas } from "@napi-rs/canvas";
import { type SlideMaths, type SlideVisual, tableLayout, diagramLayout } from "@paperforge/shared";
import { exportSlideDeck, VisualExportError } from "../src/modules/slides/pptx-export.js";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { it, expect } from "vitest";
import { addSlideVisual } from "../src/modules/slides/pptx-visual.js";
import { slideEquation, UnsupportedEquationError } from "../src/modules/slides/slide-equation.js";

const rect = { x: 60, y: 82, width: 840, height: 390 };
const equation = (latex: string): SlideMaths => ({
  kind: "maths",
  block: { type: "blockMath", latex },
});

async function render(visual: SlideVisual) {
  const PowerPoint = PptxGenJS as unknown as typeof PptxGenJS.default;
  const pptx = new PowerPoint();
  pptx.layout = "LAYOUT_WIDE";
  const page = pptx.addSlide();
  page.addText("Title", { objectName: "Title" });
  const finish = addSlideVisual(page, visual, rect, {
    kind: "ok",
    bytes: createCanvas(200, 100).toBuffer("image/png"),
    mimeType: "image/png",
  });
  const file = await pptx.write({ outputType: "arraybuffer" });
  if (!(file instanceof ArrayBuffer)) throw new TypeError();
  const zip = await JSZip.loadAsync(file);
  return finish(await zip.file("ppt/slides/slide1.xml")!.async("string"));
}

it("embeds a contained picture and retains alt text", async () => {
  const xml = await render({
    kind: "figure",
    citation: { documentId: crypto.randomUUID(), segmentId: crypto.randomUUID() },
    assetId: crypto.randomUUID(),
    altText: "Red & green",
  });
  expect(xml).toContain('descr="Red &amp; green"');
  expect(xml).toContain('<a:ext cx="1905000" cy="952500"');
  expect(xml).toContain("r:embed=");
});

it("keeps empty cells in a native table and refuses to clip a dense continuation", async () => {
  const xml = await render({ kind: "table", header: ["Term", "Amount"], rows: [["", "1.20"]] });
  expect(xml).toContain("<a:tbl>");
  expect(xml.match(/<a:tc>/g)).toHaveLength(4);
  expect(xml).toContain("1.20");
  const ids = Array.from(xml.matchAll(/<p:cNvPr id="(\d+)"/g), (match) => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
  const header = Array<string>(5).fill("W".repeat(80));
  const dense = { kind: "table" as const, header, rows: Array<string[]>(8).fill(header) };
  expect(tableLayout(dense, rect)).toBeUndefined();
  await expect(render(dense)).rejects.toThrow("12 pt");
  const short = Array<string>(5).fill("W".repeat(26));
  const readable = { ...dense, header: short, rows: Array<string[]>(8).fill(short) };
  expect(tableLayout(readable, { ...rect, width: 390 })).toBeUndefined();
  expect(tableLayout(readable, rect)?.size).toBeGreaterThanOrEqual(12);
});

it.each(["process", "hierarchy", "cycle"] as const)(
  "glues native %s connectors to their shapes",
  async (structure) => {
    const labels = ["Root", "Left", "Right"];
    const links = [
      { from: 0, to: 1 },
      { from: structure === "hierarchy" ? 0 : 1, to: 2 },
    ];
    if (structure === "cycle") links.push({ from: 2, to: 0 });
    const diagram = { kind: "diagram" as const, labels, structure, links };
    expect(diagramLayout(diagram, rect)?.boxes).toHaveLength(3);
    const xml = await render(diagram);
    const ids = new Map(
      Array.from(xml.matchAll(/<p:cNvPr id="(\d+)" name="Node (\d+)"/g), (m) => [
        Number(m[2]),
        m[1],
      ]),
    );
    expect(ids.size).toBe(3);
    expect(xml.match(/<p:cxnSp>/g)).toHaveLength(links.length);
    for (const link of links) {
      expect(xml).toContain('<a:stCxn id="' + ids.get(link.from) + '"');
      expect(xml).toContain('<a:endCxn id="' + ids.get(link.to) + '"');
    }
  },
);

it("writes an editable equation without the TeX annotation", async () => {
  const xml = await render(equation(String.raw`\frac{x_1^2+1}{\sqrt[3]{y}}`));
  for (const tag of ["a14:m ", "m:oMath>", "m:f>", "m:rad>", "m:sSubSup>"])
    expect(xml).toContain("<" + tag);
  expect(xml).not.toContain("\\frac");
  expect(slideEquation(equation("x<y"))).toContain("&lt;");
});

it.each([
  "\\badtoken",
  "\\begin{matrix}x\\end{matrix}",
  "\\hat{x}",
  "\\sum_{i=1}^n i",
  "{}",
  "x+".repeat(150),
])("blocks unsupported maths %s", (latex) => {
  expect(() => slideEquation(equation(latex))).toThrow(UnsupportedEquationError);
});

it("exports all five native visuals through the deck writer and keeps real code whitespace", async () => {
  const sourceId = crypto.randomUUID(),
    segmentId = crypto.randomUUID();
  const citation = { documentId: sourceId, segmentId };
  const text = "\n\tif x < 2:\n    " + "x".repeat(161) + "  \n";
  const visuals: SlideVisual[] = [
    { kind: "figure", assetId: crypto.randomUUID(), citation, altText: "A grid" },
    { kind: "table", header: ["Key", "Value"], rows: [["a", ""]] },
    {
      kind: "diagram",
      structure: "process",
      labels: ["Read", "Write"],
      links: [{ from: 0, to: 1 }],
    },
    { kind: "code", block: { type: "codeBlock", text } },
    equation("x^2"),
  ];
  const deck = {
    id: crypto.randomUUID(),
    title: "Views",
    theme: "deep-navy" as const,
    aspectRatio: "16:9" as const,
    sourceReferences: [citation],
    sections: [
      {
        id: crypto.randomUUID(),
        title: "Concepts",
        sourceReferences: [citation],
        slides: visuals.map((visual) => ({
          id: crypto.randomUUID(),
          title: visual.kind,
          layout: "titleAndContent" as const,
          sourceReferences: [citation],
          visual,
          body: {
            blocks: [
              { type: "paragraph" as const, inlines: [{ type: "text" as const, text: "Test" }] },
            ],
          },
        })),
      },
    ],
  };
  const image = createCanvas(900, 300).toBuffer("image/png");
  const file = await exportSlideDeck(deck, {
    readSource: () => ({
      id: sourceId,
      fileName: "Colours.pdf",
      format: "pdf",
      segments: [{ id: segmentId, text: "Blue", locator: { kind: "pdf-page", pageNumber: 3 } }],
      warnings: [],
      status: "ready",
    }),
    readFigure: () => ({ kind: "ok", mimeType: "image/png", bytes: image }),
  });
  const zip = await JSZip.loadAsync(file);
  const slides = await Promise.all(
    zip.file(/^ppt\/slides\/slide\d+\.xml$/).map((file) => file.async("string")),
  );
  expect(slides).toHaveLength(5);
  for (const [i, tag] of ["<p:pic>", "<a:tbl>", "<p:cxnSp>", "Consolas", "<m:oMath>"].entries()) {
    expect(slides[i]).toContain(tag);
    expect(slides[i]).toContain("Source: Colours.pdf, p. 3");
  }
  const xml = slides[3]!.split('name="Code"')[1]!.split("</p:sp>")[0]!;
  expect(xml).toContain("<a:br>");
  const raw = Array.from(xml.matchAll(/<a:p>(.*?)<\/a:p>/gs), (p) =>
    Array.from(p[1]!.matchAll(/<a:t>(.*?)<\/a:t>/gs), (t) => t[1]).join(""),
  ).join("\n");
  expect(raw.replaceAll("&lt;", "<")).toEqual(text);
  await expect(exportSlideDeck(deck)).rejects.toThrow(VisualExportError);
});
