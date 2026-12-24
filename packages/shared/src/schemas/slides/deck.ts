import { z } from "zod";
import { SourceReferenceListSchema } from "../assessment.js";
import { SlideAspectRatioSchema, SlideThemeIdSchema } from "./content.js";
import { UuidV4Schema, nonWhitespaceString, normalizeUuid } from "./internal.js";
import { SlideSchema } from "./layouts.js";

export const SlideSectionSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Slide section title must contain non-whitespace content"),
    learningObjectives: z
      .array(nonWhitespaceString("Learning objective must contain non-whitespace content"))
      .min(1, "Learning objectives must contain at least one objective when supplied")
      .optional(),
    sourceReferences: SourceReferenceListSchema,
    outlineSectionId: UuidV4Schema.optional(),
    slides: z.array(SlideSchema).min(1, "Slide section must contain at least one slide"),
  })
  .superRefine((section, ctx) => {
    // Pass 1: collect locally owned IDs (section + slides) and check uniqueness.
    const ownedIds = new Set<string>([normalizeUuid(section.id)]);

    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (!slide) {
        continue;
      }

      const normalizedSlideId = normalizeUuid(slide.id);
      if (ownedIds.has(normalizedSlideId)) {
        ctx.addIssue({
          code: "custom",
          path: ["slides", slideIndex, "id"],
          message: `Duplicate slide section owned identifier "${slide.id}" is not allowed`,
        });
      } else {
        ownedIds.add(normalizedSlideId);
      }
    }

    // Pass 2: validate locally known outline associations against owned IDs and each other.
    const normalizedOutlineSectionId =
      section.outlineSectionId !== undefined ? normalizeUuid(section.outlineSectionId) : undefined;

    if (normalizedOutlineSectionId !== undefined && ownedIds.has(normalizedOutlineSectionId)) {
      ctx.addIssue({
        code: "custom",
        path: ["outlineSectionId"],
        message: `Section outlineSectionId "${section.outlineSectionId}" must not collide with a locally owned identifier`,
      });
    }

    const seenOutlineSlideIds = new Set<string>();
    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (!slide || slide.outlineSlideId === undefined) {
        continue;
      }

      const normalizedOutlineSlideId = normalizeUuid(slide.outlineSlideId);

      if (ownedIds.has(normalizedOutlineSlideId)) {
        ctx.addIssue({
          code: "custom",
          path: ["slides", slideIndex, "outlineSlideId"],
          message: `Slide outlineSlideId "${slide.outlineSlideId}" must not collide with a locally owned identifier`,
        });
      }

      if (
        normalizedOutlineSectionId !== undefined &&
        normalizedOutlineSlideId === normalizedOutlineSectionId
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["slides", slideIndex, "outlineSlideId"],
          message: `Slide outlineSlideId "${slide.outlineSlideId}" must not equal section outlineSectionId`,
        });
      }

      if (seenOutlineSlideIds.has(normalizedOutlineSlideId)) {
        ctx.addIssue({
          code: "custom",
          path: ["slides", slideIndex, "outlineSlideId"],
          message: `Duplicate outlineSlideId "${slide.outlineSlideId}" is not allowed within a section`,
        });
      } else {
        seenOutlineSlideIds.add(normalizedOutlineSlideId);
      }
    }
  });

export type SlideSection = z.infer<typeof SlideSectionSchema>;

export const SlideDeckSchema = z
  .strictObject({
    id: UuidV4Schema,
    title: nonWhitespaceString("Slide deck title must contain non-whitespace content"),
    aspectRatio: SlideAspectRatioSchema,
    theme: SlideThemeIdSchema,
    sourceReferences: SourceReferenceListSchema,
    outlineId: UuidV4Schema.optional(),
    footer: nonWhitespaceString("Slide footer must contain non-whitespace content")
      .max(80, "Slide footer must have at most 80 characters")
      .regex(/^[^\r\n]*$/, "Slide footer must be a single line")
      .optional(),
    sections: z.array(SlideSectionSchema).min(1, "Slide deck must contain at least one section"),
  })
  .superRefine((deck, ctx) => {
    // Pass 1: collect all deck-wide owned IDs and check cross-entity uniqueness.
    const ownedIds = new Set<string>([normalizeUuid(deck.id)]);

    for (let sectionIndex = 0; sectionIndex < deck.sections.length; sectionIndex += 1) {
      const section = deck.sections[sectionIndex];
      if (!section) {
        continue;
      }

      const normalizedSectionId = normalizeUuid(section.id);
      if (ownedIds.has(normalizedSectionId)) {
        ctx.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "id"],
          message: `Duplicate deck owned identifier "${section.id}" is not allowed`,
        });
      } else {
        ownedIds.add(normalizedSectionId);
      }

      for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
        const slide = section.slides[slideIndex];
        if (!slide) {
          continue;
        }

        const normalizedSlideId = normalizeUuid(slide.id);
        if (ownedIds.has(normalizedSlideId)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "id"],
            message: `Duplicate deck owned identifier "${slide.id}" is not allowed`,
          });
        } else {
          ownedIds.add(normalizedSlideId);
        }
      }
    }

    // Pass 2: validate deck.outlineId and collect all defined outlineSectionId values.
    const normalizedOutlineId =
      deck.outlineId !== undefined ? normalizeUuid(deck.outlineId) : undefined;

    if (normalizedOutlineId !== undefined && ownedIds.has(normalizedOutlineId)) {
      ctx.addIssue({
        code: "custom",
        path: ["outlineId"],
        message: `Deck outlineId "${deck.outlineId}" must not collide with any deck-owned identifier`,
      });
    }

    const seenOutlineSectionIds = new Set<string>();
    for (let sectionIndex = 0; sectionIndex < deck.sections.length; sectionIndex += 1) {
      const section = deck.sections[sectionIndex];
      if (!section || section.outlineSectionId === undefined) {
        continue;
      }

      if (normalizedOutlineId === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "outlineSectionId"],
          message: "Section outlineSectionId requires deck.outlineId to be defined",
        });
      }

      const normalizedSectionAssocId = normalizeUuid(section.outlineSectionId);

      if (ownedIds.has(normalizedSectionAssocId)) {
        ctx.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "outlineSectionId"],
          message: `Section outlineSectionId "${section.outlineSectionId}" must not collide with any deck-owned identifier`,
        });
      }

      if (normalizedOutlineId !== undefined && normalizedSectionAssocId === normalizedOutlineId) {
        ctx.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "outlineSectionId"],
          message: `Section outlineSectionId "${section.outlineSectionId}" must not equal deck.outlineId`,
        });
      }

      if (seenOutlineSectionIds.has(normalizedSectionAssocId)) {
        ctx.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "outlineSectionId"],
          message: `Duplicate outlineSectionId "${section.outlineSectionId}" is not allowed across deck sections`,
        });
      } else {
        seenOutlineSectionIds.add(normalizedSectionAssocId);
      }
    }

    // Pass 3: validate all defined outlineSlideId values against owned IDs, outlineId,
    // all outlineSectionIds (both traversal orders), and prior outlineSlideIds.
    const seenOutlineSlideIds = new Set<string>();
    for (let sectionIndex = 0; sectionIndex < deck.sections.length; sectionIndex += 1) {
      const section = deck.sections[sectionIndex];
      if (!section) {
        continue;
      }

      for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
        const slide = section.slides[slideIndex];
        if (!slide || slide.outlineSlideId === undefined) {
          continue;
        }

        if (normalizedOutlineId === undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "outlineSlideId"],
            message: "Slide outlineSlideId requires deck.outlineId to be defined",
          });
        }

        const normalizedSlideAssocId = normalizeUuid(slide.outlineSlideId);

        if (ownedIds.has(normalizedSlideAssocId)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "outlineSlideId"],
            message: `Slide outlineSlideId "${slide.outlineSlideId}" must not collide with any deck-owned identifier`,
          });
        }

        if (normalizedOutlineId !== undefined && normalizedSlideAssocId === normalizedOutlineId) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "outlineSlideId"],
            message: `Slide outlineSlideId "${slide.outlineSlideId}" must not equal deck.outlineId`,
          });
        }

        if (seenOutlineSectionIds.has(normalizedSlideAssocId)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "outlineSlideId"],
            message: `Slide outlineSlideId "${slide.outlineSlideId}" must not equal any section outlineSectionId`,
          });
        }

        if (seenOutlineSlideIds.has(normalizedSlideAssocId)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", sectionIndex, "slides", slideIndex, "outlineSlideId"],
            message: `Duplicate outlineSlideId "${slide.outlineSlideId}" is not allowed across deck slides`,
          });
        } else {
          seenOutlineSlideIds.add(normalizedSlideAssocId);
        }
      }
    }
  });

export type SlideDeck = z.infer<typeof SlideDeckSchema>;
