import type { Slide, SlideContent, SlideDiagram, SlideVisual } from "@paperforge/shared";
import { expect, it } from "vitest";
import { refineMenu, type RefineSelection } from "./refineOptions";

function list(lines: string[], type: "unorderedList" | "orderedList" = "unorderedList") {
  return {
    blocks: [{ type, items: lines.map((text) => ({ inlines: [{ type: "text", text }] })) }],
  } as SlideContent;
}
function offered(body: SlideContent, visual?: SlideVisual, selection: RefineSelection = "text") {
  const slide: Slide = {
    id: "slide",
    title: "Colours",
    layout: "titleAndContent",
    body,
    sourceReferences: [],
    ...(visual && { visual }),
  };
  const { groups, ...menu } = refineMenu(slide, selection);
  return { ...menu, labels: groups.flatMap((g) => g.choices.map((c) => c.label)) };
}
const points = list(["Red has 12", "Blue has 14"]);
const diagram = (structure: SlideDiagram["structure"], labels = ["A", "B", "C"]): SlideVisual => ({
  kind: "diagram",
  structure,
  labels,
  links: [{ from: 0, to: 1 }],
});

it("offers only conversions that the slide text can support", () => {
  expect(offered(points).labels).toEqual(["Turn into a table", "Turn into a chart"]);
  expect(offered(list(["Draft", "Review"], "orderedList")).labels).toEqual([
    "Turn into a table",
    "Turn into a diagram",
  ]);
  expect(offered(list(["Draft then review then publish"])).labels).toEqual(["Turn into a diagram"]);
  expect(offered(list(["Colours vary"])).labels).toEqual([]);
  expect(offered(list(["Trials began in 1998", "The method was adopted in 2004"])).labels).toEqual([
    "Turn into a table",
    "Turn into a chart",
    "Turn into a timeline",
  ]);
  expect(offered(list(["Node A connects to node B"])).labels).toEqual(["Turn into a network"]);
  expect(offered(list(["A queue holds nodes, whereas a stack holds a path"])).labels).toContain(
    "Turn into a comparison",
  );
});

it("points at the visual instead of replacing it when the text is selected", () => {
  expect(offered(points, diagram("process"))).toEqual({
    subject: "slide text",
    wording: true,
    labels: [],
    note: "Select the diagram on the slide to change it.",
  });
});

it.each<[string, SlideVisual, string[]]>([
  [
    "table",
    {
      kind: "table",
      header: ["Step", "Task"],
      rows: [
        ["One", "Draft"],
        ["Two", "Review"],
      ],
    },
    ["Diagram", "Bullet points", "Simplify"],
  ],
  ["table", { kind: "table", header: ["Step", "Task"], rows: [["", ""]] }, []],
  [
    "table",
    {
      kind: "table",
      header: ["Colour", "Count"],
      rows: [
        ["Red", "12"],
        ["Blue", "about 14"],
      ],
    },
    ["Diagram", "Bullet points", "Simplify"],
  ],
  [
    "table",
    {
      kind: "table",
      header: ["Colour", "Count"],
      rows: [
        ["Red", "12"],
        ["Blue", "~14"],
      ],
    },
    ["Chart", "Diagram", "Bullet points", "Simplify"],
  ],
  [
    "chart",
    {
      kind: "chart",
      chartType: "bar",
      categories: ["Red", "Blue", "Green"],
      series: [{ name: "Count", values: [12, 14, 9] }],
    },
    ["Table", "Bullet points", "Simplify"],
  ],
  [
    "diagram",
    diagram("process"),
    ["Table", "Bullet points", "Hierarchy", "Cycle", "Network", "Timeline", "Simplify"],
  ],
  [
    "diagram",
    diagram("cycle"),
    ["Table", "Bullet points", "Process", "Hierarchy", "Network", "Simplify"],
  ],
  [
    "diagram",
    diagram("network", ["A", "B", "C", "D"]),
    ["Table", "Bullet points", "Process", "Hierarchy", "Cycle", "Comparison", "Simplify"],
  ],
  ["diagram", diagram("process", ["A", "B"]), ["Bullet points", "Hierarchy", "Timeline"]],
  [
    "code",
    { kind: "code", block: { type: "codeBlock", text: "a()\nb()" } },
    ["Bullet points", "Simplify"],
  ],
  ["formula", { kind: "maths", block: { type: "blockMath", latex: "x" } }, ["Bullet points"]],
])("offers no wording options for a selected %s", (subject, visual, labels) => {
  expect(offered(points, visual, "visual")).toEqual({ subject, wording: false, labels });
});

it("explains why a source figure has no options", () => {
  const segmentId = crypto.randomUUID();
  const figure: SlideVisual = {
    kind: "figure",
    assetId: segmentId,
    altText: "Grid",
    citation: { documentId: segmentId, segmentId },
  };
  expect(offered(points, figure, "visual")).toMatchObject({
    wording: false,
    labels: [],
    note: expect.stringContaining("comes from your source"),
  });
});

it("offers bullet points only where the server can place them", () => {
  const visuals: SlideVisual[] = [
    {
      kind: "chart",
      chartType: "bar",
      categories: ["Red", "Blue", "Green"],
      series: [{ name: "Count", values: [12, 14, 9] }],
    },
    diagram("process"),
    { kind: "table", header: ["Step", "Task"], rows: [["One", "Draft"]] },
    { kind: "maths", block: { type: "blockMath", latex: "x" } },
  ];
  const base = { id: "slide", title: "Colours", sourceReferences: [] };
  const column = { content: points };
  for (const visual of visuals) {
    const actions = (slide: Slide) =>
      refineMenu(slide, "visual").groups.flatMap((g) => g.choices.map((c) => c.refine?.action));
    const columns = { layout: "twoColumn", leftColumn: column, rightColumn: column } as const;
    expect(actions({ ...base, ...columns, visual })).not.toContain("to-text");
    expect(actions({ ...base, layout: "titleAndContent", body: points, visual })).toContain("to-text"); // prettier-ignore
    expect(actions({ ...base, layout: "callout", statement: "Red", visual })).toContain("to-text");
  }
});
