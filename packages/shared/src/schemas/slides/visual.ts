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
export const SlideDiagramSchema = z
  .strictObject({
    kind: z.literal("diagram"),
    structure: z.enum(["process", "hierarchy", "cycle"]),
    labels: z.array(singleLine.max(40)).min(2).max(8),
    links: z
      .array(z.strictObject({ from: labelIndex, to: labelIndex }))
      .min(1)
      .max(8),
  })
  .refine(
    ({ structure, labels, links }) => {
      const cycle = structure === "cycle";
      if (labels.length > 8 || links.length !== labels.length - (cycle ? 0 : 1)) return false;

      // Each node has one parent except the start of a process or the root of a tree.
      const children = labels.map(() => new Set<number>());
      const targets = new Set<number>();
      for (const { from, to } of links) {
        const next = children[from];
        if (!next || !children[to] || from === to || targets.has(to)) return false;
        if (structure !== "hierarchy" && next.size) return false;
        targets.add(to);
        next.add(to);
      }

      // Counts alone would also admit a detached ring.
      const start = cycle ? 0 : labels.findIndex((_, index) => !targets.has(index));
      const reached = new Set([start]);
      for (const index of reached) {
        for (const child of children[index] ?? []) reached.add(child);
      }
      return reached.size === labels.length;
    },
    {
      path: ["links"],
      message: "Link every label in one directed path, rooted hierarchy or closed cycle",
    },
  );
export type SlideDiagram = z.infer<typeof SlideDiagramSchema>;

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
]);
export type SlideVisual = z.infer<typeof SlideVisualSchema>;

export const SlideVisualSuggestionSchema = z.discriminatedUnion("kind", [
  SlideFigureSchema,
  z.strictObject({
    kind: z.enum(["table", "diagram", "maths", "code"]),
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
