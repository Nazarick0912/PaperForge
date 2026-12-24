import {
  candidates,
  checkedVisual,
  draftVisual,
  visualRules,
  type VisualSources,
} from "./generated-visual.js";
import type { GeminiSlideTransport } from "../../services/ai/gemini-slide-transport.js";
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
        visual: draftVisual,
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
  sources?: VisualSources,
) {
  return slideGeneration(model, sources);
}

function slideGeneration(
  model: Pick<StructuredModelClient, "generate"> | undefined,
  sources?: VisualSources,
  serial = false,
): SlideGeneration {
  const request = createSlideRequest(model);
  const planOutline = createCompatibleOutline(request, sources, serial);
  return {
    generateSlideOutline({ config, instructionalSources }, options) {
      return planOutline(config, instructionalSources, options?.signal);
    },

    async generateSlideDeck({ outline, otherSlides, theme, instructionalSources }, options) {
      const passages = evidencePassages(instructionalSources);
      const plans = outline.sections.flatMap((s) => s.slides);
      const wantsVisual = plans.some((p) => p.visualSuggestion);
      const choices = plans.some((p) => p.visualSuggestion?.kind === "figure")
        ? candidates(passages, sources)
        : [];
      const figures = plans.map(({ visualSuggestion: v }) =>
        v?.kind === "figure"
          ? choices.find(
              ({ figure: f }) =>
                f.assetId === v.assetId &&
                f.citation.documentId === v.citation.documentId &&
                f.citation.segmentId === v.citation.segmentId,
            )
          : undefined,
      );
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
        .map((slide, i) => {
          const v = plans[i]!.visualSuggestion;
          const visual =
            v?.kind === "figure"
              ? {
                  kind: v.kind,
                  description: figures[i]?.figure.altText,
                  evidence: figures[i]?.refs.find((id) => slide.allowedRefs.includes(id)),
                }
              : v;
          return { id: i + 1, ...slide, visual };
        });
      const missing: number[] = [];
      const accepted = new Map<number, Slide>();
      const sections = await request(
        {
          name: "slide_bodies",
          schema: bodiesSchema,
          instructions: [
            `Write exactly ${slides.length} slide bodies in the given order with the supplied numeric IDs. Follow each title, summary and layout. Use and cite only that slide's allowedRefs, 1 to 4 of them in refs.`,
            "For title or sectionDivider give one short subtitle in points. For titleAndContent give 2 to 5 brief, concrete teaching points. For twoColumn omit points and give exactly two columns, left then right, each with a short heading naming what it covers and 1 to 3 parallel points. Otherwise omit columns.",
            ...(wantsVisual ? visualRules : [TEXT_ONLY]),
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
          suggest: () =>
            missing.length
              ? "Correct only the visuals on slide IDs " +
                missing.join(", ") +
                ". Follow the requested kind, cite its passage, copy code and formulas exactly, keep labels short, and check all numbers against the cited evidence. Keep the other slides unchanged."
              : undefined,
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
            const kept = accepted.get(position);
            if (kept) return kept;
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
            if (layout === "titleAndContent") {
              const slide = { ...base, layout, body: bullets(points) } as const;
              const suggestion = plan.visualSuggestion;
              if (!suggestion) return slide;
              const visual = checkedVisual(
                slide,
                suggestion,
                row.visual,
                row.refs.map((id) => passages[id - 1]!),
                theme,
                figures[position - 1]?.figure,
                sources,
              );
              if (!visual) {
                missing.push(position);
                return slide;
              }
              const complete = { ...slide, visual };
              accepted.set(position, complete);
              return complete;
            }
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

// Keep the Gemini wire schema structural. Zod checks all counts, lengths and
// regexes locally, including keywords that the provider does not accept.
function geminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(schema, (key, value) =>
      [
        "$schema",
        "pattern",
        "minimum",
        "maximum",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
      ].includes(key)
        ? undefined
        : value,
    ),
  );
}

// Gemini's existing transport owns quota, billing and cancellation. Its single
// in-flight request limit also applies to the parts of a long outline.
export function createGeminiSlideGeneration(
  transport: GeminiSlideTransport,
  sources: VisualSources,
) {
  return slideGeneration(
    {
      async generate({ systemInstruction, userText, jsonSchema, signal }) {
        const text = await transport(
          {
            operation: "deck",
            batchCount: 1,
            systemInstruction,
            contents: userText,
            responseMimeType: "application/json",
            responseJsonSchema: geminiSchema(jsonSchema),
          },
          signal,
        );
        return { text };
      },
    },
    sources,
    true,
  );
}
