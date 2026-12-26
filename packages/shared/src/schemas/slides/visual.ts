import { z } from "zod";
import { BlockMathSchema, CodeBlockSchema } from "../portable-content.js";
import { codeLayout } from "../../slide-visual-layout.js";
import { SourceReferenceSchema, type SourceReference } from "../source-primitives.js";
import { UuidV4Schema, nonWhitespaceString, normalizeUuid } from "./internal.js";

const singleLine = nonWhitespaceString("Enter visible text").regex(/^[^\r\n\u2028\u2029]+$/u);

export const SlideFigureSchema = z.strictObject({
  kind: z.literal("figure"),
  citation: SourceReferenceSchema.required(),
  assetId: UuidV4Schema,
  altText: singleLine.max(240),
  // Only a figure-only reference can be removed along with its image.
  citationAdded: z.literal(true).optional(),
});
export type SlideFigure = z.infer<typeof SlideFigureSchema>;

const cell = z
  .string()
  .max(80)
  .regex(/^[^\r\n\u2028\u2029]*$/u);
const tableRow = z.array(cell).min(2).max(5);
export const SlideTableSchema = z
  .strictObject({
    kind: z.literal("table"),
    header: tableRow.refine(
      (row) => row.some((text) => /\S/u.test(text)),
      "Enter at least one header",
    ),
    rows: z.array(tableRow).min(1).max(8),
  })
  .refine(({ header, rows }) => rows.every((row) => row.length === header.length), {
    path: ["rows"],
    message: "Each row must have one cell per header",
  });
export type SlideTable = z.infer<typeof SlideTableSchema>;

const labelIndex = z.int().nonnegative();
const directedPath = "Link every label in one directed path, rooted hierarchy or closed cycle";

type DiagramShape = {
  structure: "process" | "hierarchy" | "cycle" | "network" | "timeline" | "comparison";
  labels: string[];
  links: { from: number; to: number }[];
  directed?: boolean;
};

/** What stops the links from drawing the chosen structure, if anything does. */
export function diagramProblem({ structure, labels, links, directed }: DiagramShape) {
  if (structure === "network" || structure === "comparison") {
    const near = labels.map(() => new Set<number>());
    const seen = new Set<string>();
    for (const { from, to } of links) {
      if (!near[from] || !near[to]) return "Link labels that are in the diagram";
      if (from === to) return "Link each label to a different label";
      // Without arrows, A to B and B to A are the same line.
      const either = structure === "comparison" || directed === false;
      const key = either ? Math.min(from, to) + ":" + Math.max(from, to) : from + ":" + to;
      if (seen.has(key)) return "Link each pair of labels only once";
      seen.add(key);
      near[from].add(to);
      near[to].add(from);
    }
    if (structure === "comparison") {
      const half = Math.ceil(labels.length / 2);
      return near.every(({ size }) => size) &&
        links.every(({ from, to }) => from < half !== to < half)
        ? undefined
        : "Link every label on the left to a label on the right";
    }
    const reached = new Set([0]);
    for (const index of reached) for (const next of near[index] ?? []) reached.add(next);
    return reached.size === labels.length ? undefined : "Link every label into one network";
  }

  const cycle = structure === "cycle";
  const message =
    structure === "timeline" ? "Link the labels in one line from first to last" : directedPath;
  if (labels.length > 8 || links.length !== labels.length - (cycle ? 0 : 1)) return message;

  // Each node has one parent except the start of a process or the root of a tree.
  const children = labels.map(() => new Set<number>());
  const targets = new Set<number>();
  for (const { from, to } of links) {
    const next = children[from];
    if (!next || !children[to] || from === to || targets.has(to)) return message;
    if (structure !== "hierarchy" && next.size) return message;
    targets.add(to);
    next.add(to);
  }

  // Counts alone would also admit a detached ring.
  const start = cycle ? 0 : labels.findIndex((_, index) => !targets.has(index));
  const reached = new Set([start]);
  for (const index of reached) {
    for (const child of children[index] ?? []) reached.add(child);
  }
  return reached.size === labels.length ? undefined : message;
}

export const SlideDiagramSchema = z
  .strictObject({
    kind: z.literal("diagram"),
    structure: z.enum(["process", "hierarchy", "cycle", "network", "timeline", "comparison"]),
    labels: z.array(singleLine.max(40)).min(2).max(8),
    links: z
      .array(
        z.strictObject({ from: labelIndex, to: labelIndex, label: singleLine.max(24).optional() }),
      )
      .min(1)
      .max(14),
    /** Links are arrows unless this is false. */
    directed: z.boolean().optional(),
  })
  .superRefine((diagram, ctx) => {
    const message = diagramProblem(diagram);
    if (message) ctx.addIssue({ code: "custom", path: ["links"], message });
  });
export type SlideDiagram = z.infer<typeof SlideDiagramSchema>;

export const SlideChartSchema = z
  .strictObject({
    kind: z.literal("chart"),
    chartType: z.enum(["bar", "line", "curve"]),
    title: singleLine.max(80).optional(),
    xLabel: singleLine.max(40).optional(),
    yLabel: singleLine.max(40).optional(),
    categories: z.array(singleLine.max(40)).min(2).max(12),
    series: z
      .array(
        z.strictObject({
          name: singleLine.max(40),
          values: z.array(z.number("Enter a number")).min(2).max(12),
          /** The source gives these values as estimates. */
          approximate: z.literal(true).optional(),
        }),
      )
      .min(1)
      .max(4),
  })
  .refine(
    ({ categories, series }) => series.every(({ values }) => values.length === categories.length),
    { path: ["series"], message: "Each series must have one value per category" },
  )
  .refine(
    ({ series }) =>
      new Set(series.map(({ name }) => name.trim().toLowerCase())).size === series.length,
    { path: ["series"], message: "Give each series a different name" },
  );
export type SlideChart = z.infer<typeof SlideChartSchema>;

export const SlideMathsSchema = z.strictObject({
  kind: z.literal("maths"),
  block: BlockMathSchema.extend({ latex: BlockMathSchema.shape.latex.max(512) }),
});
export type SlideMaths = z.infer<typeof SlideMathsSchema>;

export const SlideCodeSchema = z.strictObject({
  kind: z.literal("code"),
  block: CodeBlockSchema.refine(
    ({ text }) => text.length <= 1800 && !!codeLayout(text, { width: 840, height: 372 }),
    "Shorten the code to fit a slide at 12 pt",
  ),
});
export type SlideCode = z.infer<typeof SlideCodeSchema>;

export const SlideVisualSchema = z.discriminatedUnion("kind", [
  SlideFigureSchema,
  SlideTableSchema,
  SlideDiagramSchema,
  SlideMathsSchema,
  SlideCodeSchema,
  SlideChartSchema,
]);
export type SlideVisual = z.infer<typeof SlideVisualSchema>;

export const SlideVisualSuggestionSchema = z.discriminatedUnion("kind", [
  SlideFigureSchema,
  z.strictObject({
    kind: z.enum(["table", "diagram", "maths", "code", "chart"]),
    description: singleLine.max(160),
  }),
]);
export type SlideVisualSuggestion = z.infer<typeof SlideVisualSuggestionSchema>;

export function hasVisualEvidence(
  visual: SlideVisual | SlideVisualSuggestion,
  references: SourceReference[],
): boolean {
  return (
    visual.kind !== "figure" ||
    references.some(
      ({ documentId, segmentId }) =>
        segmentId !== undefined &&
        normalizeUuid(documentId) === normalizeUuid(visual.citation.documentId) &&
        normalizeUuid(segmentId) === normalizeUuid(visual.citation.segmentId),
    )
  );
}
