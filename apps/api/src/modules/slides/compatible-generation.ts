import {
  candidates,
  alternativeKinds,
  checkedVisual,
  draftVisual,
  logVisualOutcome,
  settleVisual,
  visualEvidence,
  visualRules,
  type VisualOutcome,
  type VisualRejection,
  type VisualSlide,
  type VisualSources,
} from "./generated-visual.js";
import type { GeminiSlideTransport } from "../../services/ai/gemini-slide-transport.js";
import { ServiceError } from "../../services/errors.js";
import type { SourceContext } from "../../services/source-context.js";
import { randomUUID } from "node:crypto";
import { MAX_SLIDES_PER_REQUEST, slideVisual, type Slide } from "@paperforge/shared";
import { z } from "zod";
import {
  completeSelection,
  evidencePassages,
  uniqueEvidenceReferences,
} from "../../services/ai/evidence.js";
import { describePassage } from "../../services/ai/passage-packing.js";
import { matchesPlan, type SlideGeneration } from "../../services/ai/slide-generation.js";
import type { StructuredModelClient } from "../../services/ai/structured-model.js";
import { createCompatibleOutline } from "./compatible-outline.js";
import { citations, createSlideRequest, index, invalid, line } from "./compatible-request.js";
import { providerTitles } from "./provider-titles.js";
import { bullets, slideLines, TEXT_ONLY } from "./gemini-deck.js";
import { reconcileNotes, visualNumbers } from "./slide-notes.js";

const columnSchema = z.strictObject({ heading: line, points: z.array(line).min(1).max(3) });
const bodiesSchema = z.strictObject({
  slides: z
    .array(
      z.strictObject({
        id: index,
        visual: draftVisual,
        points: z.array(line).max(5).optional(),
        columns: z.array(columnSchema).max(2).optional(),
        statement: z.string().trim().min(1).max(240).optional(),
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
  onVisualOutcome?: (outcome: VisualOutcome) => void,
) {
  return slideGeneration(model, sources, false, false, onVisualOutcome);
}

function slideGeneration(
  model: Pick<StructuredModelClient, "generate"> | undefined,
  sources?: VisualSources,
  serial = false,
  funded = false,
  onVisualOutcome: (outcome: VisualOutcome) => void = logVisualOutcome,
): SlideGeneration {
  const request = createSlideRequest(model);
  const planOutline = createCompatibleOutline(request, sources, serial, funded);
  return {
    generateSlideOutline({ config, instructionalSources }, options) {
      return planOutline(config, instructionalSources, options?.signal);
    },

    async generateSlideDeck({ outline, otherSlides, theme, instructionalSources }, options) {
      const plans = outline.sections.flatMap((s) => s.slides);
      const passages = evidencePassages(
        instructionalSources,
        plans.some((p) => p.visualSuggestion?.kind === "code"),
      );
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
      const evidence = (
        wantsVisual ? visualEvidence(passages, sources) : passages.map(describePassage)
      ).map((passage, i) => ({ id: i + 1, ...passage }));
      type Row = z.infer<typeof bodiesSchema>["slides"][number];
      const missing = new Map<number, Row>();
      const lostFigures = new Set<number>();
      let canCorrect = false;
      const sections = await request(
        {
          name: "slide_bodies",
          schema: bodiesSchema,
          instructions: [
            `Write exactly ${slides.length} slide bodies in the given order with the supplied numeric IDs. Follow each title, summary and layout. Use and cite only that slide's allowedRefs, 1 to 4 of them in refs.`,
            "For title or sectionDivider give one short subtitle in points. For titleAndContent give 2 to 5 brief, concrete teaching points. Omit its points only when its visual alone shows everything in the summary. For twoColumn omit points and give exactly two columns, left then right, each with a short heading naming what it covers and 1 to 3 parallel points. Otherwise omit columns.",
            "For callout put the one definition, theorem, rule or key finding in statement, keeping the source's conditions and terms, and give 0 to 3 short points that explain it. Otherwise omit statement.",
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
            evidence,
          },
          retries: funded ? 0 : 1,
          convert: (answer, canRetry) => {
            missing.clear();
            lostFigures.clear();
            canCorrect = canRetry;
            return build(answer.slides);
          },
        },
        options?.signal,
      );
      const alternatives = (id: number) => {
        const kind = plans[id - 1]!.visualSuggestion?.kind;
        return kind ? alternativeKinds(kind) : [];
      };
      const drafts = new Map([...missing].map(([position, row]) => [position, [row.visual]]));
      if (canCorrect && missing.size) {
        const refs = new Set([...missing.values()].flatMap((r) => r.refs));
        try {
          const corrected = await request(
            {
              name: "slide_visuals",
              schema: z.strictObject({
                slides: z
                  .array(z.looseObject({ id: index, visual: draftVisual, fallback: draftVisual }))
                  .max(missing.size),
              }),
              instructions: [
                "Correct only the failed visuals listed in slides. Return each original id with its visual. When a slide lists alternatives, also return fallback, a visual of one of those kinds or a plainer diagram that shows the same evidence. Omit visual if the evidence cannot support the requested kind. The text and citations are fixed. Keep every label and table row in source order. For tables copy the source column headings and matching cells from one table. Never combine rows or split a column. Use a blank corner header if needed.",
                ...visualRules,
              ],
              input: {
                slides: [...missing.values()].map(({ id, points, refs }) => ({
                  ...slides[id - 1],
                  points,
                  ...(alternatives(id).length && { alternatives: alternatives(id) }),
                  allowedRefs: refs,
                })),
                evidence: evidence.filter(({ id }) => refs.has(id)),
              },
              retries: 0,
              convert: ({ slides }) =>
                new Map(slides.map((row) => [row.id, [row.visual, row.fallback]])),
            },
            options?.signal,
          );
          for (const [position, row] of missing)
            drafts.set(position, [...(corrected.get(position) ?? []), row.visual]);
        } catch (error) {
          if (
            options?.signal?.aborted ||
            !(error instanceof ServiceError) ||
            !["INVALID_OUTPUT", "PROVIDER_UNAVAILABLE"].includes(error.code)
          )
            throw error;
        }
      }
      // An answer that cannot be corrected still gets the plainer forms of its own visuals.
      const built = sections.flatMap((section) => section.slides);
      for (const [position, row] of missing) {
        const slide = built[position - 1] as VisualSlide;
        const plan = plans[position - 1]!;
        if (!plan.visualSuggestion || plan.visualSuggestion.kind === "figure") continue;
        const rejections: VisualRejection[] = [];
        const suggestion = plan.visualSuggestion;
        const settle = (
          tried: Row["visual"][],
          onReject: (rejection: VisualRejection) => void = (rejection) =>
            rejections.push(rejection),
        ) =>
          settleVisual(
            tried,
            slide,
            suggestion,
            row.refs.map((id) => passages[id - 1]!),
            theme,
            undefined,
            sources,
            plan.summary,
            onReject,
          );
        const attempts = drafts.get(position)!;
        const visual = settle(attempts);
        // Say why the first draft failed, even when a corrected one settled the matter.
        if (!rejections.some(({ attempt }) => attempt === attempts.length))
          settle([row.visual], ({ kind, problem }) =>
            rejections.push({ attempt: attempts.length, kind, problem }),
          );
        if (visual) slide.visual = visual;
        onVisualOutcome({
          slide: position,
          planned: plan.visualSuggestion.kind,
          used: visual?.kind,
          rejections,
        });
        settleNotes(slide, plan, drafts.get(position)!);
      }
      for (const position of lostFigures) {
        onVisualOutcome({
          slide: position,
          planned: "figure",
          rejections: [{ attempt: 1, kind: "figure", problem: "missing" }],
        });
        settleNotes(built[position - 1] as VisualSlide, plans[position - 1]!, []);
      }
      /** The notes were written for the first draft. Keep what is still true of the slide. */
      function settleNotes(
        slide: VisualSlide,
        plan: (typeof plans)[number],
        tried: Row["visual"][],
      ) {
        const text = [slide.title, slide.subtitle ?? "", ...slideLines(slide)];
        const reconcile = (notes: string | undefined) =>
          reconcileNotes(notes, {
            written: [plan.visualSuggestion!.kind],
            // The notes came with the first draft, which is tried last.
            before: tried.at(-1),
            visual: slide.visual,
            text,
            removed: tried.flatMap((draft) => (draft ? visualNumbers(draft) : [])),
            rejected: true,
          });
        // The approved summary and the slide's own points need no visual and add no new facts.
        slide.speakerNotes =
          reconcile(slide.speakerNotes) ??
          reconcile(plan.summary) ??
          slideLines(slide).join("\n").trim();
      }
      function check(slide: VisualSlide, row: Row, draft: Row["visual"]) {
        const plan = plans[row.id - 1]!;
        return checkedVisual(
          slide,
          plan.visualSuggestion!,
          draft,
          row.refs.map((id) => passages[id - 1]!),
          theme,
          figures[row.id - 1]?.figure,
          sources,
          plan.summary,
        );
      }
      function build(rows: Row[]) {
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
            const withVisual = (slide: VisualSlide): Slide => {
              const suggestion = plan.visualSuggestion;
              if (!suggestion) return slide;
              const visual = check(slide, row, row.visual);
              if (!visual) {
                if (suggestion.kind === "figure") lostFigures.add(position);
                else missing.set(position, row);
              }
              return visual ? { ...slide, visual } : slide;
            };
            if (layout === "twoColumn") {
              const [left, right] = columns;
              if (!left || !right || points.length) invalid("an invalid comparison");
              return withVisual({
                ...base,
                layout,
                leftColumn: { heading: left.heading, content: bullets(left.points) },
                rightColumn: { heading: right.heading, content: bullets(right.points) },
              });
            }
            if (columns.length) invalid("unexpected columns");
            if (layout === "callout") {
              const [first, ...others] = points;
              const statement = row.statement ?? first ?? invalid("an empty callout");
              const explanation = row.statement ? points : others;
              return withVisual({
                ...base,
                layout,
                statement,
                ...(explanation.length && { explanation: bullets(explanation) }),
              });
            }
            if (layout === "titleAndContent") {
              const slide = { ...base, layout, body: bullets(points) };
              const shown = withVisual(slide);
              if (points.length || slideVisual(shown)) return shown;
              // The visual was missing or failed its checks, so the approved summary is the text.
              const summary = plan.visualSuggestion && plan.summary?.trim();
              return { ...slide, body: bullets([summary || invalid("an empty slide")]) };
            }
            if (!points.length) invalid("an empty slide");
            if (points.length !== 1) invalid("more than one subtitle");
            return { ...base, layout, subtitle: points[0] };
          });
          return {
            id: randomUUID(),
            outlineSectionId: section.id,
            title: section.title,
            learningObjectives: section.learningObjectives,
            sourceReferences: uniqueEvidenceReferences([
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

interface TransportInput {
  write?: { slides: number }[];
  slides?: unknown[];
}

/** Lets a structured slide request use the shared slide transport. */
export function transportModel(
  transport: GeminiSlideTransport,
  protectTitles: ReturnType<typeof providerTitles>,
  slideCount: (schemaName: string, input: TransportInput) => number | undefined,
): Pick<StructuredModelClient, "generate"> {
  return {
    async generate({ systemInstruction, userText, jsonSchema, signal, schemaName }) {
      const input = JSON.parse(userText);
      const text = await transport(
        {
          operation: "deck",
          batchCount: 1,
          slideCount: slideCount(schemaName, input),
          systemInstruction,
          contents: JSON.stringify(input, protectTitles),
          responseMimeType: "application/json",
          responseJsonSchema: geminiSchema(jsonSchema),
        },
        signal,
      );
      return { text };
    },
  };
}

// Gemini's existing transport owns quota, billing and cancellation. Its single
// in-flight request limit also applies to the parts of a long outline.
export function createGeminiSlideGeneration(
  transport: GeminiSlideTransport,
  sources: VisualSources,
  freeTier = false,
): SlideGeneration {
  function action(context: SourceContext, slideCount?: number) {
    const protectTitles = providerTitles(
      completeSelection(context).sources.map(({ document }) => document.fileName),
    );
    return slideGeneration(
      transportModel(transport, protectTitles, (schemaName, input) =>
        schemaName === "slide_plan"
          ? undefined
          : (input.write?.reduce((sum, group) => sum + group.slides, 0) ??
            input.slides?.length ??
            slideCount),
      ),
      sources,
      true,
      !freeTier,
    );
  }
  return {
    generateSlideOutline(input, options) {
      const { targetSlideCount, maxSlideCount } = input.config;
      // The transport sizes at most 60 slides per request. A funded outline never holds more than
      // its single writing batch.
      const cap = maxSlideCount && Math.min(maxSlideCount, freeTier ? 60 : MAX_SLIDES_PER_REQUEST);
      return action(input.instructionalSources, targetSlideCount ?? cap).generateSlideOutline(
        input,
        options,
      );
    },
    async generateSlideDeck(input, options) {
      if (!freeTier && input.otherSlides?.length)
        throw new ServiceError("INVALID_INPUT", "Funded slide writing requires a single batch.");
      const count = input.outline.sections.flatMap((s) => s.slides).length;
      return action(input.instructionalSources, count).generateSlideDeck(input, options);
    },
  };
}
