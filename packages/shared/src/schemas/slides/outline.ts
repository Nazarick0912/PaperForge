import { z } from "zod";
import { SourceReferenceListSchema } from "../assessment.js";
import { SlideThemeIdSchema } from "./content.js";
import { UuidV4Schema, nonWhitespaceString, normalizeUuid } from "./internal.js";
import { layoutHoldsVisual, SlideLayoutKindSchema } from "./layouts.js";
import { hasVisualEvidence, SlideVisualSuggestionSchema } from "./visual.js";

/** The most slides a new deck can have. Saved decks with more still open. */
export const MAX_DECK_SLIDES = 100;
/** The most slides one generation request writes. Longer decks use several requests. */
export const MAX_SLIDES_PER_REQUEST = 12;

export const SlideGenerationConfigSchema = z
  .strictObject({
    title: nonWhitespaceString("Slide presentation title must contain non-whitespace content"),
    sourceReferences: SourceReferenceListSchema,
    topicFocus: nonWhitespaceString("Topic focus must contain non-whitespace content").optional(),
    intendedAudience: nonWhitespaceString(
      "Intended audience must contain non-whitespace content",
    ).optional(),
    learningObjectives: z
      .array(nonWhitespaceString("Learning objective must contain non-whitespace content"))
      .min(1, "Learning objectives must contain at least one objective when supplied")
      .optional(),
    targetSlideCount: z
      .int("Target slide count must be a positive safe integer")
      .positive("Target slide count must be a positive safe integer")
      .optional(),
    /** The most slides the outline may have. The material decides the count up to it. */
    maxSlideCount: z
      .int("Maximum slide count must be a positive safe integer")
      .positive("Maximum slide count must be a positive safe integer")
      .max(MAX_DECK_SLIDES, `Maximum slide count must be at most ${MAX_DECK_SLIDES}`)
      .optional(),
    preferredTheme: SlideThemeIdSchema.optional(),
  })
  .superRefine((config, ctx) => {
    if (config.targetSlideCount !== undefined && config.maxSlideCount !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["maxSlideCount"],
        message: "Choose either an exact slide count or a maximum, not both",
      });
    }
    if (config.sourceReferences.length < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceReferences"],
        message: "Slide generation configuration requires at least one source reference",
      });
    }
  });

export type SlideGenerationConfig = z.infer<typeof SlideGenerationConfigSchema>;

export const SlideOutlineSlideSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Planned slide title must contain non-whitespace content"),
    summary: nonWhitespaceString(
      "Planned slide summary must contain non-whitespace content",
    ).optional(),
    layout: SlideLayoutKindSchema.optional(),
    visualSuggestion: SlideVisualSuggestionSchema.optional(),
    passageSlices: z
      .array(
        z.strictObject({
          documentId: UuidV4Schema,
          ordinal: z.int().nonnegative(),
          length: z.int().positive(),
        }),
      )
      .min(1)
      .max(4)
      .optional(),
    sourceReferences: SourceReferenceListSchema,
  })
  .refine(
    ({ visualSuggestion, layout }) => !visualSuggestion || !layout || layoutHoldsVisual(layout),
    {
      path: ["visualSuggestion"],
      message: "Title and section slides cannot have a visual",
    },
  )
  .refine(
    ({ visualSuggestion, sourceReferences }) =>
      !visualSuggestion || hasVisualEvidence(visualSuggestion, sourceReferences),
    {
      path: ["sourceReferences"],
      message: "Cite the source segment for the suggested visual on this slide",
    },
  );

export type SlideOutlineSlide = z.infer<typeof SlideOutlineSlideSchema>;

export const SlideOutlineSectionSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Outline section title must contain non-whitespace content"),
    learningObjectives: z
      .array(nonWhitespaceString("Learning objective must contain non-whitespace content"))
      .min(1, "Learning objectives must contain at least one objective when supplied")
      .optional(),
    sourceReferences: SourceReferenceListSchema,
    slides: z
      .array(SlideOutlineSlideSchema)
      .min(1, "Outline section must contain at least one planned slide"),
  })
  .superRefine((section, ctx) => {
    const seenOwnedIds = new Set<string>([normalizeUuid(section.id)]);

    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (!slide) {
        continue;
      }

      const normalizedSlideId = normalizeUuid(slide.id);
      if (seenOwnedIds.has(normalizedSlideId)) {
        ctx.addIssue({
          code: "custom",
          path: ["slides", slideIndex, "id"],
          message: `Duplicate outline owned identifier "${slide.id}" is not allowed within a section`,
        });
      } else {
        seenOwnedIds.add(normalizedSlideId);
      }
    }
  });

export type SlideOutlineSection = z.infer<typeof SlideOutlineSectionSchema>;

export const SlideOutlineSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Slide outline title must contain non-whitespace content"),
    intendedAudience: nonWhitespaceString(
      "Intended audience must contain non-whitespace content",
    ).optional(),
    sourceReferences: SourceReferenceListSchema,
    /** Set when the sources could fill more slides than one deck allows. */
    neededSlideCount: z.int().positive().optional(),
    sections: z
      .array(SlideOutlineSectionSchema)
      .min(1, "Slide outline must contain at least one section"),
  })
  .superRefine((outline, ctx) => {
    const seenOwnedIds = new Set<string>([normalizeUuid(outline.id)]);

    for (let sectionIndex = 0; sectionIndex < outline.sections.length; sectionIndex += 1) {
      const section = outline.sections[sectionIndex];
      if (!section) {
        continue;
      }

      const normalizedSectionId = normalizeUuid(section.id);
      if (seenOwnedIds.has(normalizedSectionId)) {
        ctx.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "id"],
          message: `Duplicate outline owned identifier "${section.id}" is not allowed`,
        });
      } else {
        seenOwnedIds.add(normalizedSectionId);
      }

      for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
        const slide = section.slides[slideIndex];
        if (!slide) {
          continue;
        }

        const normalizedSlideId = normalizeUuid(slide.id);
        if (seenOwnedIds.has(normalizedSlideId)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "id"],
            message: `Duplicate outline owned identifier "${slide.id}" is not allowed`,
          });
        } else {
          seenOwnedIds.add(normalizedSlideId);
        }
      }
    }
  });

export type SlideOutline = z.infer<typeof SlideOutlineSchema>;
