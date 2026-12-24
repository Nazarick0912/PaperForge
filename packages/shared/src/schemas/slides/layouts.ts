import { visualArea } from "../../slide-visual-area.js";
import { z } from "zod";
import { SlideContentSchema } from "./content.js";
import { SlideBaseSchema, validateSlideFields, nonWhitespaceString } from "./internal.js";
import { hasVisualEvidence, SlideVisualSchema } from "./visual.js";

export const SlideLayoutKindSchema = z.enum([
  "title",
  "sectionDivider",
  "titleAndContent",
  "twoColumn",
]);

export type SlideLayoutKind = z.infer<typeof SlideLayoutKindSchema>;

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

export const TitleAndContentSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("titleAndContent"),
  body: SlideContentSchema,
  visual: SlideVisualSchema.optional(),
})
  .superRefine(validateSlideFields)
  .refine(
    ({ visual, boxes, sourceReferences }) =>
      !visual ||
      !boxes?.visual ||
      visual.kind === "maths" ||
      (["Arial", "Segoe UI", "Trebuchet MS"] as const).some(
        (font) => !visualArea(visual, boxes.visual!, font, sourceReferences.length > 0).error,
      ),
    { path: ["boxes", "visual"], message: "Enlarge the box so the visual fits" },
  )
  .refine(
    ({ visual, sourceReferences }) => !visual || hasVisualEvidence(visual, sourceReferences),
    {
      path: ["sourceReferences"],
      message: "Cite the source segment for the visual on this slide",
    },
  );

export type TitleAndContentSlide = z.infer<typeof TitleAndContentSlideSchema>;

export const TwoColumnSlideSchema = SlideBaseSchema.extend({
  layout: z.literal("twoColumn"),
  leftColumn: SlideColumnSchema,
  rightColumn: SlideColumnSchema,
}).superRefine(validateSlideFields);

export type TwoColumnSlide = z.infer<typeof TwoColumnSlideSchema>;

export const SlideSchema = z.discriminatedUnion("layout", [
  TitleSlideSchema,
  SectionDividerSlideSchema,
  TitleAndContentSlideSchema,
  TwoColumnSlideSchema,
]);

export type Slide = z.infer<typeof SlideSchema>;
