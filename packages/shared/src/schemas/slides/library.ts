import { z } from "zod";
import { DocumentMetadataResponseSchema } from "../document-metadata.js";
import { SlideThemeIdSchema } from "./content.js";

export const SlideDeckSummarySchema = DocumentMetadataResponseSchema.extend({
  title: z.string(),
  slideCount: z.int().nonnegative(),
  themeId: SlideThemeIdSchema,
});

export const SlideDeckListResponseSchema = z.strictObject({
  decks: z.array(SlideDeckSummarySchema),
});

export type SlideDeckSummary = z.infer<typeof SlideDeckSummarySchema>;
export type SlideDeckListResponse = z.infer<typeof SlideDeckListResponseSchema>;
