import { z } from "zod";
import { TextInlineNodeSchema } from "../portable-content.js";
import { hasMeaningfulTextInlines } from "./internal.js";

export const SlideAspectRatioSchema = z.literal("16:9");

export type SlideAspectRatio = z.infer<typeof SlideAspectRatioSchema>;

export const SlideThemeIdSchema = z.enum([
  "academic-clean",
  "slate-minimal",
  "warm-editorial",
  "deep-navy",
]);

export type SlideThemeId = z.infer<typeof SlideThemeIdSchema>;

export const SlideParagraphBlockSchema = z
  .strictObject({
    type: z.literal("paragraph"),
    inlines: z
      .array(TextInlineNodeSchema)
      .min(1, "Slide paragraph must contain at least one text inline node"),
  })
  .refine((block) => hasMeaningfulTextInlines(block.inlines), {
    path: ["inlines"],
    message: "Slide paragraph must contain non-whitespace text",
  });

export type SlideParagraphBlock = z.infer<typeof SlideParagraphBlockSchema>;

export const SlideListItemSchema = z
  .strictObject({
    inlines: z
      .array(TextInlineNodeSchema)
      .min(1, "Slide list item must contain at least one text inline node"),
  })
  .refine((item) => hasMeaningfulTextInlines(item.inlines), {
    path: ["inlines"],
    message: "Slide list item must contain non-whitespace text",
  });

export type SlideListItem = z.infer<typeof SlideListItemSchema>;

export const SlideUnorderedListBlockSchema = z.strictObject({
  type: z.literal("unorderedList"),
  items: z.array(SlideListItemSchema).min(1, "Slide unordered list must contain at least one item"),
});

export type SlideUnorderedListBlock = z.infer<typeof SlideUnorderedListBlockSchema>;

export const SlideOrderedListBlockSchema = z.strictObject({
  type: z.literal("orderedList"),
  items: z.array(SlideListItemSchema).min(1, "Slide ordered list must contain at least one item"),
});

export type SlideOrderedListBlock = z.infer<typeof SlideOrderedListBlockSchema>;

export const SlideContentBlockSchema = z.discriminatedUnion("type", [
  SlideParagraphBlockSchema,
  SlideUnorderedListBlockSchema,
  SlideOrderedListBlockSchema,
]);

export type SlideContentBlock = z.infer<typeof SlideContentBlockSchema>;

export const SlideContentSchema = z.strictObject({
  blocks: z
    .array(SlideContentBlockSchema)
    .min(1, "SlideContent must contain at least one content block"),
});

export type SlideContent = z.infer<typeof SlideContentSchema>;
