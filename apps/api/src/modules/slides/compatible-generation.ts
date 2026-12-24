import { randomUUID } from "node:crypto";
import { MAX_SLIDES_PER_REQUEST, type Slide } from "@paperforge/shared";
import { z } from "zod";
import { evidencePassages, uniqueEvidenceReferences } from "../../services/ai/evidence.js";
import { describePassage } from "../../services/ai/passage-packing.js";
import { matchesPlan, type SlideGeneration } from "../../services/ai/slide-generation.js";
import type { StructuredModelClient } from "../../services/ai/structured-model.js";
import { createCompatibleOutline } from "./compatible-outline.js";
import { citations, createSlideRequest, index, invalid, line } from "./compatible-request.js";
import { bullets, TEXT_ONLY } from "./gemini-deck.js";

const columnSchema = z.strictObject({ heading: line, points: z.array(line).min(1).max(3) });
const bodiesSchema = z.strictObject({
  slides: z
    .array(
      z.strictObject({
        id: index,
        points: z.array(line).max(5).optional(),
        columns: z.array(columnSchema).max(2).optional(),
        notes: z.string().trim().min(1).max(500),
        refs: z.array(index).min(1).max(4),
      }),
    )
    .min(1)
    .max(MAX_SLIDES_PER_REQUEST),
});

export function createCompatibleSlideGeneration(
  model: StructuredModelClient | undefined,
): SlideGeneration {
  const request = createSlideRequest(model);
  const planOutline = createCompatibleOutline(request);
  return {
    generateSlideOutline({ config, instructionalSources }, options) {
      return planOutline(config, instructionalSources, options?.signal);
    },

    async generateSlideDeck({ outline, otherSlides, theme, instructionalSources }, options) {
      const passages = evidencePassages(instructionalSources);
      const slides = outline.sections
        .flatMap((section) =>
          section.slides.map((plan) => ({
            section: section.title,
            learningObjectives: section.learningObjectives,
            title: plan.title,
            summary: plan.summary,
            layout: plan.layout ?? "titleAndContent",
            allowedRefs: passages.flatMap((p, i) => (matchesPlan(p, plan) ? [i + 1] : [])),
          })),
        )
        .map((slide, i) => ({ id: i + 1, ...slide }));
      const sections = await request(
        {
          name: "slide_bodies",
          schema: bodiesSchema,
          instructions: [
            `Write exactly ${slides.length} slide bodies in the given order with the supplied numeric IDs. Follow each title, summary and layout. Use and cite only that slide's allowedRefs, 1 to 4 of them in refs.`,
            "For title or sectionDivider give one short subtitle in points. For titleAndContent give 2 to 5 brief, concrete teaching points. For twoColumn omit points and give exactly two columns, left then right, each with a short heading naming what it covers and 1 to 3 parallel points. Otherwise omit columns.",
            TEXT_ONLY,
            "Aim for under 14 words per point. Explain mechanisms, conditions and consequences. In notes give the lecturer a short explanation or supported example beyond the visible text. Do not write citations in notes. Use plain text without markup or bullet symbols.",
            ...(otherSlides?.length
              ? [
                  "These slides are part of a longer deck. otherSlides lists the titles written separately. Do not repeat their content.",
                ]
              : []),
          ],
          input: {
            title: outline.title,
            intendedAudience: outline.intendedAudience,
            otherSlides,
            slides,
            evidence: passages.map((passage, i) => ({ id: i + 1, ...describePassage(passage) })),
          },
          retries: 1,
          convert: (answer) => build(answer.slides),
        },
        options?.signal,
      );
      function build(rows: z.infer<typeof bodiesSchema>["slides"]) {
        if (rows.length !== slides.length)
          invalid(`${rows.length} slide bodies instead of ${slides.length}`);
        let position = 0;
        return outline.sections.map((section) => {
          const built = section.slides.map((plan): Slide => {
            const row = rows[position++]!;
            if (row.id !== position) invalid("incorrect slide numbers");
            if (row.refs.some((id) => !slides[position - 1]!.allowedRefs.includes(id)))
              invalid("evidence outside the slide plan");
            const base = {
              id: randomUUID(),
              outlineSlideId: plan.id,
              title: plan.title,
              sourceReferences: citations(passages, row.refs),
              speakerNotes: row.notes,
            };
            const layout = plan.layout ?? "titleAndContent";
            const { points = [], columns = [] } = row;
            if (layout === "twoColumn") {
              const [left, right] = columns;
              if (!left || !right || points.length) invalid("an invalid comparison");
              return {
                ...base,
                layout,
                leftColumn: { heading: left.heading, content: bullets(left.points) },
                rightColumn: { heading: right.heading, content: bullets(right.points) },
              };
            }
            if (columns.length) invalid("unexpected columns");
            if (!points.length) invalid("an empty slide");
            if (layout === "titleAndContent") return { ...base, layout, body: bullets(points) };
            if (points.length !== 1) invalid("more than one subtitle");
            return { ...base, layout, subtitle: points[0] };
          });
          return {
            id: randomUUID(),
            outlineSectionId: section.id,
            title: section.title,
            learningObjectives: section.learningObjectives,
            sourceReferences: uniqueEvidenceReferences([
              ...section.sourceReferences,
              ...built.flatMap((slide) => slide.sourceReferences),
            ]),
            slides: built,
          };
        });
      }
      return {
        id: randomUUID(),
        outlineId: outline.id,
        title: outline.title,
        theme,
        aspectRatio: "16:9",
        sourceReferences: uniqueEvidenceReferences([
          ...outline.sourceReferences,
          ...sections.flatMap((section) => section.sourceReferences),
        ]),
        sections,
      };
    },
  };
}
