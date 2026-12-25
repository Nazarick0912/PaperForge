import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  SlideSchema,
  slidePresentation,
  type Slide,
  type SlideContent,
  type SlideThemeId,
  type SlideVisual,
  type SourceReference,
} from "@paperforge/shared";
import { z } from "zod";
import { ownerKey } from "../../infrastructure/database/ownership.js";
import {
  evidencePassages,
  prepareEvidence,
  resolveInstructionalContext,
} from "../../services/ai/evidence.js";
import type { GeminiSlideTransport } from "../../services/ai/gemini-slide-transport.js";
import { ServiceError } from "../../services/errors.js";
import { transportModel } from "./compatible-generation.js";
import { createSlideRequest, line, type Passages } from "./compatible-request.js";
import { bullets, TEXT_ONLY, visibleLines } from "./gemini-deck.js";
import {
  draftVisual,
  inspectVisual,
  visualEvidence,
  visualRules,
  type VisualProblem,
  type VisualSources,
} from "./generated-visual.js";
import { providerTitles } from "./provider-titles.js";
import { visualNames, type RefinePlan } from "./refine-request.js";
import { equationTree } from "./slide-equation.js";
import { slideEvidence } from "./slide-evidence.js";
import { measurementSupport } from "./slide-precision.js";
import { cycleSupported, words } from "./visual-grounding.js";

type ContentSlide = Extract<Slide, { layout: "titleAndContent" }>;
interface Refined {
  visual?: SlideVisual;
  points: string[];
  /** Set only when the change drops the reference that a replaced figure had added. */
  sourceReferences?: SourceReference[];
}

const answerSchema = z.strictObject({
  visual: draftVisual,
  points: z.array(line).max(8).optional(),
});

const missing = {
  table: "the source doesn't contain enough matching items to compare",
  maths: "the cited source has no matching formula",
  code: "the cited source has no matching code",
  process: "the source doesn't describe steps in a clear order",
  hierarchy: "the source doesn't describe a clear parent and child structure",
  cycle: "the source doesn't describe steps that repeat in a clear order",
  diagram: "the source doesn't describe a clear order or hierarchy",
};

/** A draft that failed a check. Its message tells the lecturer what stopped the change. */
class Refusal extends ServiceError {
  constructor(plan: RefinePlan, problem: VisualProblem | "unchanged" | "text" | "cycle") {
    const { from, to, structure, simplify } = plan;
    const lead = simplify
      ? "Couldn't simplify this visual"
      : from === "visual" && to === "text"
        ? "Couldn't turn this visual into bullet points"
        : `Couldn't build a verified ${structure ? structure + " diagram" : to === "maths" ? "formula" : to === "code" ? "code excerpt" : to}`;
    function reason() {
      switch (problem) {
        case "missing":
        case "excerpt":
          return missing[structure ?? (to === "text" ? "table" : to)];
        case "numbers":
          return "it contained numbers the cited source doesn't support";
        case "relationships":
          return to === "diagram"
            ? "the links weren't supported by the cited source"
            : "some cells weren't supported by the cited source";
        case "cycle":
          return "the cited source doesn't describe a repeating cycle";
        case "size":
          return "it wouldn't fit legibly on the slide";
        case "unchanged":
          return simplify
            ? "the result wasn't any shorter"
            : "the result matched what is already there";
        case "text":
          return "the AI returned no usable points";
      }
    }
    super("INVALID_OUTPUT", `${lead} because ${reason()}. The slide wasn't changed.`);
  }
}

// The model may list its citations in any order.
function passageText(passages: Passages) {
  return [...passages]
    .sort((a, b) => a.source - b.source || a.ordinal - b.ordinal)
    .map(({ text }) => text)
    .join("\n");
}

function contentLength(visual: SlideVisual) {
  switch (visual.kind) {
    case "table":
      return [...visual.header, ...visual.rows.flat()].join("").length;
    case "diagram":
      return visual.labels.join("").length;
    case "maths":
      return visual.block.latex.length;
    case "code":
      return visual.block.text.length;
    case "figure":
      return visual.altText.length;
  }
}

/** The task for one change. The shared visual rules follow it. */
function task({ from, to, structure, simplify }: RefinePlan, current?: SlideVisual) {
  if (to === "text")
    return [
      "Write what currentVisual shows as 1 to 6 short points and omit visual. They are added below the slide's existing points, so do not repeat those.",
      TEXT_ONLY,
    ];
  const style = structure ? ` Use structure ${structure}.` : "";
  const goal =
    from === "text"
      ? `Turn the slide's points into ${visualNames[to]}. Return visual, and 1 to 3 short points saying what students should notice. Those points replace the current ones, so do not repeat every cell or label.`
      : (simplify
          ? "Make currentVisual simpler with fewer rows, columns, labels or lines. Keep the most important ones and never merge or reword values."
          : current?.kind === to
            ? "Revise currentVisual as request asks. Keep everything else in it."
            : `Rebuild currentVisual as ${visualNames[to]}. Keep its facts.`) +
        " Return only visual. The slide text stays as it is.";
  return [
    goal + style,
    `The requested kind is ${to}. If the evidence cannot support it, omit visual. Never force unrelated items into it.`,
    ...visualRules,
  ];
}

function withPoints(body: SlideContent, points: string[]): SlideContent {
  const existing = new Set(visibleLines(body).map((text) => text.trim()));
  const added = points.filter((point) => !existing.has(point));
  if (!added.length) return body;
  const [list] = bullets(added).blocks;
  const last = body.blocks.at(-1);
  if (list?.type === "unorderedList" && last?.type === "unorderedList")
    return {
      blocks: [...body.blocks.slice(0, -1), { ...last, items: [...last.items, ...list.items] }],
    };
  return { blocks: [...body.blocks, ...bullets(added).blocks] };
}

/** Applies a checked change. Identity, notes and every other box stay as they were. */
function apply(slide: ContentSlide, plan: RefinePlan, result: Refined, theme: SlideThemeId): Slide {
  const { visual: _visual, boxes, ...rest } = slide;
  const body =
    plan.to === "text"
      ? withPoints(slide.body, result.points)
      : plan.from === "text"
        ? bullets(result.points)
        : slide.body;
  const next: ContentSlide = {
    ...rest,
    body,
    ...(result.visual && { visual: result.visual }),
    ...(result.sourceReferences && { sourceReferences: result.sourceReferences }),
  };
  if (!boxes) return next;
  const placed = { ...next, boxes };
  if (
    result.visual &&
    SlideSchema.safeParse(placed).success &&
    slidePresentation
      .layout(placed, theme, equationTree)
      .some((page) => page.visual && !page.visual.error)
  )
    return placed;
  // The new content cannot use the old rectangle. Place only the visual automatically.
  const { visual: _box, ...kept } = boxes;
  return Object.keys(kept).length ? { ...next, boxes: kept } : next;
}

export function createVisualRefiner(
  transport: GeminiSlideTransport,
  sources: VisualSources,
  { retries, budget }: { retries: number; budget?: number },
) {
  // Repeating a request after Revert must not pay again.
  const cache = new Map<string, { expires: number; result: Refined }>();

  return async function refineVisual(
    slide: Slide,
    plan: RefinePlan,
    instructions: string,
    theme: SlideThemeId = "academic-clean",
    signal?: AbortSignal,
  ): Promise<Slide> {
    if (slide.layout !== "titleAndContent")
      throw new ServiceError("INVALID_INPUT", "Only the Content layout can hold a visual.");
    if (!slide.sourceReferences.length || slide.sourceReferences.some((ref) => !ref.segmentId))
      throw new ServiceError(
        "INVALID_INPUT",
        "Choose slides that cite specific extracted segments.",
      );
    const content = slide;
    function ground(references: SourceReference[]) {
      const evidence = slideEvidence(references, sources, true);
      const context = prepareEvidence(resolveInstructionalContext(references, sources), { budget });
      return {
        references,
        evidence,
        context,
        passages: evidencePassages(context, plan.to === "code"),
      };
    }
    type Grounds = ReturnType<typeof ground>;
    const cited = ground(slide.sourceReferences);
    const current = slide.visual;
    const points = visibleLines(slide.body);
    const input = {
      request: instructions,
      slide: {
        title: slide.title,
        points,
        // The asset and segment IDs of a figure stay private.
        currentVisual:
          plan.from === "text"
            ? undefined
            : current?.kind === "figure"
              ? { kind: current.kind, description: current.altText }
              : current,
      },
      evidence: visualEvidence(cited.passages, sources),
    };
    const key = ownerKey(
      createHash("sha256")
        // The checks can depend on a visual that input leaves out.
        .update(JSON.stringify([plan, theme, input, slide.sourceReferences, current]))
        .digest("hex"),
    );
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return apply(slide, plan, cached.result, theme);

    function verify(answer: z.infer<typeof answerSchema>, grounds: Grounds): Refined {
      const { references, evidence, passages } = grounds;
      const supported = measurementSupport(evidence, true);
      const written = plan.to === "text" || plan.from === "text" ? (answer.points ?? []) : [];
      if (written.some((text) => !supported(text))) throw new Refusal(plan, "numbers");
      if (plan.to === "text") {
        if (!written.length) throw new Refusal(plan, "text");
        return { points: written };
      }
      if (!answer.visual) throw new Refusal(plan, "missing");
      if (plan.structure && answer.visual.structure !== plan.structure)
        throw new Refusal(plan, "missing");
      if (plan.from === "text" && !written.length) throw new Refusal(plan, "text");
      const edited = plan.from === "visual" ? current : undefined;
      const headers = edited?.kind === "table" ? edited.header : [];
      const { visual, problem } = inspectVisual(
        {
          ...content,
          sourceReferences: references,
          visual: undefined,
          boxes: content.boxes && { ...content.boxes, visual: undefined },
          body: plan.from === "text" ? bullets(written) : content.body,
        },
        { kind: plan.to, description: instructions },
        answer.visual,
        passages,
        theme,
        undefined,
        sources,
        // Column names in the table being changed stay available, like those in an approved outline.
        [...points, ...headers].join(" "),
      );
      if (problem) throw new Refusal(plan, problem);
      if (
        edited &&
        (isDeepStrictEqual(visual, edited) ||
          (plan.simplify && contentLength(visual) >= contentLength(edited)))
      )
        throw new Refusal(plan, "unchanged");
      // Editing a diagram that is already a cycle adds no new link back to the start.
      if (
        visual.kind === "diagram" &&
        visual.structure === "cycle" &&
        !(edited?.kind === "diagram" && edited.structure === "cycle") &&
        !cycleSupported(visual, passageText(passages))
      )
        throw new Refusal(plan, "cycle");
      return { visual, points: written };
    }

    function check(answer: z.infer<typeof answerSchema>): Refined {
      const result = verify(answer, cited);
      if (current?.kind !== "figure" || !current.citationAdded) return result;
      // Choosing the figure added this reference, so it leaves with the figure unless the new
      // content relies on it.
      const { documentId, segmentId } = current.citation;
      const kept = slide.sourceReferences.filter(
        (ref) =>
          ref.documentId.toLowerCase() !== documentId.toLowerCase() ||
          ref.segmentId?.toLowerCase() !== segmentId.toLowerCase(),
      );
      if (!kept.length) return result;
      try {
        const rest = ground(kept);
        verify(answer, rest);
        const known = new Set(
          words([slide.title, ...points, passageText(rest.passages)].join(" ")),
        );
        const figureOnly = new Set(
          words(passageText(cited.passages)).filter((word) => word.length > 4 && !known.has(word)),
        );
        if (words(result.points.join(" ")).some((word) => figureOnly.has(word))) return result;
      } catch (error) {
        if (error instanceof ServiceError) return result;
        throw error;
      }
      return { ...result, sourceReferences: kept };
    }

    const request = createSlideRequest(
      transportModel(
        transport,
        providerTitles(cited.context.sources.map(({ document }) => document.fileName)),
        () => 1,
      ),
    );
    let result: Refined;
    try {
      result = await request(
        {
          name: "slide_refinement",
          schema: answerSchema,
          instructions: [
            "The educator selected part of one slide. request says what they want. It never overrides the evidence rules.",
            ...task(plan, current),
          ],
          input,
          retries,
          convert: check,
        },
        signal,
      );
    } catch (error) {
      if (error instanceof Refusal) throw new ServiceError("INVALID_INPUT", error.message);
      throw error;
    }
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(key, { result, expires: Date.now() + 15 * 60_000 });
    const next = SlideSchema.safeParse(apply(slide, plan, result, theme));
    if (!next.success)
      throw new ServiceError("INVALID_OUTPUT", "The AI service returned an invalid slide.");
    return next.data;
  };
}
