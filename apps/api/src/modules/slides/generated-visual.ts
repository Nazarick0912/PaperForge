import {
  SlideChartSchema,
  SlideDiagramSchema,
  slideFigures,
  SlideTableSchema,
  SlideVisualSchema,
  slidePresentation,
  type Slide,
  type SlideChart,
  type SlideFigure,
  type SlideTable,
  type SlideThemeId,
  type SlideVisual,
  type SlideVisualSuggestion,
} from "@paperforge/shared";
import { z } from "zod";
import {
  uniqueEvidenceReferences,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import { describePassage } from "../../services/ai/passage-packing.js";
import { covers } from "../../services/ai/slide-generation.js";
import { checkChart, readings, type ChartCheck } from "./chart-grounding.js";
import type { Passages } from "./compatible-request.js";
import { slideEvidence } from "./slide-evidence.js";
import { equationTree } from "./slide-equation.js";
import { approximateNumbers } from "./slide-precision.js";
import { normalize, words } from "./source-text.js";
import { containsFormula, relationshipsSupported } from "./visual-grounding.js";
import { visualMeasurementsSupported } from "./visual-evidence.js";

export type VisualSources = InstructionalSourceReader & {
  readVisualAsset?: (documentId: string, assetId: string) => { kind: string };
};

export function candidates(passages: Passages, sources?: InstructionalSourceReader) {
  const ids = new Set(passages.flatMap((p) => p.references.map((r) => r.documentId.toLowerCase())));
  const choices: { figure: SlideFigure; refs: number[] }[] = [];
  for (const id of ids) {
    const document = sources?.get(id)?.document;
    if (!document) continue;
    for (const { asset, citation, reading } of slideFigures(document)) {
      const refs = passages.flatMap((p, i) =>
        p.references.some((r) => covers(r, citation)) ? [i + 1] : [],
      );
      if (refs.length)
        choices.push({
          refs,
          figure: {
            kind: "figure",
            assetId: asset.id,
            citation,
            altText: reading.replace(/\s+/gu, " ").trim().slice(0, 240),
          },
        });
    }
  }
  return choices;
}

export function visualEvidence(passages: Passages, sources?: InstructionalSourceReader) {
  const references = uniqueEvidenceReferences(passages.flatMap((p) => p.references));
  const items = sources ? slideEvidence(references, sources, true) : [];
  return passages.map((passage) => {
    const cited = items.filter(({ reference }) =>
      passage.references.some((r) => covers(r, reference)),
    );
    const numbers = approximateNumbers(cited, passage.text);
    return {
      ...describePassage(passage),
      ...(numbers.length && { approximateNumbers: numbers }),
    };
  });
}

// A malformed visual can cost a retry, never the valid text in its batch.
export const draftVisual = z
  .strictObject({
    header: z.array(z.string()).optional(),
    rows: z.array(z.array(z.string())).optional(),
    structure: SlideDiagramSchema.shape.structure.optional(),
    labels: z.array(z.string()).optional(),
    links: z
      .array(z.strictObject({ from: z.int(), to: z.int(), label: z.string().optional() }))
      .optional(),
    directed: z.boolean().optional(),
    chartType: SlideChartSchema.shape.chartType.optional(),
    title: z.string().optional(),
    xLabel: z.string().optional(),
    yLabel: z.string().optional(),
    categories: z.array(z.string()).optional(),
    series: z
      .array(
        z.strictObject({
          name: z.string(),
          values: z.array(z.number()),
          approximate: z.boolean().optional(),
        }),
      )
      .optional(),
    latex: z.string().optional(),
    code: z.string().optional(),
  })
  .optional()
  .catch(undefined);
export type DraftVisual = z.infer<typeof draftVisual>;

export const visualRules = [
  "Where a slide has points beside its visual, explain what students should notice and why it matters in short points that also stand alone. Never point at a missing image. Omit visual unless requested.",
  "For a figure cite the supplied figure evidence ID and omit visual. PaperForge adds the selected image.",
  "For other requests provide visual as an object with ONLY the fields for that kind. Use only the cited passages. Copy numbers, signs, units and precision exactly.",
  "Write ≈ before a number only if the passage lists it in approximateNumbers or already marks it with ≈ or ~. An entry such as 3 (minutes) covers only that unit or column. Copy every other number without ≈, even from an AI-read passage.",
  "Table: header (2–5 strings, at least one nonblank, leave the corner empty if the source does) and rows (1–8 arrays of matching width). Keep cells brief, at most 80 characters each and 1100 total. Keep each measurement with its source row label and original units. Copy header words from the evidence or approved outline. Use only words present in cited passages for all cell values.",
  "Chart: chartType (bar compares separate things, line shows change over an ordered axis, curve shows a smooth relationship), categories (2–12 labels along the x axis), series (1–4 objects with name and values, one number per category), and title, xLabel and yLabel when the evidence names them. Put the unit in yLabel, such as Time (ms). Plot only values the evidence states for that exact category and series. Never estimate, interpolate, extend, round or convert a value. Set approximate true on a series if any of its values is marked ≈ or ~, listed in approximateNumbers or worded as about or roughly.",
  "Diagram: structure, labels (2–8 verbatim source phrases, each at most 40 characters), links (objects with zero-based from and to, and an optional label of at most 24 characters that the evidence gives for that link, such as a weight). Set directed false when the links have no direction.",
  "Pick the structure that matches the evidence. process is one chain in the order the cited passage presents. cycle is a closed ring in that order. hierarchy is a rooted tree with each parent and child named together. timeline is one chain in date order, with the date first in each label when the evidence gives it, such as 1969: ARPANET. network joins every label through links the evidence states, such as roads, messages or dependencies, up to 14. comparison lists the first side in the first half of labels and the second side in the second half, starting each half with the name of the thing compared, and links each item to its counterpart with directed false.",
  "Code: code is one short continuous excerpt of complete lines copied verbatim from a cited passage including indentation and newlines. No fences, no rewriting. Maths: latex is one short formula copied from evidence without delimiters.",
];

/** Why a drafted visual was turned down. */
export type VisualProblem = "missing" | "excerpt" | "numbers" | "relationships" | "size";
/** Why one draft did not reach the slide. It holds codes only, never text from the source. */
export interface VisualRejection {
  attempt: number;
  kind: SlideVisual["kind"] | "text";
  /** The last three only arise when a lecturer refines a slide. */
  problem: VisualProblem | "unchanged" | "text" | "cycle";
}

/** What became of a planned or requested visual that failed a check. Codes and positions only. */
export interface VisualOutcome {
  /** The position in a generated batch. Refining changes one slide at a time. */
  slide?: number;
  planned: SlideVisual["kind"] | "text";
  used?: SlideVisual["kind"] | "text";
  rejections: VisualRejection[];
}

/** One line for the server log. The studio never sees these codes. */
export function logVisualOutcome({ slide, planned, used, rejections }: VisualOutcome) {
  const reasons = rejections.map((r) => `${r.attempt}:${r.kind}:${r.problem}`).join(",");
  console.info(
    `[slides] ${slide ? `visual slide=${slide}` : "refine"} planned=${planned} used=${used ?? "none"} rejected=${reasons}`,
  );
}
export type VisualSlide = Extract<Slide, { visual?: SlideVisual }>;
type Inspected =
  | { visual: SlideVisual; problem?: undefined }
  | {
      visual?: undefined;
      problem: VisualProblem;
      /** The source supports this visual, but no page has room for it. */
      tooLarge?: SlideVisual;
      /** The same facts as a table, with every value spelled as the source spells it. */
      asTable?: SlideVisual;
    };

const tidy = (text: string | undefined) => text?.replace(/\s+/gu, " ").trim() || undefined;

function visualFrom(kind: SlideVisual["kind"], draft: DraftVisual, figure?: SlideFigure) {
  switch (kind) {
    case "figure":
      return figure;
    case "code":
      return { kind, block: { type: "codeBlock", text: draft?.code } };
    case "maths":
      return { kind, block: { type: "blockMath", latex: draft?.latex } };
    case "diagram":
      return {
        ...draft,
        kind,
        labels: draft?.labels?.map((label) => tidy(label) ?? ""),
        links: draft?.links?.map(({ label, ...link }) => {
          const text = tidy(label);
          return text ? { ...link, label: text } : link;
        }),
      };
    case "chart": {
      const { title, xLabel, yLabel, series, categories, ...rest } = draft ?? {};
      const labels = Object.entries({ title, xLabel, yLabel }).flatMap(([key, value]) => {
        const text = tidy(value);
        return text ? [[key, text]] : [];
      });
      return {
        ...rest,
        kind,
        ...Object.fromEntries(labels),
        categories: categories?.map((label) => tidy(label) ?? ""),
        series: series?.map(({ name, values, approximate }) => ({
          name: tidy(name) ?? "",
          values,
          ...(approximate && { approximate }),
        })),
      };
    }
    case "table":
      return { ...draft, kind };
  }
}

/** The slide already has a title, so a chart title with words of its own is left out. */
function withKnownTitle(visual: SlideVisual, texts: string[]): SlideVisual {
  if (visual.kind !== "chart" || !visual.title) return visual;
  const { title, ...untitled } = visual;
  const known = new Set(words(texts.join(" ")));
  return words(title).every((word) => known.has(word)) ? visual : untitled;
}

/**
 * One origin covers a whole passage. With the source at hand, only look for the numbers here. Their
 * precision is checked against its individual items.
 */
function citedItems(cited: Passages, sources?: VisualSources) {
  return cited.map((p) => ({
    data: sources
      ? { text: p.text.replace(/[≈~∼]/gu, " "), origin: "native" as const }
      : { text: p.text, origin: p.origin === "native" ? ("native" as const) : ("ai" as const) },
  }));
}

function approvedText(slide: VisualSlide, plan: SlideVisualSuggestion, summary?: string) {
  return [slide.title, summary ?? "", "description" in plan ? plan.description : ""];
}

/** Checks a drafted visual against the cited passages and the slide, and names what failed. */
export function inspectVisual(
  slide: VisualSlide,
  plan: SlideVisualSuggestion,
  draft: DraftVisual,
  cited: Passages,
  theme: SlideThemeId,
  figure?: SlideFigure,
  sources?: VisualSources,
  summary?: string,
): Inspected {
  const parsed = SlideVisualSchema.safeParse(visualFrom(plan.kind, draft, figure));
  if (!parsed.success) return { problem: "missing" };
  const visual = withKnownTitle(parsed.data, [
    ...cited.map((p) => p.text),
    slide.title,
    summary ?? "",
  ]);
  if (visual.kind === "figure" && !slide.sourceReferences.some((r) => covers(r, visual.citation)))
    return { problem: "missing" };
  if (
    visual.kind === "figure" &&
    sources?.readVisualAsset &&
    sources.readVisualAsset(visual.citation.documentId, visual.assetId).kind !== "ok"
  )
    return { problem: "missing" };
  if (visual.kind === "table" && [...visual.header, ...visual.rows.flat()].join("").length > 1100)
    return { problem: "size" };
  if (
    visual.kind === "code" &&
    !cited.some((p) => ("\n" + p.text + "\n").includes("\n" + visual.block.text + "\n"))
  )
    return { problem: "excerpt" };
  if (visual.kind === "maths" && !cited.some((p) => containsFormula(p.text, visual.block.latex)))
    return { problem: "excerpt" };
  let asTable: SlideVisual | undefined;
  if (visual.kind === "table" || visual.kind === "diagram" || visual.kind === "chart") {
    if (!visualMeasurementsSupported(visual, citedItems(cited, sources)))
      return { problem: "numbers" };
    // The structured source also carries units, precision and uncertainty that
    // may be absent from an abbreviated passage.
    const evidence = sources ? slideEvidence(slide.sourceReferences, sources, true) : [];
    const approved = approvedText(slide, plan, summary);
    if (visual.kind === "chart") {
      const { problem, readings } = checkChart(visual, cited, evidence, approved);
      if (problem) return { problem };
      asTable = chartTable(visual, readings);
    } else {
      if (sources && !visualMeasurementsSupported(visual, evidence)) return { problem: "numbers" };
      // Literal terms keep invented entities out of generated cells and nodes.
      // Numeric precision and units are checked separately above.
      if (!relationshipsSupported(visual, cited, evidence, approved))
        return { problem: "relationships" };
    }
  }
  if (fitsSlide({ ...slide, visual }, theme)) return { visual };
  return { problem: "size", tooLarge: visual, asTable };
}

function fitsSlide(slide: VisualSlide, theme: SlideThemeId) {
  const pages = slidePresentation.layout(slide, theme, equationTree);
  return pages.some((page) => page.visual && !page.visual.error);
}

/** The points of a checked chart, one category per row. */
function chartTable(
  chart: SlideChart,
  readings: { text: string; unit?: string }[][],
): SlideVisual | undefined {
  const header = chart.series.map(({ name }, s) => {
    const unit = readings[s]?.[0]?.unit;
    return unit && !name.includes(unit) ? `${name} (${unit})` : name;
  });
  const table = SlideTableSchema.safeParse({
    kind: "table",
    header: [chart.xLabel ?? "", ...header],
    rows: chart.categories.map((category, c) => [
      category,
      ...chart.series.map(({ approximate }, s) => (approximate ? "≈" : "") + readings[s]![c]!.text),
    ]),
  });
  return table.success ? table.data : undefined;
}

/** The measurements of a table as a chart, so that both face the same check. */
function tableChart({ header, rows }: SlideTable): SlideChart | undefined {
  const value = /^(?:[≈~∼]\s*)?[-+−]?\d[\d.,]*(?:[eE][+-]?\d+)?\s*(?<unit>[%\p{L}°µ/²³]*)$/u;
  const series: SlideChart["series"] = [];
  for (const [i, name] of header.entries()) {
    const cells = rows.map((row) => row[i]!.trim());
    const units = cells.map((cell) => value.exec(cell)?.groups!.unit);
    // The first column names the rows. A column of text has no measurements.
    if (!i || units.every((unit) => unit === undefined)) continue;
    const [unit] = units;
    const all = cells.map((cell) => readings(cell));
    if (units.some((other) => other !== unit) || all.some(({ length }) => length !== 1)) return;
    series.push({
      name: unit && !name.includes(unit) ? `${name} (${unit})` : name,
      values: all.map(([reading]) => reading!.value),
      ...(all.some(([reading]) => reading!.approximate) && { approximate: true as const }),
    });
  }
  return {
    kind: "chart",
    chartType: "bar",
    ...(header[0]!.trim() && { xLabel: header[0] }),
    categories: rows.map(([name]) => name!),
    series,
  };
}

const alternatives: Partial<Record<SlideVisual["kind"], SlideVisual["kind"][]>> = {
  chart: ["table"],
  diagram: ["table"],
};
/** The kinds that can stand in for a requested one when the evidence or the slide rules it out. */
export function alternativeKinds(kind: SlideVisual["kind"]) {
  return alternatives[kind] ?? [];
}

function draftKind(draft: NonNullable<DraftVisual>): SlideVisual["kind"] | undefined {
  if (draft.chartType || draft.series) return "chart";
  if (draft.structure || draft.labels) return "diagram";
  if (draft.header || draft.rows) return "table";
}

/** Plainer visuals that say no more than a checked one that was too large. */
function plainerForms(visual: SlideVisual): SlideVisual[] {
  if (visual.kind !== "diagram") return [];
  const { structure, labels, links } = visual;
  const plain = links.map(({ from, to }) => ({ from, to }));
  if (structure === "timeline")
    return [{ kind: "diagram", structure: "process", labels, links: plain }];
  if (structure !== "comparison") {
    // Only the labels on the links stop these from fitting.
    return links.some(({ label }) => label) && visual.directed !== false && structure !== "network"
      ? [{ kind: "diagram", structure, labels, links: plain }]
      : [];
  }
  const half = Math.ceil(labels.length / 2);
  const rows = links
    .map(({ from, to }) => [labels[Math.min(from, to)]!, labels[Math.max(from, to)]!])
    .filter(([left]) => left !== labels[0]);
  const table = SlideTableSchema.safeParse({
    kind: "table",
    header: [labels[0], labels[half]],
    rows,
  });
  return table.success ? [table.data] : [];
}

/**
 * Whether the source names each parent before its child. The hierarchy check only needs them named
 * together, which is too little for a draft that was not written as a hierarchy.
 */
function parentsFirst({ labels = [], links = [] }: NonNullable<DraftVisual>, cited: Passages) {
  const lines = cited.flatMap((p) => p.text.toLowerCase().split(/\n|[;。！？]|[.!?](?=\s|$)/u));
  const at = (line: string, index: number) => line.indexOf(labels[index]?.toLowerCase() ?? "\n");
  return links.every(({ from, to }) =>
    lines.some((line) => at(line, from) >= 0 && at(line, from) < at(line, to)),
  );
}

/**
 * Finds the best visual the drafts can support without asking the model again. Every draft is
 * tried as written first. Then the same facts are tried in a plainer form. A draft that failed a
 * source check is never reshaped, because its facts are what is in doubt. `onReject` learns why each
 * draft was turned down, even if a plainer form of it is used.
 */
export function settleVisual(
  drafts: DraftVisual[],
  slide: VisualSlide,
  plan: Exclude<SlideVisualSuggestion, SlideFigure>,
  ...context: [
    cited: Passages,
    theme: SlideThemeId,
    figure: undefined,
    sources: VisualSources | undefined,
    summary: string | undefined,
    onReject?: (rejection: VisualRejection) => void,
  ]
): SlideVisual | undefined {
  const [cited, theme, , sources, summary, onReject] = context;
  /** Ties every value to its row and column. The shape of the chart does not matter here. */
  function pairs(chart: SlideChart, separateUnits = false): ChartCheck {
    const { categories, series } = chart;
    const names = series.map(({ name }) => normalize(name));
    if (
      !names.length ||
      !categories.length ||
      new Set(names).size !== names.length ||
      [...names, ...categories].some((name) => !name.trim()) ||
      series.some(({ values }) => values.length !== categories.length)
    )
      return { problem: "relationships" };
    if (!visualMeasurementsSupported(chart, citedItems(cited, sources)))
      return { problem: "numbers" };
    const evidence = sources ? slideEvidence(slide.sourceReferences, sources, true) : [];
    return checkChart(chart, cited, evidence, approvedText(slide, plan, summary), separateUnits);
  }
  /** A table in place of a chart must not pass with values that the chart check would refuse. */
  function tablePairs(table: SlideTable): VisualProblem | undefined {
    const chart = tableChart(table);
    if (!chart) return "relationships";
    return chart.series.length ? pairs(chart, true).problem : undefined;
  }
  for (const [i, draft] of drafts.entries()) {
    const reject = (problem: VisualProblem, kind: SlideVisual["kind"] = plan.kind) =>
      onReject?.({ attempt: i + 1, kind, problem });
    if (!draft) {
      reject("missing");
      continue;
    }
    const kind = draftKind(draft) ?? plan.kind;
    if (kind !== plan.kind && !alternativeKinds(plan.kind).includes(kind)) {
      reject("missing", kind);
      continue;
    }
    const inspect = (draft: DraftVisual, kind: SlideVisual["kind"]) =>
      inspectVisual(
        slide,
        { ...plan, kind } as typeof plan,
        draft,
        cited,
        theme,
        undefined,
        sources,
        summary,
      );
    const first = inspect(draft, kind);
    if (first.visual) {
      const problem =
        first.visual.kind === "table" && plan.kind === "chart"
          ? tablePairs(first.visual)
          : undefined;
      if (!problem) return first.visual;
      reject(problem, kind);
      continue;
    }
    reject(first.problem, kind);
    if (first.problem === "size") {
      const plainer = [first.asTable, ...(first.tooLarge ? plainerForms(first.tooLarge) : [])];
      const visual = plainer.find((form) => form && fitsSlide({ ...slide, visual: form }, theme));
      if (visual) return visual;
    }
    if (first.problem !== "missing") continue;
    // The draft breaks the rules of its own kind, so nothing in it has been checked yet.
    if (kind === "chart" && draft.categories && draft.series) {
      // A table shows no chart title, so an unsuitable one does not count against the values.
      const chart = visualFrom(kind, {
        chartType: "bar",
        ...draft,
        title: undefined,
      }) as SlideChart;
      const { readings } = pairs(chart);
      const table = readings && chartTable(chart, readings);
      if (table && fitsSlide({ ...slide, visual: table }, theme)) return table;
    }
    if (kind === "diagram")
      for (const structure of ["process", "hierarchy", "network"] as const) {
        if (structure === draft.structure) continue;
        if (structure === "hierarchy" && !parentsFirst(draft, cited)) continue;
        const { visual } = inspect({ ...draft, structure }, kind);
        if (visual) return visual;
      }
  }
}

export function checkedVisual(...args: Parameters<typeof inspectVisual>) {
  return inspectVisual(...args).visual;
}
