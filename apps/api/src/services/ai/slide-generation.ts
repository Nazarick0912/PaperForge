import { randomUUID } from "node:crypto";
import {
  MAX_DECK_SLIDES,
  MAX_SLIDES_PER_REQUEST,
  SlideDeckSchema,
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideThemeIdSchema,
  checkSlideOutlineConformity,
  type Slide,
  type SlideLayoutKind,
  type SlideOutline,
  type SlideOutlineSection,
  type SourceReference,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import {
  admittedReferenceValidator,
  completeSelection,
  evidencePassages,
  findSlidePassages,
  prepareEvidence,
  uniqueEvidenceReferences,
} from "./evidence.js";
import { interleavePassages, type EvidencePassage } from "./passage-packing.js";
import type { SlideGenerationService } from "./index.js";
import {
  checkGenerationCancellation,
  checkGenerationOutputSize,
  invokeGeneration,
  textExcerpt,
  textParagraphs,
} from "./operation.js";

export type SlideGeneration = Pick<
  SlideGenerationService,
  "generateSlideOutline" | "generateSlideDeck"
>;
// Each slide lists every cited line, so a long outline is mostly references.
const MAX_OUTLINE_BYTES = 8 * 1024 * 1024;
const MAX_DECK_BYTES = 1024 * 1024;
const MOCK_PREFIX = "[Deterministic mock] ";

export function passageSlice(p: EvidencePassage) {
  return { documentId: p.references[0]!.documentId, ordinal: p.ordinal, length: p.text.length };
}

export function matchesPlan(p: EvidencePassage, plan: SlideOutlineSection["slides"][number]) {
  return (
    (!plan.passageSlices ||
      plan.passageSlices.some(
        (s) =>
          s.ordinal === p.ordinal &&
          s.documentId.toLowerCase() === p.references[0]!.documentId.toLowerCase(),
      )) &&
    (!plan.sourceReferences.length ||
      p.references.every((ref) => plan.sourceReferences.some((r) => covers(r, ref))))
  );
}

export function outlineEvidence(outline: SlideOutline) {
  return { plans: outline.sections.flatMap((section) => section.slides) };
}

function slideCount(outline: SlideOutline): number {
  return outline.sections.reduce((sum, section) => sum + section.slides.length, 0);
}

export function covers(allowed: SourceReference, candidate: SourceReference): boolean {
  return (
    allowed.documentId.toLowerCase() === candidate.documentId.toLowerCase() &&
    (allowed.segmentId === undefined ||
      allowed.segmentId.toLowerCase() === candidate.segmentId?.toLowerCase())
  );
}

function createMockSlideGeneration(allocateId: () => string = randomUUID): SlideGeneration {
  return {
    async generateSlideOutline({ config, instructionalSources }) {
      const passages = interleavePassages(evidencePassages(instructionalSources));
      const count =
        config.targetSlideCount ??
        Math.min(config.maxSlideCount ?? MAX_DECK_SLIDES, Math.max(3, passages.length));
      const objectives = config.learningObjectives ?? [];
      const sectionCount = Math.min(count, Math.max(1, objectives.length));
      const sections: SlideOutlineSection[] = [];
      for (let sectionIndex = 0; sectionIndex < sectionCount; sectionIndex += 1) {
        const first = Math.floor((sectionIndex * count) / sectionCount);
        const end = Math.floor(((sectionIndex + 1) * count) / sectionCount);
        const learningObjectives = objectives.slice(
          Math.floor((sectionIndex * objectives.length) / sectionCount),
          Math.floor(((sectionIndex + 1) * objectives.length) / sectionCount),
        );
        const title = learningObjectives[0] ?? config.topicFocus ?? config.title;
        const slides: SlideOutlineSection["slides"] = [];
        for (let position = first; position < end; position += 1) {
          const passage = passages[position % passages.length]!;
          let layout: SlideLayoutKind = position % 3 === 0 ? "twoColumn" : "titleAndContent";
          if (position === 0 && count > 1) layout = "title";
          else if (position === first && end - first > 1) layout = "sectionDivider";
          slides.push({
            id: allocateId(),
            title: `${title} — ${position - first + 1}`,
            summary: textExcerpt(passage.text, 180),
            layout,
            sourceReferences: passage.references,
            passageSlices: [passageSlice(passage)],
          });
        }
        sections.push({
          id: allocateId(),
          title,
          ...(learningObjectives.length === 0 ? {} : { learningObjectives }),
          sourceReferences: uniqueEvidenceReferences(
            slides.flatMap((slide) => slide.sourceReferences),
          ),
          slides,
        });
      }
      return {
        id: allocateId(),
        title: `${MOCK_PREFIX}${config.title}`,
        ...(config.intendedAudience === undefined
          ? {}
          : { intendedAudience: config.intendedAudience }),
        sourceReferences: uniqueEvidenceReferences(
          sections.flatMap((section) => section.sourceReferences),
        ),
        sections,
      };
    },
    async generateSlideDeck({ outline, theme, instructionalSources }) {
      const passages = evidencePassages(instructionalSources);
      const sections = outline.sections.map((section) => {
        const slides = section.slides.map((plan): Slide => {
          const passage = passages.find((p) => matchesPlan(p, plan));
          if (!passage)
            throw new ServiceError(
              "INVALID_INPUT",
              "Choose source material that matches the outline.",
            );
          const excerpt = textExcerpt(passage.text, 240);
          const base = {
            id: allocateId(),
            title: plan.title,
            outlineSlideId: plan.id,
            sourceReferences: passage.references,
            speakerNotes: "Deterministic mock. Review the source passage before teaching.",
          };
          const layout = plan.layout ?? "titleAndContent";
          switch (layout) {
            case "title":
            case "sectionDivider":
              return { ...base, layout, subtitle: excerpt };
            case "titleAndContent":
              return { ...base, layout, body: textParagraphs(excerpt) };
            case "callout":
              return { ...base, layout, statement: excerpt };
            case "twoColumn":
              return {
                ...base,
                layout,
                leftColumn: { heading: "Source passage", content: textParagraphs(excerpt) },
                rightColumn: {
                  heading: "Discussion",
                  content: textParagraphs("Summarize the cited passage in your own words."),
                },
              };
          }
        });
        return {
          id: allocateId(),
          title: section.title,
          outlineSectionId: section.id,
          ...(section.learningObjectives === undefined
            ? {}
            : { learningObjectives: section.learningObjectives }),
          sourceReferences: uniqueEvidenceReferences([
            ...section.sourceReferences,
            ...slides.flatMap((slide) => slide.sourceReferences),
          ]),
          slides,
        };
      });
      return {
        id: allocateId(),
        title: outline.title.startsWith(MOCK_PREFIX)
          ? outline.title
          : `${MOCK_PREFIX}${outline.title}`,
        aspectRatio: "16:9",
        theme,
        outlineId: outline.id,
        sourceReferences: uniqueEvidenceReferences([
          ...outline.sourceReferences,
          ...sections.flatMap((section) => section.sourceReferences),
        ]),
        sections,
      };
    },
  };
}

/** Authoritative slide boundary for outline and deck generation. */
export function createSlideGeneration(
  adapter: SlideGeneration = createMockSlideGeneration(),
  deckEvidenceBudget?: number,
): SlideGeneration {
  return {
    async generateSlideOutline(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const config = SlideGenerationConfigSchema.safeParse(input.config);
      if (!config.success || (config.data.targetSlideCount ?? 0) > MAX_DECK_SLIDES) {
        throw new ServiceError(
          "INVALID_INPUT",
          `Supply a valid configuration requesting at most ${MAX_DECK_SLIDES} slides.`,
        );
      }
      const instructionalSources = prepareEvidence(input.instructionalSources, {
        selection: config.data.sourceReferences,
        query: config.data.topicFocus ?? config.data.learningObjectives?.join(" "),
        focus: !!config.data.topicFocus,
      });
      // A long outline cites parts of the selection that one evidence sample leaves out.
      const validateReferences = admittedReferenceValidator(
        completeSelection(instructionalSources),
      );
      const output = await invokeGeneration(
        (adapterOptions) =>
          adapter.generateSlideOutline(
            { config: structuredClone(config.data), instructionalSources },
            adapterOptions,
          ),
        signal,
      );
      const outline = SlideOutlineSchema.safeParse(output);
      if (!outline.success)
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The generated outline failed canonical validation.",
        );
      const count = slideCount(outline.data);
      if (
        count > (config.data.maxSlideCount ?? MAX_DECK_SLIDES) ||
        (config.data.targetSlideCount !== undefined && count !== config.data.targetSlideCount)
      ) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The generated outline has an invalid slide count.",
        );
      }
      checkGenerationOutputSize(outline.data, MAX_OUTLINE_BYTES, "The generated outline");
      validateReferences(outline.data.sourceReferences);
      for (const section of outline.data.sections) {
        validateReferences(section.sourceReferences);
        for (const slide of section.slides) validateReferences(slide.sourceReferences, true);
      }
      checkGenerationCancellation(signal);
      return outline.data;
    },
    async generateSlideDeck(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const outline = SlideOutlineSchema.safeParse(input.outline);
      const theme = SlideThemeIdSchema.safeParse(input.theme);
      if (!outline.success || !theme.success)
        throw new ServiceError("INVALID_INPUT", "Supply a valid outline and a supported theme.");
      const count = slideCount(outline.data);
      if (count > MAX_SLIDES_PER_REQUEST)
        throw new ServiceError(
          "INVALID_INPUT",
          `Write at most ${MAX_SLIDES_PER_REQUEST} slides in one request.`,
        );
      if (count + (input.otherSlides?.length ?? 0) > MAX_DECK_SLIDES)
        throw new ServiceError(
          "INVALID_INPUT",
          `A deck can have at most ${MAX_DECK_SLIDES} slides.`,
        );
      const { plans } = outlineEvidence(outline.data);
      for (const plan of plans) {
        if (plan.sourceReferences.length) continue;
        const matches = findSlidePassages(
          input.instructionalSources,
          [plan.title, plan.summary].filter(Boolean).join(" "),
        );
        plan.sourceReferences = uniqueEvidenceReferences(matches.flatMap((p) => p.references));
        plan.passageSlices = matches.map(passageSlice);
      }
      const instructionalSources = prepareEvidence(input.instructionalSources, {
        plans,
        budget: deckEvidenceBudget,
      });
      const passages = evidencePassages(instructionalSources);
      for (const section of outline.data.sections) {
        for (const slide of section.slides) {
          const matches = passages.filter((p) => matchesPlan(p, slide));
          if (!matches.length)
            throw new ServiceError(
              "INVALID_INPUT",
              "Choose source material that matches the outline.",
            );
          slide.sourceReferences = uniqueEvidenceReferences(matches.flatMap((p) => p.references));
        }
        section.sourceReferences = uniqueEvidenceReferences(
          section.slides.flatMap((s) => s.sourceReferences),
        );
      }
      outline.data.sourceReferences = uniqueEvidenceReferences(
        outline.data.sections.flatMap((s) => s.sourceReferences),
      );
      const validateReferences = admittedReferenceValidator(instructionalSources);
      const output = await invokeGeneration(
        (adapterOptions) =>
          adapter.generateSlideDeck(
            {
              outline: structuredClone(outline.data),
              otherSlides: input.otherSlides,
              theme: theme.data,
              instructionalSources,
            },
            adapterOptions,
          ),
        signal,
      );
      const deck = SlideDeckSchema.safeParse(output);
      if (
        !deck.success ||
        deck.data.theme !== theme.data ||
        !checkSlideOutlineConformity(deck.data, outline.data).conforms
      ) {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The generated deck failed canonical validation, outline conformity, or theme validation.",
        );
      }
      checkGenerationOutputSize(deck.data, MAX_DECK_BYTES, "The generated deck");
      validateReferences(deck.data.sourceReferences);
      for (const [sectionIndex, section] of deck.data.sections.entries()) {
        validateReferences(section.sourceReferences);
        for (const [slideIndex, slide] of section.slides.entries()) {
          validateReferences(slide.sourceReferences, true);
          const planned = outline.data.sections[sectionIndex]!.slides[slideIndex]!.sourceReferences;
          if (
            planned.length > 0 &&
            !slide.sourceReferences.every((ref) => planned.some((plan) => covers(plan, ref)))
          ) {
            throw new ServiceError(
              "INVALID_OUTPUT",
              "The generated slide cites evidence outside its planned selection.",
            );
          }
        }
      }
      checkGenerationCancellation(signal);
      return deck.data;
    },
  };
}
