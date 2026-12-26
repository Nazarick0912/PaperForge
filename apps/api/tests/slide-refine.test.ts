import { randomUUID } from "node:crypto";
import {
  SourceDocumentSchema,
  type Slide,
  type SlideChart,
  type SlideDiagram,
  type SlideTable,
  type SlideVisual,
} from "@paperforge/shared";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  planRefinement,
  refineSchema,
  type SlideRefinement,
} from "../src/modules/slides/refine-request.js";
import { cycleSupported } from "../src/modules/slides/visual-grounding.js";
import type { GeminiSlideTransport } from "../src/services/ai/gemini-slide-transport.js";
import { testAuth } from "./helpers/auth.js";

const text = [
  "Colours and points. Red has 12 points. Blue has 14 points. Green has 16 points.",
  "Draft then review then publish.",
  "loop {\n  draw()\n  wait()\n}",
  "The sum is x+y.",
].join("\n\n");
type References = [{ documentId: string; segmentId: string }];
const document = SourceDocumentSchema.parse({
  id: randomUUID(),
  format: "pdf",
  fileName: "Private Colours.pdf",
  status: "ready",
  warnings: [],
  segments: [
    text,
    "Draft then review then publish. The team repeats these steps every term.",
    "The poster shows purple swatches. Purple has 30 points.",
  ].map((text) => ({ id: randomUUID(), text })),
});
const [sourceReferences, repeating, poster] = document.segments.map(({ id }) => [
  { documentId: document.id, segmentId: id },
]) as [References, References, References];

type ContentSlide = Extract<Slide, { layout: "titleAndContent" }>;
function slideWith(visual?: SlideVisual, points = ["Red has 12 points", "Blue has 14 points"]) {
  const slide: ContentSlide = {
    id: randomUUID(),
    outlineSlideId: randomUUID(),
    layout: "titleAndContent",
    title: "Colours",
    subtitle: "A comparison",
    speakerNotes: "Sensitive teacher note",
    sourceReferences,
    body: {
      blocks: [
        {
          type: "unorderedList",
          items: points.map((text) => ({ inlines: [{ type: "text", text, marks: ["bold"] }] })),
        },
      ],
    },
    boxes: { title: { x: 42, y: 25, width: 540, height: 80 } },
    ...(visual && { visual }),
  };
  return slide;
}
const table: SlideTable = {
  kind: "table",
  header: ["Colours", "Points"],
  rows: [
    ["Red", "12"],
    ["Blue", "14"],
  ],
};
const diagram: SlideDiagram = {
  kind: "diagram",
  structure: "process",
  labels: ["Draft", "review", "publish"],
  links: [
    { from: 0, to: 1 },
    { from: 1, to: 2 },
  ],
};
const cycle = { ...diagram, structure: "cycle", links: [...diagram.links, { from: 2, to: 0 }] };
const draft = ({ kind: _kind, ...rest }: Record<string, unknown>) => rest;

function setup(...answers: object[]) {
  const transport = vi.fn<GeminiSlideTransport>();
  for (const answer of answers) transport.mockResolvedValueOnce(JSON.stringify(answer));
  const app = createApp(
    parseEnv({
      NODE_ENV: "test",
      AI_PROVIDER: "gemini",
      PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
      PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED: "true",
      GEMINI_API_KEY: randomUUID(),
      PAPERFORGE_AI_USD_TO_MYR: "4.5",
      PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "20000000",
    }),
    {
      auth: testAuth(),
      slideAuthoring: {
        sources: {
          get: (id: string) =>
            id.toLowerCase() === document.id ? { document, originalFileKey: null } : undefined,
        },
        freeTier: true,
        transport,
      },
    },
  );
  const send = (
    slide: Slide | Slide[],
    refine: object | undefined,
    instructions = "Turn into a table",
  ) =>
    app.request("/api/v1/slides/generate-deck", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "X-PaperForge-Intent": "slide-authoring",
      },
      body: JSON.stringify({
        mode: "free-tier",
        sendExtractedText: true,
        selected: [slide].flat(),
        instructions,
        ...(refine && { refine, theme: "academic-clean" }),
      }),
    });
  const message = async (response: Response) =>
    ((await response.json()) as { error: { message: string } }).error.message;
  return { transport, send, message };
}
const bulletsOf = (points: string[]) => ({
  blocks: [
    { type: "unorderedList", items: points.map((t) => ({ inlines: [{ type: "text", text: t }] })) },
  ],
});

it.each([
  [{ selection: "text", action: "to-table" }, "Turn into a table"],
  [{ selection: "text", action: "custom" }, "make this a comparison table"],
])("turns bullets into a checked table with %j", async (refine, instructions) => {
  const { transport, send } = setup({
    visual: draft(table),
    points: ["Blue has 14 points, more than Red"],
  });
  const slide = slideWith();
  const response = await send(slide, refine, instructions);
  expect(response.status).toBe(200);
  // Identity, position, citations and notes survive. The points give way to a short takeaway.
  expect(await response.json()).toEqual([
    { ...slide, visual: table, body: bulletsOf(["Blue has 14 points, more than Red"]) },
  ]);
  const { contents } = transport.mock.calls[0]![0];
  expect(contents).toContain(instructions);
  expect(contents).toContain("Red has 12 points");
  expect(contents).not.toContain("Sensitive teacher note");
  expect(contents).not.toContain("Private Colours");
  expect(contents).not.toContain(document.id);
  expect(transport).toHaveBeenCalledOnce();
});

it.each([
  [{ selection: "text", action: "to-diagram" }, "Turn into a diagram"],
  [{ selection: "text", action: "custom" }, "Turn this into a process diagram, please"],
])("turns bullets into a checked diagram with %j", async (refine, instructions) => {
  const { send } = setup({ visual: draft(diagram), points: ["Review comes before publishing"] });
  const slide = slideWith(undefined, ["Draft", "Review", "Publish"]);
  expect(await (await send(slide, refine, instructions)).json()).toEqual([
    { ...slide, visual: diagram, body: bulletsOf(["Review comes before publishing"]) },
  ]);
});

it("swaps and restyles visuals without touching the slide text", async () => {
  const steps: SlideTable = {
    kind: "table",
    header: ["", "Draft"],
    rows: [["review", "publish"]],
  };
  const { send } = setup(
    { visual: draft(diagram) },
    { visual: draft(steps) },
    { visual: draft(cycle) },
    { visual: draft(cycle) },
  );
  const from = async (visual: SlideVisual, refine: object, instructions = "Change") => {
    const slide = { ...slideWith(visual), sourceReferences: repeating };
    const response = await send(slide, { selection: "visual", ...refine }, instructions);
    expect(response.status).toBe(200);
    const [next] = (await response.json()) as ContentSlide[];
    expect({ ...next, visual }).toEqual(slide);
    return next!.visual;
  };
  expect(await from({ ...table, header: ["Team", "Steps"] }, { action: "to-diagram" })).toEqual(
    diagram,
  );
  expect(await from(diagram, { action: "to-table" })).toEqual(steps);
  expect(await from(diagram, { action: "diagram-style", diagramStructure: "cycle" })).toEqual(
    cycle,
  );
  expect(await from(diagram, {}, "change this to a cycle")).toEqual(cycle);
});

it("keeps, fills or replaces the empty body of a slide its visual leads", async () => {
  const led = (visual?: SlideVisual) => ({ ...slideWith(visual), body: { blocks: [] } });
  const row = {
    id: 1,
    section: "Colours",
    title: "Colour points",
    layout: "titleAndContent",
    refs: [1],
  };
  const { send } = setup(
    { slides: [{ ...row, points: [] }] },
    { slides: [{ ...row, points: ["Blue has 14 points"] }] },
    { points: ["Red has 12 points"] },
  );
  const first = async (response: Response) => {
    expect(response.status).toBe(200);
    return ((await response.json()) as ContentSlide[])[0]!;
  };
  expect(await first(await send(led(table), undefined, "Shorten the title"))).toMatchObject({
    title: "Colour points",
    body: { blocks: [] },
    visual: table,
  });
  expect(await first(await send(led(table), undefined, "Add one point"))).toMatchObject({
    body: bulletsOf(["Blue has 14 points"]),
    visual: table,
  });
  const text = await first(
    await send(led(table), { selection: "visual", action: "to-text" }, "Bullet points"),
  );
  expect(text).not.toHaveProperty("visual");
  expect(text.body).toEqual(bulletsOf(["Red has 12 points"]));
});

it("refuses to empty the body of a slide without a visual", async () => {
  const row = { id: 1, section: "Colours", title: "Colours", layout: "titleAndContent", refs: [1] };
  const { send, transport } = setup();
  transport.mockResolvedValue(JSON.stringify({ slides: [{ ...row, points: [] }] }));
  expect((await send(slideWith(), undefined, "Shorten it")).status).toBe(502);
  // A slide that is already empty never reaches the provider.
  transport.mockClear();
  const bare = { ...slideWith(), body: { blocks: [] } };
  expect((await send(bare, undefined, "Shorten it")).status).toBe(400);
  expect(transport).not.toHaveBeenCalled();
});

it("adds the points of a removed visual below the existing text", async () => {
  const { send } = setup({ points: ["Red has 12 points", "Blue leads with 14 points"] });
  const slide = slideWith(table);
  slide.boxes!.visual = { x: 135, y: 180, width: 640, height: 270 };
  const response = await send(slide, { selection: "visual", action: "to-text" }, "Bullet points");
  const [next] = (await response.json()) as ContentSlide[];
  expect(next).not.toHaveProperty("visual");
  expect(next!.boxes).toEqual({ title: slide.boxes!.title });
  expect(next!.sourceReferences).toEqual(sourceReferences);
  expect(next!.body.blocks).toMatchObject([
    {
      items: [
        { inlines: [{ text: "Red has 12 points", marks: ["bold"] }] },
        { inlines: [{ text: "Blue has 14 points", marks: ["bold"] }] },
        { inlines: [{ text: "Blue leads with 14 points" }] },
      ],
    },
  ]);
});

it("simplifies a visual only when it gets shorter, and code only to an exact excerpt", async () => {
  const code: SlideVisual = {
    kind: "code",
    block: { type: "codeBlock", text: "loop {\n  draw()\n  wait()\n}" },
  };
  const simplify = { selection: "visual", action: "simplify-visual" };
  const { send, message } = setup(
    { visual: { header: ["Colours", "Points"], rows: [["Red", "12"]] } },
    { visual: draft(table) },
    { visual: draft(table) },
    { visual: { code: "  draw()\n  wait()" } },
    { visual: { code: "loop { draw() }" } },
    { visual: { code: "loop { draw() }" } },
  );
  expect(await (await send(slideWith(table), simplify)).json()).toMatchObject([
    { visual: { rows: [["Red", "12"]] } },
  ]);
  expect(await message(await send(slideWith(table), simplify, "Again"))).toContain(
    "Couldn't simplify this visual because",
  );
  expect(await (await send(slideWith(code), simplify)).json()).toMatchObject([
    { visual: { block: { text: "  draw()\n  wait()" } } },
  ]);
  const rewritten = await send(slideWith(code), simplify, "Again");
  expect(rewritten.status).toBe(422);
  expect(await message(rewritten)).toContain("no matching code");
});

it.each<[string, SlideVisual | undefined, object, object, string]>([
  [
    "an invented number",
    undefined,
    { action: "to-table", selection: "text" },
    { visual: draft({ ...table, rows: [["Red", "99"]] }), points: ["Compare the colours"] },
    "numbers the cited source doesn't support",
  ],
  [
    "an invented number in the points",
    undefined,
    { action: "to-table", selection: "text" },
    { visual: draft(table), points: ["Red has 99 points"] },
    "numbers the cited source doesn't support",
  ],
  [
    "a value from another row",
    undefined,
    { action: "to-table", selection: "text" },
    { visual: draft({ ...table, rows: [["Red", "14"]] }), points: ["Compare the colours"] },
    "some cells weren't supported",
  ],
  [
    "reversed links",
    table,
    { action: "to-diagram", selection: "visual" },
    { visual: { ...draft(diagram), labels: ["publish", "review", "Draft"] } },
    "the links weren't supported by the cited source",
  ],
  [
    "a cycle the source doesn't describe",
    diagram,
    { action: "diagram-style", diagramStructure: "cycle", selection: "visual" },
    { visual: draft(cycle) },
    "the cited source doesn't describe a repeating cycle",
  ],
  [
    "a visual the model declined",
    undefined,
    { action: "to-table", selection: "text" },
    { points: ["Compare the colours"] },
    "enough matching items to compare",
  ],
  [
    "the wrong structure",
    diagram,
    { action: "diagram-style", diagramStructure: "cycle", selection: "visual" },
    { visual: draft(diagram) },
    "steps that repeat in a clear order",
  ],
])("explains %s and returns no slide", async (_name, visual, refine, answer, reason) => {
  const { transport, send, message } = setup(answer, answer);
  const response = await send(slideWith(visual), refine);
  expect(response.status).toBe(422);
  const explanation = await message(response);
  expect(explanation).toContain(reason);
  expect(explanation).toContain("The slide wasn't changed.");
  // The one correction says what was wrong.
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls[1]![0].systemInstruction).toContain(reason);
});

it("uses a corrected answer and reuses it when the same change is asked for again", async () => {
  const good = { visual: draft(table), points: ["Compare the colours"] };
  const { transport, send } = setup({ ...good, points: ["Red has 99 points"] }, good);
  const slide = slideWith();
  const refine = { selection: "text", action: "to-table" };
  for (let i = 0; i < 2; i++) expect((await send(slide, refine)).status).toBe(200);
  expect(transport).toHaveBeenCalledTimes(2);
});

it("keeps a visual box that still fits and drops only that box when it does not", async () => {
  const { send } = setup({ visual: draft(diagram) }, { visual: draft(diagram) });
  const slide = slideWith(table);
  const { title } = slide.boxes!;
  const change = async (visual: NonNullable<Slide["boxes"]>["visual"]) => {
    slide.boxes = { title, visual };
    // Different wording avoids the cached first answer.
    const instructions = "Into a diagram " + visual!.width;
    const response = await send(slide, { selection: "visual", action: "to-diagram" }, instructions);
    expect(response.status).toBe(200);
    return ((await response.json()) as Slide[])[0]!.boxes;
  };
  const large = { x: 60, y: 180, width: 800, height: 280 };
  expect(await change(large)).toEqual({ title, visual: large });
  expect(await change({ x: 60, y: 180, width: 160, height: 135 })).toEqual({ title });
});

it("keeps the visual on a plain rewrite, typed or preset, with or without refine", async () => {
  const row = {
    id: 1,
    section: "Colours",
    title: "Colours",
    layout: "titleAndContent",
    points: ["Red has 12", "Blue has 14"],
    refs: [1],
  };
  const { transport, send } = setup(...Array(5).fill({ slides: [row] }));
  const slide = slideWith(table);
  const requests = [
    [undefined, "Shorten"],
    [{ selection: "text", action: "rewrite" }, "Turn into a table"],
    [{ selection: "text" }, "make this more concise and explain the table"],
    [{ selection: "text" }, "Rewrite the paragraph about the table as a list"],
    [{ selection: "text" }, "Shorten the table description"],
  ] as const;
  for (const [refine, instructions] of requests) {
    const response = await send(slide, refine, instructions);
    expect(await response.json()).toEqual([
      { ...slide, body: bulletsOf(["Red has 12", "Blue has 14"]) },
    ]);
  }
  for (const [request] of transport.mock.calls) expect(request.operation).toBe("revision");
});

it("rejects malformed refinements and changes a slide cannot hold before calling the AI", async () => {
  const { transport, send, message } = setup();
  for (const refine of [
    { selection: "figure" },
    { selection: "text", action: "simplify-visual" },
    { selection: "visual", action: "rewrite" },
    { selection: "visual", action: "diagram-style" },
    { selection: "text", action: "to-table", diagramStructure: "cycle" },
    { selection: "text", extra: true },
  ])
    expect((await send(slideWith(table), refine)).status).toBe(400);
  expect((await send([slideWith(), slideWith()], { selection: "text" })).status).toBe(400);
  const title: Slide = { id: randomUUID(), layout: "title", title: "Colours", sourceReferences };
  const layout = await send(title, { selection: "text", action: "to-table" });
  expect(layout.status).toBe(422);
  expect(await message(layout)).toContain("This layout can't hold a visual");
  const gone = await send(slideWith(), { selection: "visual", action: "to-table" });
  expect(await message(gone)).toContain("no longer has a visual");
  expect(transport).not.toHaveBeenCalled();
});

const figure: SlideVisual = {
  kind: "figure",
  assetId: randomUUID(),
  citation: sourceReferences[0],
  altText: "Colour grid",
};
function plan(
  instructions: string,
  visual?: SlideVisual,
  selection: SlideRefinement["selection"] = "text",
) {
  return planRefinement(slideWith(visual), refineSchema.parse({ selection }), instructions);
}

it.each([
  ["make this a comparison table", "table"],
  ["Turn the points into a table with colours and points", "table"],
  ["convert to table", "table"],
  ["Comparison table", "table"],
  ["Use a table instead of bullet points", "table"],
  ["Show the steps as a flow chart", "diagram", "process"],
  ["turn this into a hierarchy", "diagram", "hierarchy"],
  ["Draw an org chart", "diagram", "hierarchy"],
  ["Could you make it a cycle?", "diagram", "cycle"],
  ["add a diagram", "diagram"],
  ["Turn this into an equation", "maths"],
  ["Turn this into a timeline", "diagram", "timeline"],
  ["Draw a network graph", "diagram", "network"],
  ["Show this as a comparison diagram", "diagram", "comparison"],
  ["Turn this into a chart", "chart"],
  ["Plot these as a bar chart", "chart", undefined, "bar"],
  ["Turn the points into a line graph", "chart", undefined, "line"],
  ["Show this as a smooth curve", "chart", undefined, "curve"],
])("reads %j on text as a %s", (instructions, to, structure = undefined, chartType = undefined) => {
  expect(plan(instructions)).toEqual({ from: "text", to, structure, chartType });
});

it.each<
  [string, string, SlideDiagram["structure"] | undefined, SlideChart["chartType"] | undefined]
>([
  // Different structures or chart types stay open, so the model picks the one the source supports.
  ["Convert this table to a comparison or process diagram.", "diagram", undefined, undefined],
  ["Convert this to a comparison or flow diagram", "diagram", undefined, undefined],
  [
    "Keep the labels short. A comparison or process diagram, please.",
    "diagram",
    undefined,
    undefined,
  ],
  [
    "Keep the labels short, a comparison or process diagram, please.",
    "diagram",
    undefined,
    undefined,
  ],
  [
    "Keep the labels short; comparison or process diagram, please.",
    "diagram",
    undefined,
    undefined,
  ],
  ["Avoid charts or diagrams. A table or chart, please.", "table", undefined, undefined],
  ["Change this to a process or timeline diagram", "diagram", undefined, undefined],
  ["Show this as a comparison diagram or a process diagram", "diagram", undefined, undefined],
  ["Make this a diagram or flowchart", "diagram", undefined, undefined],
  ["Make this a cycle or network", "diagram", undefined, undefined],
  ["Convert this to a process or comparison", "diagram", undefined, undefined],
  ["Turn this into a comparison, process or timeline diagram", "diagram", undefined, undefined],
  ["Turn this into a comparison, process, or timeline diagram", "diagram", undefined, undefined],
  ["Turn this into a bar or line chart", "chart", undefined, undefined],
  ["Turn this into a bar chart or a line chart", "chart", undefined, undefined],
  ["Turn this into a bar, line, or curve chart", "chart", undefined, undefined],
  ["Bar or line chart", "chart", undefined, undefined],
  // Options that agree keep the structure or type they share.
  ["Turn this into a process or flow chart", "diagram", "process", undefined],
  ["Show this as a simple or clean flow chart", "diagram", "process", undefined],
  ["Show this as a horizontal or vertical bar chart", "chart", undefined, "bar"],
  ["Show this as a simple or clean diagram", "diagram", undefined, undefined],
  // The first kind that Refine can make wins over a different one.
  ["Convert this to a table or chart", "table", undefined, undefined],
  ["Turn this into either a line chart or a table", "chart", undefined, "line"],
  ["Convert this to a process or table", "diagram", "process", undefined],
  ["Turn this into a pie or bar chart", "chart", undefined, "bar"],
  ["Turn this into a histogram or table", "table", undefined, undefined],
  // What a request rules out is not an option.
  ["Make this a bar chart instead of a line or curve chart", "chart", undefined, "bar"],
  ["Use a table rather than a comparison or process diagram", "table", undefined, undefined],
  ["Make this a diagram, not a table or chart", "diagram", undefined, undefined],
  ["Make this a diagram without long labels", "diagram", undefined, undefined],
])("reads the options in %j as a %s", (instructions, to, structure, chartType) => {
  const expected = { to, structure, chartType };
  expect(plan(instructions)).toEqual({ from: "text", ...expected });
  expect(plan(instructions, table, "visual")).toEqual({ from: "visual", ...expected });
});

it.each([", ", " or "])("quickly reads repeated terms joined by %j", (separator) => {
  const instructions = Array(200).fill("cycle").join(separator);
  const slide = slideWith();
  const refine = refineSchema.parse({ selection: "text" });
  // Measure list parsing after V8 compiles the request patterns.
  for (let i = 0; i < 3; i++) planRefinement(slide, refine, "A cycle, process or timeline diagram");
  const start = performance.now();
  const result = planRefinement(slide, refine, instructions);
  const elapsed = performance.now() - start;
  expect(result).toBeUndefined();
  expect(elapsed).toBeLessThan(50);
});

it.each([
  "Don't use charts or diagrams",
  "Avoid charts or diagrams",
  "Never use charts or diagrams",
  "Do not use charts or diagrams",
  "Do not use charts, tables, or diagrams",
  "Without charts or diagrams",
  "Avoid jargon, tables or charts",
  "Avoid these visuals:\ncharts or diagrams",
  "Shorten titles, charts or diagrams",
])("keeps the selected format for %j", (instructions) => {
  expect(plan(instructions)).toBeUndefined();
  expect(plan(instructions, table, "visual")).toEqual({
    from: "visual",
    to: "table",
    structure: undefined,
    simplify: false,
  });
});

it("replaces a selected table with either diagram the request offers", async () => {
  const { transport, send } = setup({ visual: draft(diagram) });
  const slide = slideWith(table);
  const response = await send(
    slide,
    { selection: "visual" },
    "Convert this table to a comparison or process diagram. Use a few short labels grounded in the cited source.",
  );
  expect(await response.json()).toEqual([{ ...slide, visual: diagram }]);
  const { systemInstruction } = transport.mock.calls[0]![0];
  expect(systemInstruction).toContain("The requested kind is diagram.");
  expect(systemInstruction).not.toContain("Use structure");
});

const chart: SlideChart = {
  kind: "chart",
  chartType: "bar",
  title: "Colours and points",
  yLabel: "Points",
  categories: ["Red", "Blue", "Green"],
  series: [{ name: "Points", values: [12, 14, 16] }],
};

it.each([
  [slideWith(), { selection: "text", action: "to-chart" }, "Turn into a chart"],
  [slideWith(table), { selection: "visual", action: "to-chart" }, "Turn into a chart"],
  [slideWith(table), { selection: "visual" }, "turn the table into a line chart"],
])("plots text and tables as a checked chart", async (slide, refine, instructions) => {
  const { transport, send } = setup({ visual: draft(chart), points: ["Green has 16 points"] });
  const response = await send(slide, refine, instructions);
  expect(response.status).toBe(200);
  const [next] = (await response.json()) as ContentSlide[];
  expect(next!.visual).toEqual({
    ...chart,
    chartType: instructions.includes("line") ? "line" : "bar",
  });
  expect(next!.body).toEqual(slide.visual ? slide.body : bulletsOf(["Green has 16 points"]));
  expect(transport).toHaveBeenCalledOnce();
});

it("refuses a chart whose values belong to other categories", async () => {
  const swapped = { ...chart, series: [{ name: "Points", values: [14, 12, 16] }] };
  const answer = { visual: draft(swapped), points: ["Compare the colours"] };
  const { send, message } = setup(answer, answer);
  const response = await send(slideWith(), { selection: "text", action: "to-chart" });
  expect(response.status).toBe(422);
  expect(await message(response)).toContain("numbers the cited source doesn't support");
});

it("restyles a diagram as a timeline only when the source gives the order", async () => {
  const timeline = { ...diagram, structure: "timeline" };
  const { send } = setup({ visual: draft(timeline) });
  const refine = {
    selection: "visual",
    action: "diagram-style",
    diagramStructure: "timeline",
  };
  expect(await (await send(slideWith(diagram), refine)).json()).toMatchObject([
    { visual: timeline },
  ]);
  const network = {
    ...diagram,
    structure: "network",
    links: [...diagram.links, { from: 2, to: 0 }],
  };
  const rejected = setup({ visual: draft(network) }, { visual: draft(network) });
  const response = await rejected.send(slideWith(diagram), {
    ...refine,
    diagramStructure: "network",
  });
  expect(response.status).toBe(422);
  expect(await rejected.message(response)).toContain("the links weren't supported");
});

it("gives a callout a visual and keeps its statement", async () => {
  const { send, message } = setup({ visual: draft(chart), points: ["Green has 16 points"] });
  const { body, boxes: _boxes, ...rest } = slideWith();
  const callout: Slide = {
    ...rest,
    layout: "callout",
    statement: "Green has the most points",
    explanation: body,
  };
  const refine = { selection: "text", action: "to-chart" };
  expect(await (await send(callout, refine)).json()).toEqual([
    { ...callout, visual: chart, explanation: bulletsOf(["Green has 16 points"]) },
  ]);
  const columns: Slide = {
    ...rest,
    layout: "twoColumn",
    leftColumn: { content: body },
    rightColumn: { content: body },
  };
  const refused = await send(columns, refine);
  expect(refused.status).toBe(422);
  expect(await message(refused)).toContain("between two columns and a visual");
});

it.each([
  "make this more concise",
  "Make the text about the table shorter",
  "Add an example about a table",
  "Add units to the table",
  "Don't turn this into a table, just shorten it",
  "Rewrite this without a diagram",
  "Turn this into bullet points",
  "Describe the process in a simpler way",
  "Make this a process step students can follow",
  "Change this to a table caption",
  "Explain the diagram",
  "Give a process for solving it",
  "Change the wording to describe process better",
  "Change the points to show table values",
  "Do not make this a table",
  "Rewrite the paragraph about the table as a list",
  "Shorten the table description",
  "Shorten the table",
  "Simplify this table",
  "Make the visual simpler",
  "Turn the table into bullets",
  "Keep the text or explain the table",
  "Don't make a chart or diagram",
  "Don't turn this into a bar or line chart",
  "Don't use a chart, table or diagram",
  "Avoid jargon, tables or charts",
  "Rewrite this without a comparison or process diagram",
  "Use short sentences instead of a table or chart",
  "Add an example about a table or chart",
  "Change this to a shorter sentence or remove table",
  "Change this to a shorter version or explain the diagram",
  "Give a simple or short process for solving it",
  "Make this a process or step students can follow",
  "Make this a line or paragraph",
  "Change this to a table caption or chart title",
  "Turn this into bullet points or a short paragraph",
])("leaves visuals alone for %j", (instructions) => {
  expect(plan(instructions)).toBeUndefined();
  expect(plan(instructions, table)).toBeUndefined();
});

it.each([
  "Rewrite the wording around the table as a process",
  "Explain the table as a process",
  "Rewrite the paragraph about the table as a diagram",
])("rewrites the text for %j when the slide already has a table", (instructions) => {
  expect(plan(instructions, table)).toBeUndefined();
});

it("works on the visual when it is selected or named", () => {
  const visual = { from: "visual" };
  expect(plan("turn this diagram into a table", diagram)).toMatchObject({ ...visual, to: "table" });
  expect(plan("change this to a cycle", diagram)).toMatchObject({
    ...visual,
    to: "diagram",
    structure: "cycle",
  });
  expect(plan("turn my process diagram into a table", diagram)).toMatchObject(visual);
  expect(plan("Simplify this visual", table, "visual")).toMatchObject({
    ...visual,
    to: "table",
    simplify: true,
  });
  expect(plan("turn the table into bullets", table, "visual")).toEqual({ ...visual, to: "text" });
  expect(plan("Remove the last row", table, "visual")).toMatchObject({ ...visual, to: "table" });
  expect(plan("back to bullet points", diagram, "visual")).toEqual({ ...visual, to: "text" });
  expect(plan("make this a table", figure, "visual")).toMatchObject({ ...visual, to: "table" });
});

it("says why a request can't be done", () => {
  expect(() => plan("Turn this into a pie chart")).toThrow("Refine can't make pie charts yet");
  expect(() => plan("Turn this into a pie or radar chart")).toThrow("can't make pie charts yet");
  expect(() => plan("Show this as a histogram")).toThrow("Refine can't make histograms yet");
  expect(() => plan("Make it brighter", figure, "visual")).toThrow("comes from your source");
  expect(() => plan("Add a table", diagram)).toThrow("already has a diagram");
});

it("never reuses a table that only another slide's column names supported", async () => {
  const fatal = { ...table, header: ["Colours", "Fatalities"] };
  const answer = { visual: draft(fatal), points: ["Compare the colours"] };
  const { transport, send, message } = setup(...Array(5).fill(answer));
  const convert = async (visual?: SlideVisual) =>
    send(slideWith(visual), { selection: "text", action: "to-table" });
  // The header is on the first slide's table, but text conversions don't start from that table.
  for (const visual of [fatal, undefined]) {
    const response = await convert(visual);
    expect(response.status).toBe(422);
    expect(await message(response)).toContain("some cells weren't supported");
  }
  expect(transport).toHaveBeenCalledTimes(4);
  // Revising the table itself can keep its own column names.
  const revised = await send(
    slideWith({ ...fatal, rows: [["Red", "12"]] }),
    { selection: "visual" },
    "Add blue",
  );
  expect(revised.status).toBe(200);
});

it("asks again when only the visual on the slide differs", async () => {
  const answer = { visual: draft(table), points: ["Compare the colours"] };
  const { transport, send } = setup(answer, answer);
  for (const visual of [diagram, undefined, diagram])
    expect((await send(slideWith(visual), { selection: "text", action: "to-table" })).status).toBe(
      200,
    );
  expect(transport).toHaveBeenCalledTimes(2);
});

it("keeps a diagram that is already a cycle editable", async () => {
  const { send } = setup({ visual: draft(cycle) });
  const labels = ["Draft", "review", "publish"];
  const before = { ...cycle, labels: ["Draft it", ...labels.slice(1)] } as SlideDiagram;
  const response = await send(slideWith(before), { selection: "visual" }, "Shorten the first step");
  expect(await response.json()).toMatchObject([{ visual: cycle }]);
});

it.each([
  ["Draft → review → publish → Draft", true],
  ["Draft then review then publish then draft again.", true],
  ["The editing cycle\nDraft, review, publish.", true],
  ["1. Draft\n2. Review\n3. Publish\nThen return to the draft.", true],
  ["Draft → review → publish.", false],
  ["Draft → review → publish.\nDraft → review → publish.", false],
  ["Draft then review then publish. This process does not repeat.", false],
  ["Draft then review then publish.\nloop {\n  draw()\n}", false],
  [
    "Draft then review then publish. Copies go out. Readers reply. Staff file them. The water cycle is next.",
    false,
  ],
])("reads %j as repeating: %s", (source, repeats) => {
  expect(cycleSupported(cycle as SlideDiagram, source)).toBe(repeats);
});

it("drops the reference a replaced figure had added, unless the new content needs it", async () => {
  const added = [...sourceReferences, ...poster];
  const figure = (citationAdded?: true): SlideVisual => ({
    kind: "figure",
    assetId: randomUUID(),
    citation: poster[0],
    altText: "Purple swatches",
    ...(citationAdded && { citationAdded }),
  });
  const purple = { ...table, rows: [...table.rows, ["Purple", "30"]] };
  const { send } = setup(
    { visual: draft(table) },
    { visual: draft(table), points: ["Compare the colours"] },
    { points: ["Red has 12 points"] },
    { visual: draft(purple) },
    { points: ["Look for the swatches"] },
    { visual: draft(table) },
  );
  const toTable = { selection: "visual", action: "to-table" };
  const toText = { selection: "visual", action: "to-text" };
  async function references(refine: object, visual: SlideVisual, instructions?: string) {
    const slide = { ...slideWith(visual), sourceReferences: added };
    const response = await send(slide, refine, instructions);
    expect(response.status).toBe(200);
    return ((await response.json()) as Slide[])[0]!.sourceReferences;
  }
  const obsolete = figure(true);
  expect(await references(toTable, obsolete)).toEqual(sourceReferences);
  // The repeated request comes from the cache and drops it too.
  expect(await references(toTable, obsolete)).toEqual(sourceReferences);
  const fromText = { selection: "text", action: "to-table" };
  expect(await references(fromText, figure(true))).toEqual(sourceReferences);
  expect(await references(toText, figure(true))).toEqual(sourceReferences);
  expect(await references(toTable, figure(true), "Add purple")).toEqual(added);
  expect(await references(toText, figure(true), "Describe it")).toEqual(added);
  // The slide cited this segment before the figure was chosen.
  expect(await references(toTable, figure())).toEqual(added);
});
