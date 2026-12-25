import { randomUUID } from "node:crypto";
import {
  SlideDiagramSchema,
  SourceDocumentSchema,
  projectSourceSegmentText,
  type Slide,
  type SlideDeck,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import JSZip from "jszip";
import { createCompatibleSlideGeneration } from "../../src/modules/slides/compatible-generation.js";
import { exportSlideDeck } from "../../src/modules/slides/pptx-export.js";
import { resolveInstructionalContext } from "../../src/services/ai/evidence.js";
import { createSlideGeneration } from "../../src/services/ai/slide-generation.js";

/**
 * Five invented sources and a scripted author, so two versions of the generator can be compared
 * without a live model. For each topic the author picks the first visual that the version offers.
 * It makes the same mistakes for both, and repeats them when asked for a correction.
 */
type Link = [from: number, to: number, label?: string];
interface Way {
  kind: "chart" | "table" | "diagram" | "code" | "maths";
  draft: Record<string, unknown>;
  /** What the author writes instead, in its first answer and in the correction. */
  mistake?: Record<string, unknown>;
}
interface Topic {
  title: string;
  summary: string;
  text: string;
  /** A table that follows the text, with its header row first. */
  grid?: string[][];
  points: string[];
  statement?: string;
  /** Best first. */
  ways?: Way[];
}
export interface BenchmarkSource {
  name: string;
  topics: Topic[];
}

const table = (header: string[], ...rows: string[][]): Way => ({
  kind: "table",
  draft: { header, rows },
});
const chart = (
  chartType: string,
  categories: string[],
  series: Record<string, number[]>,
  labels: Record<string, unknown> = {},
): Way => ({
  kind: "chart",
  draft: {
    chartType,
    categories,
    series: Object.entries(series).map(([name, values]) => ({ name, values })),
    ...labels,
  },
});
const diagram = (structure: string, labels: string[], links: Link[], directed = true): Way => ({
  kind: "diagram",
  draft: {
    structure,
    labels,
    links: links.map(([from, to, label]) => ({ from, to, ...(label && { label }) })),
    ...(!directed && { directed }),
  },
});
const chain = (labels: string[]): Link[] => labels.slice(1).map((_, i) => [i, i + 1]);
const wrong = (way: Way, mistake: Way): Way => ({ ...way, mistake: mistake.draft });

const towns = ["Ashby", "Brill", "Corden", "Dunmere"];
const events = [
  "1998: first field trial",
  "2004: national seed register",
  "2011: open growth database",
  "2019: remote soil sensors",
];
const reviews = [
  "1987: independent committee reviews",
  "1994: standard laboratory protocol",
  "2002: shared measurement archive",
  "2008: annual accuracy audit",
  "2013: public error reporting",
  "2017: automatic calibration log",
  "2021: open review of methods",
];
const steps = ["read the sample", "remove the outliers", "scale the values", "fit the model"];
const wash = ["rinse the filter", "dry the filter", "weigh the filter"];

export const benchmarkSources: BenchmarkSource[] = [
  {
    name: "Measurements and growth",
    topics: [
      {
        title: "Height under two light levels",
        summary: "Full sun widened the gap in height as the days passed.",
        text: "Seedling height was recorded every three days.",
        grid: [
          ["Day", "Shade (mm)", "Full sun (mm)"],
          ["3", "4", "6"],
          ["6", "9", "15"],
          ["9", "14", "27"],
          ["12", "18", "41"],
        ],
        points: ["Both groups kept growing", "The gap in height widened"],
        ways: [
          chart(
            "line",
            ["3", "6", "9", "12"],
            { Shade: [4, 9, 14, 18], "Full sun": [6, 15, 27, 41] },
            { xLabel: "Day", yLabel: "Height (mm)" },
          ),
          table(
            ["Day", "Shade (mm)", "Full sun (mm)"],
            ["3", "4", "6"],
            ["6", "9", "15"],
            ["9", "14", "27"],
            ["12", "18", "41"],
          ),
        ],
      },
      {
        title: "Germination by temperature",
        summary: "Germination peaked at the middle temperature.",
        text: "Germination rate by temperature\n- 10 °C: 42%\n- 20 °C: 88%\n- 30 °C: 61%",
        points: ["Germination peaked at 20 °C", "Warmer was not always better"],
        ways: [
          chart(
            "bar",
            ["10 °C", "20 °C", "30 °C"],
            { "Germination rate": [42, 88, 61] },
            { xLabel: "Temperature", yLabel: "Germination rate (%)" },
          ),
          table(
            ["Temperature", "Germination rate"],
            ["10 °C", "42%"],
            ["20 °C", "88%"],
            ["30 °C", "61%"],
          ),
        ],
      },
      {
        title: "Dry mass at harvest",
        summary: "Compost gave the heaviest plants.",
        text: "Plants were dried and weighed at harvest.",
        grid: [
          ["Soil", "Dry mass (g)"],
          ["Sand", "1.6"],
          ["Loam", "2.4"],
          ["Compost", "3.1"],
        ],
        points: ["Compost gave the most dry mass", "Sand gave the least"],
        ways: [
          wrong(
            chart(
              "bar",
              ["Sand", "Loam", "Compost"],
              { "Dry mass": [1.6, 2.4, 3.1] },
              { yLabel: "Dry mass (g)" },
            ),
            chart(
              "bar",
              ["Sand", "Loam", "Compost"],
              { "Dry mass": [1.6, 2.9, 3.1] },
              { yLabel: "Dry mass (g)" },
            ),
          ),
          table(["Soil", "Dry mass (g)"], ["Sand", "1.6"], ["Loam", "2.4"], ["Compost", "3.1"]),
        ],
      },
      {
        title: "Why the trial used controls",
        summary: "A control separates the treatment from everything else.",
        text: "A control group receives the same care without the treatment, so any difference that remains can be put down to the treatment itself.",
        points: ["Controls receive the same care", "Remaining differences come from the treatment"],
      },
    ],
  },
  {
    name: "Weighted network",
    topics: [
      {
        title: "Roads between four towns",
        summary: "The weights are distances between towns.",
        text: "The road map joins four towns. The weight of each road is its length.",
        grid: [
          ["From", "To", "Weight"],
          ["Ashby", "Brill", "4"],
          ["Ashby", "Corden", "2"],
          ["Brill", "Dunmere", "5"],
          ["Corden", "Dunmere", "8"],
        ],
        points: ["Each edge carries a length", "Two routes reach Dunmere"],
        ways: [
          diagram(
            "network",
            towns,
            [
              [0, 1, "4"],
              [0, 2, "2"],
              [1, 3, "5"],
              [2, 3, "8"],
            ],
            false,
          ),
          table(
            ["From", "To", "Weight"],
            ["Ashby", "Brill", "4"],
            ["Ashby", "Corden", "2"],
            ["Brill", "Dunmere", "5"],
            ["Corden", "Dunmere", "8"],
          ),
        ],
      },
      {
        title: "How an order moves between services",
        summary: "The gateway is the only entry point.",
        text: "The client sends requests to the gateway. The gateway forwards them to orders and billing. Orders sends invoices to billing.",
        points: ["The gateway receives every request", "Orders and billing never face the client"],
        ways: [
          diagram(
            "network",
            ["client", "gateway", "orders", "billing"],
            [
              [0, 1],
              [1, 2],
              [1, 3],
              [2, 3, "invoices"],
            ],
          ),
        ],
      },
      {
        title: "Rail links with a missing line",
        summary: "Two of the stations have no direct line.",
        text: "Travel time on the rail map is given in minutes.",
        grid: [
          ["From", "To", "Minutes"],
          ["Northgate", "Millbrook", "12"],
          ["Millbrook", "Easton", "9"],
          ["Easton", "Harbour", "15"],
        ],
        points: ["Northgate has no direct line to Harbour", "Easton joins the last two stations"],
        ways: [
          wrong(
            diagram(
              "network",
              ["Northgate", "Millbrook", "Easton", "Harbour"],
              [
                [0, 1, "12"],
                [1, 2, "9"],
                [2, 3, "15"],
              ],
              false,
            ),
            diagram(
              "network",
              ["Northgate", "Millbrook", "Easton", "Harbour"],
              [
                [0, 1, "12"],
                [1, 2, "9"],
                [2, 3, "15"],
                [0, 3, "20"],
              ],
              false,
            ),
          ),
          table(
            ["From", "To", "Minutes"],
            ["Northgate", "Millbrook", "12"],
            ["Millbrook", "Easton", "9"],
            ["Easton", "Harbour", "15"],
          ),
        ],
      },
      {
        title: "When a greedy choice is safe",
        summary: "Weights below zero break the greedy argument.",
        text: "A greedy search settles the nearest unsettled place first. That choice is safe only while no weight is below zero.",
        points: ["Settle the nearest place first", "Weights below zero break the argument"],
      },
    ],
  },
  {
    name: "Milestones",
    topics: [
      {
        title: "From field trial to sensors",
        summary: "Each step widened access to growth records.",
        text: "The first field trial ran in 1998. The national seed register opened in 2004. The open growth database followed in 2011, and remote soil sensors arrived in 2019.",
        points: ["Records became shared over time", "Sensors came last"],
        ways: [
          diagram("timeline", events, chain(events)),
          table(
            ["Year", "Milestone"],
            ["1998", "first field trial"],
            ["2004", "national seed register"],
            ["2011", "open growth database"],
            ["2019", "remote soil sensors"],
          ),
        ],
      },
      {
        title: "How reviews were strengthened",
        summary: "Checks moved from people to shared records.",
        text: "Checks on the trial changed over the years.",
        grid: [["Year", "Change"], ...reviews.map((event) => event.split(": "))],
        points: [
          "Early checks relied on committees and on the judgement of a few senior reviewers",
          "A standard laboratory protocol made results from separate sites comparable",
          "The shared archive let anyone repeat a calculation from the first reading",
          "Audits and error reports turned checking into a routine part of the work",
          "Open review now covers the methods as well as the results",
        ],
        ways: [
          diagram("timeline", reviews, chain(reviews)),
          table(["Year", "Change"], ...reviews.map((event) => event.split(": "))),
        ],
      },
      {
        title: "The season repeats",
        summary: "Every harvest supplies the next sowing.",
        text: "The season runs sowing → growth → harvest → seed selection → sowing.",
        points: ["Seed selection closes the loop", "Each harvest feeds the next sowing"],
        ways: [
          diagram(
            "cycle",
            ["sowing", "growth", "harvest", "seed selection"],
            [
              [0, 1],
              [1, 2],
              [2, 3],
              [3, 0],
            ],
          ),
        ],
      },
      {
        title: "What a register is for",
        summary: "A register makes a variety traceable.",
        text: "A register records who bred a variety and under which conditions it was tested, so later growers can trace a result to its origin.",
        points: ["It records who bred a variety", "Later growers can trace a result"],
      },
    ],
  },
  {
    name: "Method comparison and theorem",
    topics: [
      {
        title: "Two ways to search a graph",
        summary: "The waiting list decides the order of the visit.",
        text: "Breadth-first search uses a queue, while depth-first search uses a stack. Breadth-first search finds shortest paths. Depth-first search needs less memory.",
        points: ["The waiting list sets the order", "Choose by what you need to find"],
        ways: [
          diagram(
            "comparison",
            [
              "Breadth-first search",
              "queue",
              "shortest paths",
              "Depth-first search",
              "stack",
              "less memory",
            ],
            [
              [0, 3],
              [1, 4],
              [2, 5],
            ],
            false,
          ),
        ],
      },
      {
        title: "The visiting theorem",
        summary: "A search from one place visits exactly its component.",
        text: "Theorem: a search that starts at a place visits every place in the same component and no other place. The proof follows the edges of any path from the start.",
        statement:
          "A search that starts at a place visits every place in the same component and no other place.",
        points: ["The proof follows the edges of any path"],
      },
      {
        title: "Lists and trees for the frontier",
        summary: "The two structures trade insertion against removal.",
        text: "Sorted lists and heaps can both hold the frontier.",
        grid: [
          ["Structure", "Insert", "Remove smallest"],
          ["Sorted list", "slow", "fast"],
          ["Binary heap", "medium", "medium"],
        ],
        points: ["A sorted list removes the smallest quickly", "A heap balances both"],
        ways: [
          wrong(
            diagram(
              "comparison",
              ["Sorted list", "slow", "Binary heap", "medium"],
              [
                [0, 2],
                [1, 3],
              ],
              false,
            ),
            diagram(
              "comparison",
              ["Sorted list", "medium", "Binary heap", "slow"],
              [
                [0, 2],
                [1, 3],
              ],
              false,
            ),
          ),
          table(
            ["Structure", "Insert", "Remove smallest"],
            ["Sorted list", "slow", "fast"],
            ["Binary heap", "medium", "medium"],
          ),
        ],
      },
      {
        title: "Choosing between them",
        summary: "The question decides the method.",
        text: "Use the first method when the number of edges matters. Use the second when the graph is deep and only reachability is asked.",
        points: ["Count edges with the first method", "Ask reachability with the second"],
      },
    ],
  },
  {
    name: "Process with code and formula",
    topics: [
      {
        title: "Preparing a sample",
        summary: "Cleaning comes before fitting.",
        text: "1. read the sample\n2. remove the outliers\n3. scale the values\n4. fit the model",
        points: ["Outliers go before scaling", "Fitting comes last"],
        ways: [diagram("process", steps, chain(steps))],
      },
      {
        title: "Scaling in code",
        summary: "The smallest value moves to zero.",
        text: "def scale(values):\n    low = min(values)\n    return [v - low for v in values]",
        points: ["The smallest value becomes the origin", "Every value keeps its order"],
        ways: [
          {
            kind: "code",
            draft: {
              code: "def scale(values):\n    low = min(values)\n    return [v - low for v in values]",
            },
          },
        ],
      },
      {
        title: "The fitted line",
        summary: "Slope and offset define the model.",
        text: "The model is the line\ny = mx + b\nwith one slope and one offset.",
        points: ["The slope sets the rate", "The offset sets the start"],
        ways: [{ kind: "maths", draft: { latex: "y = mx + b" } }],
      },
      {
        title: "Weighing a filter",
        summary: "The filter must be dry before it is weighed.",
        text: "Sorted lists and heaps can both hold the frontier.",
        grid: [
          ["Step", "Action", "Minutes"],
          ["1", "rinse the filter", "2"],
          ["2", "dry the filter", "30"],
          ["3", "weigh the filter", "1"],
        ],
        points: ["Drying takes the longest", "Weigh only a dry filter"],
        ways: [
          wrong(
            diagram("process", wash, chain(wash)),
            diagram("process", wash, [
              [1, 0],
              [0, 2],
            ]),
          ),
          table(
            ["Step", "Action", "Minutes"],
            ["1", "rinse the filter", "2"],
            ["2", "dry the filter", "30"],
            ["3", "weigh the filter", "1"],
          ),
        ],
      },
    ],
  },
];

/** What this version tells the model it can draw, read from the request itself. */
function offered(request: { jsonSchema: unknown }) {
  const schema = JSON.stringify(request.jsonSchema);
  const structures: readonly string[] = SlideDiagramSchema.shape.structure.options;
  return {
    callout: schema.includes('"callout"'),
    way: ({ kind, draft }: Way) =>
      schema.includes(`"${kind}"`) &&
      (kind !== "diagram" || structures.includes(draft.structure as string)),
  };
}

function author({ topics }: BenchmarkSource) {
  const chosen = new Map<string, Way>();
  let calls = 0;
  const generate = async (request: {
    schemaName: string;
    userText: string;
    jsonSchema: unknown;
  }) => {
    calls += 1;
    const input = JSON.parse(request.userText);
    const row = (slide: { title: string }) => topics.find((t) => t.title === slide.title)!;
    if (request.schemaName === "slide_outline") {
      const offer = offered(request);
      const slides = topics.map((topic) => {
        const way = topic.ways?.find(offer.way);
        if (way) chosen.set(topic.title, way);
        const evidence = input.evidence as { id: number; text: string }[];
        return {
          title: topic.title,
          summary: topic.summary,
          layout: topic.statement && offer.callout ? "callout" : "titleAndContent",
          refs: evidence
            .filter(
              ({ text }) =>
                text.includes(topic.text.split("\n")[0]!) ||
                topic.grid?.flat().every((cell) => text.includes(cell)),
            )
            .map(({ id }) => id),
          ...(way && { visual: { kind: way.kind, description: topic.summary } }),
        };
      });
      const cover = {
        title: input.title,
        summary: "What the material covers.",
        layout: "title",
        refs: [slides[0]!.refs[0]!],
      };
      return {
        text: JSON.stringify({ sections: [{ title: "Topic", slides: [cover, ...slides] }] }),
      };
    }
    const slides = input.slides.map(
      (slide: {
        id: number;
        title: string;
        layout: string;
        allowedRefs: number[];
        alternatives?: string[];
      }) => {
        if (slide.layout === "title")
          return { id: slide.id, points: ["Overview"], notes: "Introduce it.", refs: [1] };
        const topic = row(slide);
        const way = chosen.get(slide.title);
        const visual = way?.mistake ?? way?.draft;
        if (request.schemaName === "slide_visuals")
          return {
            id: slide.id,
            visual,
            fallback: topic.ways?.find((w) => slide.alternatives?.includes(w.kind))?.draft,
          };
        const callout = slide.layout === "callout";
        return {
          id: slide.id,
          points: callout || !topic.statement ? topic.points : [topic.statement, ...topic.points],
          ...(callout && { statement: topic.statement }),
          notes: "Explain the point with the source.",
          refs: slide.allowedRefs,
          ...(visual && { visual }),
        };
      },
    );
    return { text: JSON.stringify({ slides }) };
  };
  return { generate, chosen, calls: () => calls };
}

type VisualLike = { kind: string; [key: string]: unknown };
export const visualOf = (slide: Slide) => (slide as { visual?: VisualLike }).visual;

/** Every value and link has to be one that the fixture lists as true for the topic. */
function groundedIn(visual: VisualLike, topic: Topic) {
  const truths = (topic.ways ?? []).filter((way) => way.kind === visual.kind).map((w) => w.draft);
  if (visual.kind === "chart") {
    const points = (value: Record<string, unknown>) =>
      (value.series as { name: string; values: number[] }[]).flatMap(({ name, values }) =>
        values.map((v, i) => [name, (value.categories as string[])[i], v].join("|")),
      );
    const known = new Set(truths.flatMap(points));
    return points(visual).map((point) => known.has(point));
  }
  if (visual.kind === "diagram") {
    const links = (value: Record<string, unknown>) =>
      (value.links as { from: number; to: number; label?: string }[]).map(({ from, to, label }) => {
        const labels = value.labels as string[];
        return [labels[from], labels[to], label ?? ""].join("|");
      });
    const known = new Set(truths.flatMap(links));
    return links(visual).map((link) => known.has(link));
  }
  return [];
}

function tableSegment(
  common: Pick<SourceSegmentEvidence, "segmentId" | "provenance" | "origin">,
  grid: string[][],
) {
  const evidence: SourceSegmentEvidence = {
    ...common,
    kind: "table",
    table: {
      rowCount: grid.length,
      columnCount: grid[0]!.length,
      cells: grid.flatMap((row, r) =>
        row.map((text, c) => ({
          row: r + 1,
          column: c + 1,
          rowSpan: 1,
          columnSpan: 1,
          role: r ? ("data" as const) : ("header" as const),
          content: { state: "text" as const, text },
        })),
      ),
    },
  };
  return { text: projectSourceSegmentText(evidence), evidence };
}

export async function runBenchmark(source: BenchmarkSource) {
  const segmentEvidence = source.topics.flatMap(({ text, grid }, i) => {
    const common = {
      origin: "native" as const,
      provenance: { kind: "pdf" as const, pageNumber: i + 1, granularity: "page" as const },
    };
    const prose = { ...common, kind: "text" as const, segmentId: randomUUID() };
    return [
      { text, evidence: prose },
      ...(grid ? [tableSegment({ ...common, segmentId: randomUUID() }, grid)] : []),
    ];
  });
  const document = SourceDocumentSchema.parse({
    id: randomUUID(),
    format: "pdf",
    fileName: "invented.pdf",
    status: "ready",
    warnings: [],
    segments: segmentEvidence.map(({ text, evidence }) => ({ id: evidence.segmentId, text })),
    ingestion: {
      version: 1,
      visualAssets: [],
      segmentEvidence: segmentEvidence.map(({ evidence }) => evidence),
      unresolvedVisuals: [],
      auxiliaryContent: [],
    },
  });
  const references = document.segments.map((s) => ({ documentId: document.id, segmentId: s.id }));
  const sources = { get: () => ({ document, originalFileKey: null }) };
  const instructionalSources = resolveInstructionalContext(references, sources);
  const model = author(source);
  const service = createSlideGeneration(
    createCompatibleSlideGeneration(
      { provider: "openai-compatible", modelId: "scripted", generate: model.generate },
      sources,
    ),
  );
  const outline = await service.generateSlideOutline({
    config: {
      title: source.name,
      sourceReferences: references,
      targetSlideCount: source.topics.length + 1,
    },
    instructionalSources,
  });
  const deck: SlideDeck = await service.generateSlideDeck({
    outline,
    instructionalSources,
    theme: "academic-clean",
  });
  const slides = deck.sections.flatMap((s) => s.slides).filter((s) => s.layout !== "title");
  const topicOf = (slide: Slide) => source.topics.find((t) => t.title === slide.title)!;

  const zip = await JSZip.loadAsync(
    await exportSlideDeck(deck, {
      readSource: () => document,
      readFigure: () => ({ kind: "missing" }),
    } as unknown as Parameters<typeof exportSlideDeck>[1]),
  );
  const count = (pattern: RegExp) => Object.keys(zip.files).filter((f) => pattern.test(f)).length;
  const xml = await Promise.all(
    Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
      .map((name) => zip.file(name)!.async("string")),
  );
  let run = 0;
  let longestTextRun = 0;
  for (const slide of slides) {
    run = visualOf(slide) || (slide.layout as string) === "callout" ? 0 : run + 1;
    longestTextRun = Math.max(longestTextRun, run);
  }
  return {
    deck,
    zip,
    calls: model.calls(),
    slides: slides.length,
    requested: model.chosen.size,
    /** Topics whose scripted first answer and correction are both wrong. */
    mistaken: slides.filter((s) => model.chosen.get(s.title)?.mistake).length,
    recovered: slides.filter((s) => model.chosen.get(s.title)?.mistake && visualOf(s)).length,
    withVisual: slides.filter(visualOf).length,
    kinds: slides.flatMap((slide) => {
      const visual = visualOf(slide);
      return [
        ...((slide.layout as string) === "callout" ? ["callout"] : []),
        ...(visual ? [String(visual.structure ?? visual.chartType ?? visual.kind)] : []),
      ];
    }),
    points: slides.flatMap((slide) => {
      const visual = visualOf(slide);
      return visual?.kind === "chart" ? groundedIn(visual, topicOf(slide)) : [];
    }),
    links: slides.flatMap((slide) => {
      const visual = visualOf(slide);
      return visual?.kind === "diagram" ? groundedIn(visual, topicOf(slide)) : [];
    }),
    longestTextRun,
    chartParts: count(/^ppt\/charts\/chart\d+\.xml$/u),
    connectors: xml.join("").match(/<p:cxnSp>/gu)?.length ?? 0,
    linkLabels: xml.join("").match(/name="Link label /gu)?.length ?? 0,
  };
}
