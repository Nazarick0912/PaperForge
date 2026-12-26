import { createCanvas } from "@napi-rs/canvas";
import {
  diagramLayout,
  slidePresentation,
  tableLayout,
  type Slide,
  type SlideChart,
  type SlideDeck,
  type SlideDiagram,
  type SlideMaths,
  type SlideVisual,
} from "@paperforge/shared";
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

async function render(visual: SlideVisual, box = rect) {
  const PowerPoint = PptxGenJS as unknown as typeof PptxGenJS.default;
  const pptx = new PowerPoint();
  pptx.layout = "LAYOUT_WIDE";
  const page = pptx.addSlide();
  page.addText("Title", { objectName: "Title" });
  const finish = addSlideVisual(page, visual, box, {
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

function deckOf(...slides: Slide[]): SlideDeck {
  return {
    id: crypto.randomUUID(),
    title: "Synthetic deck",
    theme: "deep-navy",
    aspectRatio: "16:9",
    sourceReferences: [],
    sections: [{ id: crypto.randomUUID(), title: "Section", sourceReferences: [], slides }],
  };
}
const explanation = {
  blocks: [
    {
      type: "unorderedList" as const,
      items: [{ inlines: [{ type: "text" as const, text: "Look at the slope" }] }],
    },
  ],
};
function content(visual: SlideVisual): Slide {
  return {
    id: crypto.randomUUID(),
    title: "Visual",
    layout: "titleAndContent",
    sourceReferences: [],
    body: explanation,
    visual,
  };
}
const open = async (deck: SlideDeck) => JSZip.loadAsync(await exportSlideDeck(deck));
const read = (zip: JSZip, name: string) => zip.file(name)!.async("string");
const chart: SlideChart = {
  kind: "chart",
  chartType: "bar",
  title: "Running time",
  xLabel: "Items",
  yLabel: "Time (ms)",
  categories: ["1,000", "2,000"],
  series: [
    { name: "Merge sort", values: [1.2, 2.6] },
    { name: "Insertion sort", values: [3.1, 12.4], approximate: true },
  ],
};

it("exports charts as native parts with an editable worksheet", async () => {
  const types = ["bar", "line", "curve"] as const;
  const zip = await open(deckOf(...types.map((chartType) => content({ ...chart, chartType }))));
  const parts = Object.keys(zip.files).filter((name) => /^ppt\/charts\/chart\d+\.xml$/u.test(name));
  expect(parts).toHaveLength(3);
  const [bar, line, curve] = await Promise.all([1, 2, 3].map((i) => chartOnSlide(zip, i)));
  expect(bar!.xml).toContain('<c:barDir val="col"/>');
  for (const { xml } of [line!, curve!]) expect(xml).toContain("<c:lineChart>");
  expect(line!.xml).not.toContain('<c:smooth val="1"/>');
  expect(curve!.xml).toContain('<c:smooth val="1"/>');
  for (const { xml, workbook } of [bar!, line!, curve!]) {
    for (const text of ["Running time", "Items", "Time (ms)", "1,000", "Merge sort"])
      expect(xml).toContain(text);
    expect(xml).toContain("Insertion sort (approximate)");
    expect(Array.from(xml.matchAll(/<c:v>([\d.]+)<\/c:v>/g), ([, v]) => Number(v))).toEqual(
      expect.arrayContaining([1.2, 2.6, 3.1, 12.4]),
    );
    // Series colours follow the theme, so changing the theme in PowerPoint recolours the chart.
    expect(xml).toContain('<a:schemeClr val="accent2"');
    expect(xml).toContain('<a:schemeClr val="accent3"');
    // PowerPoint opens this workbook for Edit Data.
    const sheet = await read(workbook, "xl/worksheets/sheet1.xml");
    for (const value of [1.2, 2.6, 3.1, 12.4]) expect(sheet).toContain(`<v>${value}</v>`);
  }
  const slide = await read(zip, "ppt/slides/slide1.xml");
  expect(slide).toContain("Insertion sort (approximate): 1,000 3.1, 2,000 12.4");
  const theme = await read(zip, "ppt/theme/theme1.xml");
  expect(theme).toMatch(/<a:accent2><a:srgbClr val="3aa5d8"/iu);
});

async function chartOnSlide(zip: JSZip, slide: number) {
  const links = await read(zip, `ppt/slides/_rels/slide${slide}.xml.rels`);
  const name = /charts\/(chart\d+\.xml)/u.exec(links)![1]!;
  const sheet = /embeddings\/([^"]+\.xlsx)/u.exec(await read(zip, `ppt/charts/_rels/${name}.rels`));
  const workbook = await zip.file("ppt/embeddings/" + sheet![1])!.async("uint8array");
  return { xml: await read(zip, "ppt/charts/" + name), workbook: await JSZip.loadAsync(workbook) };
}

it("keeps a chart's axis steps exact and starts bars at zero", async () => {
  const small = { ...chart, series: [{ name: "Merge sort", values: [0.5, 1.5] }] };
  const { xml } = await chartOnSlide(await open(deckOf(content(small))), 1);
  expect(xml).toContain('<c:min val="0"/>');
  expect(xml).toMatch(/<c:majorUnit val="0\.5"\/>/u);
  expect(xml).not.toContain('formatCode="#,##0"');
});

it("exports the widest range of numbers in a short chart", async () => {
  const series = [{ name: "Time", values: [-1.7e308, 1.7e308] }];
  for (const chartType of ["bar", "line", "curve"] as const) {
    const xml = await render({ ...chart, title: undefined, chartType, series }, { ...rect, height: 190 }); // prettier-ignore
    expect(xml).toContain("<p:graphicFrame");
  }
});

const network: SlideDiagram = {
  kind: "diagram",
  structure: "network",
  labels: ["A", "B", "C", "D"],
  links: [
    { from: 0, to: 1, label: "4" },
    { from: 0, to: 2, label: "2" },
    { from: 1, to: 3, label: "5" },
    { from: 2, to: 3 },
  ],
};

it.each([true, false])("exports a network with editable weights, directed %s", async (directed) => {
  const xml = await render({ ...network, directed });
  const connectors = xml.match(/<p:cxnSp>.*?<\/p:cxnSp>/gs)!;
  expect(connectors).toHaveLength(4);
  for (const connector of connectors) {
    expect(connector).toMatch(/<a:stCxn id="\d+".*<a:endCxn id="\d+"/su);
    expect(connector.includes('<a:tailEnd type="triangle"')).toBe(directed);
  }
  const shapes = xml.match(/<p:sp>.*?<\/p:sp>/gs)!;
  const weights = shapes.filter((shape) => shape.includes('name="Link label '));
  expect(weights.map((shape) => /<a:t>(.*?)<\/a:t>/u.exec(shape)![1])).toEqual(["4", "2", "5"]);
  // Lines sit under their labels, so a weight is never struck through.
  expect(xml.lastIndexOf("<p:cxnSp>")).toBeLessThan(xml.indexOf('name="Link label '));
  const ids = Array.from(xml.matchAll(/<p:cNvPr id="(\d+)"/g), (match) => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
});

it("exports timelines and comparisons as shapes and connectors", async () => {
  const chain = [0, 1, 2].map((from) => ({ from, to: from + 1 }));
  const timeline = await render({ ...network, structure: "timeline", links: chain });
  expect(timeline.match(/name="Dot \d"/g)).toHaveLength(4);
  expect(timeline.match(/<p:cxnSp>/g)).toHaveLength(7);
  const pairs = [
    { from: 0, to: 2 },
    { from: 1, to: 3 },
  ];
  const comparison = await render({
    ...network,
    structure: "comparison",
    links: pairs,
    directed: false,
  });
  expect(comparison.match(/name="Side \d"/g)).toHaveLength(2);
  expect(comparison.match(/<p:cxnSp>/g)).toHaveLength(2);
  expect(comparison).not.toContain("<a:tailEnd");
});

/** Every positioned shape on a slide, in EMU. */
function shapes(xml: string) {
  return Array.from(
    xml.matchAll(/<p:(sp|pic|graphicFrame|cxnSp|grpSp)>[\s\S]*?<\/p:\1>/gu),
    ([shape]) => {
      const [, x, y] = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/u.exec(shape) ?? [];
      const [, width, height] = /<a:ext cx="(-?\d+)" cy="(-?\d+)"\/>/u.exec(shape) ?? [];
      return {
        shape,
        name: /<p:cNvPr id="\d+" name="([^"]*)"/u.exec(shape)?.[1],
        placeholder: /<p:ph\b[^>]*>/u.exec(shape)?.[0],
        text: Array.from(shape.matchAll(/<a:t>([^<]*)<\/a:t>/gu), (run) => run[1]).join(""),
        x: Number(x),
        y: Number(y),
        width: Number(width),
        height: Number(height),
      };
    },
  );
}

it.each<[string, SlideVisual]>([
  ["chart", chart],
  ["table", { kind: "table", header: ["Metal", "Lanterns"], rows: [["Tin", "12"]] }],
  [
    "diagram",
    {
      kind: "diagram",
      structure: "process",
      labels: ["Gather", "Polish", "Ship"],
      links: [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    },
  ],
  ["code", { kind: "code", block: { type: "codeBlock", text: "light(lantern)" } }],
])("exports a %s without body text on one clean slide", async (_kind, visual) => {
  const slide = { ...content(visual), body: { blocks: [] } } as Slide;
  const zip = await open(deckOf(slide, content(visual)));
  expect(await zip.file("ppt/slides/slide3.xml")).toBeNull();
  const all = shapes(await read(zip, "ppt/slides/slide1.xml"));
  const positioned = all.filter(({ width }) => Number.isFinite(width));

  // No empty "Click to add text" box is left behind.
  for (const { placeholder, text } of all) if (placeholder) expect(text).not.toBe("");
  expect(all.map(({ shape }) => shape).join("")).not.toContain("Look at the slope");
  expect(all.some(({ placeholder }) => placeholder?.includes('type="body"'))).toBe(false);

  for (const { x, y, width, height } of positioned) {
    expect(Math.min(x, y, width, height)).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(12_192_000);
    expect(y + height).toBeLessThanOrEqual(6_858_000);
  }

  // The visual starts below the title and is centred on the slide.
  const [title] = positioned.filter(({ text }) => text === "Visual");
  const area = slidePresentation.layout(slide, "deep-navy")[0]!.visual!;
  const inside = positioned.filter(
    ({ y, height }) =>
      y >= area.y * 12_700 - 1 && y + height <= (area.y + area.height) * 12_700 + 1,
  );
  expect(inside.length).toBeGreaterThan(0);
  expect(title!.y + title!.height).toBeLessThanOrEqual(area.y * 12_700 + 1);
  const left = Math.min(...inside.map(({ x }) => x));
  const right = Math.max(...inside.map(({ x, width }) => x + width));
  expect(Math.abs((left + right) / 2 - 6_096_000)).toBeLessThan(200_000);

  // The slide with text beside it still has its body.
  expect(await read(zip, "ppt/slides/slide2.xml")).toContain("Look at the slope");
});

it("exports a callout with its own layout, statement and visual", async () => {
  const callout: Slide = {
    id: crypto.randomUUID(),
    title: "Key result",
    layout: "callout",
    sourceReferences: [],
    statement: "Merge sort scales better.",
    explanation,
    visual: chart,
  };
  const zip = await open(deckOf(callout));
  const xml = await read(zip, "ppt/slides/slide1.xml");
  expect(xml).toContain("Merge sort scales better.");
  expect(xml).toContain("Look at the slope");
  expect(xml).toContain("<p:graphicFrame");
  const layouts = async (file: JSZip) =>
    Promise.all(
      Object.keys(file.files)
        .filter((name) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/u.test(name))
        .map((name) => read(file, name)),
    );
  const named = (all: string[]) => all.filter((xml) => xml.includes('<p:cSld name="Callout"'));
  expect(named(await layouts(zip))).toHaveLength(1);
  // A deck without the new kinds is packaged as it was before they existed.
  const older = await open(
    deckOf(
      content({
        ...network,
        structure: "process",
        links: [0, 1, 2].map((from) => ({ from, to: from + 1 })),
      }),
    ),
  );
  expect(named(await layouts(older))).toHaveLength(0);
  expect(await read(older, "ppt/theme/theme1.xml")).not.toMatch(/3aa5d8/iu);
});

it.each([
  ["line", [1, 1.0000000000001]],
  ["bar", [1, 1.0000000000001]],
  ["line", [1e-323, 2e-323]],
  ["bar", [1e-323, 2e-323]],
  ["curve", [0, 0]],
  ["bar", [0, 0]],
  ["bar", [-1e-323, 0]],
  ["bar", [-1.7e308, 1.7e308]],
] as const)("exports a %s chart of %j with a usable axis", async (chartType, values) => {
  const visual: SlideChart = {
    ...chart,
    chartType,
    series: [{ name: "Time", values: [...values] }],
  };
  const { xml } = await chartOnSlide(await open(deckOf(content(visual))), 1);
  const number = (tag: string) => {
    const value = new RegExp(`<c:${tag} val="([^"]+)"/>`, "u").exec(xml)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  const [min, max] = [number("min"), number("max")];
  // PowerPoint only chooses the ends itself when the values are far enough apart.
  if (Math.abs(values[1] - values[0]) < 1) expect(max!).toBeGreaterThan(min!);
  expect(number("majorUnit")).toBeGreaterThan(0);
  expect(xml).not.toMatch(/NaN|Infinity/u);
});
