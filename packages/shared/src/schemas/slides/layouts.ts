import { visualArea } from "../../slide-visual-area.js";
import { z } from "zod";
import { SlideContentBlockSchema, SlideContentSchema } from "./content.js";
import { SlideBaseSchema, validateSlideFields, nonWhitespaceString } from "./internal.js";
import { hasVisualEvidence, SlideVisualSchema, type SlideVisual } from "./visual.js";

export const SlideLayoutKindSchema = z.enum([
  "title",
  "sectionDivider",
  "titleAndContent",
  "twoColumn",
  "callout",
]);

export type SlideLayoutKind = z.infer<typeof SlideLayoutKindSchema>;

/** The layouts that can hold a visual. */
export function layoutHoldsVisual(layout: SlideLayoutKind) {
  return layout === "titleAndContent" || layout === "twoColumn" || layout === "callout";
}

/** The visual on a slide, whichever layout holds it. */
export function slideVisual<V>(slide: { visual?: V } | object): V | undefined {
  return "visual" in slide ? slide.visual : undefined;
}

export const SlideColumnSchema = z.strictObject({
  heading: nonWhitespaceString(
    "Slide column heading must contain non-whitespace content",
  ).optional(),
  content: SlideContentSchema,
});

export type SlideColumn = z.infer<typeof SlideColumnSchema>;

export const TitleSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("title"),
}).superRefine(validateSlideFields);

export type TitleSlide = z.infer<typeof TitleSlideSchema>;

export const SectionDividerSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("sectionDivider"),
}).superRefine(validateSlideFields);

export type SectionDividerSlide = z.infer<typeof SectionDividerSlideSchema>;

type VisualFields = Pick<z.infer<typeof SlideBaseSchema>, "boxes" | "sourceReferences"> & {
  visual?: SlideVisual;
};
const visualFits = ({ visual, boxes, sourceReferences }: VisualFields) =>
  !visual ||
  !boxes?.visual ||
  visual.kind === "maths" ||
  // This also runs on a visual that broke its own rules. That issue is already reported.
  !SlideVisualSchema.safeParse(visual).success ||
  (["Arial", "Segoe UI", "Trebuchet MS"] as const).some(
    (font) => !visualArea(visual, boxes.visual!, font, sourceReferences.length > 0).error,
  );
const boxIssue = { path: ["boxes", "visual"], message: "Enlarge the box so the visual fits" };
const visualIsCited = ({ visual, sourceReferences }: VisualFields) =>
  !visual || hasVisualEvidence(visual, sourceReferences);
const citationIssue = {
  path: ["sourceReferences"],
  message: "Cite the source segment for the visual on this slide",
};

export const TitleAndContentSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("titleAndContent"),
  // Only a visual can stand in for the text. The refinement below checks that.
  body: z.strictObject({ blocks: z.array(SlideContentBlockSchema) }),
  visual: SlideVisualSchema.optional(),
})
  .superRefine(validateSlideFields)
  .refine(({ body, visual }) => visual || body.blocks.length, {
    path: ["body", "blocks"],
    message: "A content slide needs body text or a visual",
  })
  .refine(visualFits, boxIssue)
  .refine(visualIsCited, citationIssue);

export type TitleAndContentSlide = z.infer<typeof TitleAndContentSlideSchema>;

export const TwoColumnSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("twoColumn"),
  leftColumn: SlideColumnSchema,
  rightColumn: SlideColumnSchema,
  visual: SlideVisualSchema.optional(),
})
  .superRefine(validateSlideFields)
  .refine(visualFits, boxIssue)
  .refine(visualIsCited, citationIssue);

export type TwoColumnSlide = z.infer<typeof TwoColumnSlideSchema>;

export const CalloutSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("callout"),
  statement: nonWhitespaceString("Callout statement must contain non-whitespace content"),
  explanation: SlideContentSchema.optional(),
  visual: SlideVisualSchema.optional(),
})
  .superRefine(validateSlideFields)
  .refine(visualFits, boxIssue)
  .refine(visualIsCited, citationIssue);

export type CalloutSlide = z.infer<typeof CalloutSlideSchema>;

export const SlideSchema = z.discriminatedUnion("layout", [
  TitleSlideSchema,
  SectionDividerSlideSchema,
  TitleAndContentSlideSchema,
  TwoColumnSlideSchema,
  CalloutSlideSchema,
]);

export type Slide = z.infer<typeof SlideSchema>;
