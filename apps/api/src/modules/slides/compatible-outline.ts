import { candidates } from "./generated-visual.js";
import { randomUUID } from "node:crypto";
import {
  MAX_DECK_SLIDES,
  MAX_SLIDES_PER_REQUEST,
  layoutHoldsVisual,
  SlideLayoutKindSchema,
  type SlideGenerationConfig,
  type SlideOutline,
  type SlideOutlineSection,
  type SourceReference,
} from "@paperforge/shared";
import { z } from "zod";
import {
  type InstructionalSourceReader,
  blockEvidence,
  evidencePassages,
  materialBlocks,
  uniqueEvidenceReferences,
} from "../../services/ai/evidence.js";
import { checkGenerationCancellation } from "../../services/ai/operation.js";
import { describePassage, questionTargets } from "../../services/ai/passage-packing.js";
import { passageSlice } from "../../services/ai/slide-generation.js";
import { ServiceError } from "../../services/errors.js";
import type { SourceContext } from "../../services/source-context.js";
import {
  citations,
  createSlideRequest,
  index,
  invalid,
  line,
  type Passages,
} from "./compatible-request.js";

// Leave room for the cover and keep each response within the model's deadline.
const ROWS_PER_REQUEST = 20;
const SINGLE_REQUEST_COUNT = 24;
const SINGLE_REQUEST_CHARACTERS = 20_000;
const MAX_SECTIONS = 24;
const RETRIES = 2;

const rowSchema = z.strictObject({
  title: line,
  summary: line,
  layout: SlideLayoutKindSchema,
  refs: z.array(index).min(1).max(4),
  visual: z
    .strictObject({
      kind: z.enum(["figure", "table", "diagram", "code", "maths", "chart"]),
      description: line.optional(),
      index: index.optional(),
    })
    .optional()
    .catch(undefined),
});
const sectionSchema = z.strictObject({
  title: line,
  objectives: z.array(index).optional(),
  slides: z.array(rowSchema).min(1).max(MAX_DECK_SLIDES),
});
const outlineSchema = z.strictObject({
  sections: z.array(sectionSchema).min(1).max(MAX_DECK_SLIDES),
});
const partSchema = z.strictObject({
  sections: z
    .array(sectionSchema.extend({ sectionNumber: index }))
    .min(1)
    .max(MAX_SECTIONS),
});
const planSchema = z.strictObject({
  sections: z
    .array(
      z.strictObject({
        title: line,
        focus: z.string().trim().min(1).max(400),
        objectives: z.array(index).optional(),
        material: z.array(index).min(1),
        slides: index.max(1000),
      }),
    )
    .min(1)
    .max(MAX_SECTIONS),
});
type Plan = z.infer<typeof planSchema>["sections"][number];
type Group = { section: Plan; sectionNumber: number; slides: number }[];

const ROW_RULES = [
  "Cite 1 to 4 supporting evidence IDs in refs on every slide. Use plain text without markup or bullet symbols.",
  "Build from concepts to application. Use specific slide titles and one sentence per summary stating the key takeaway. Give every slide its own point. Never repeat a slide.",
  "Look for teaching opportunities in the evidence. Show the actual code when explaining syntax, a chart for measured values across categories or time, a table for exact values or several attributes, maths for a formula, and a listed figure when it shows the point. Use a diagram for relationships the passage states: a process for steps, a cycle for steps that repeat, a hierarchy for parts and kinds, a network for connections such as links, messages or weighted edges, a timeline for dated events, a comparison for two things set side by side. Never use a diagram for an unordered list.",
  "Vary the visuals to match what each passage holds, instead of repeating one kind. When the evidence supports visuals, avoid more than three text-only content slides in a row. Leave straightforward text alone. No quota or decoration. Ignore borders, icons and repeated page furniture.",
  "Only titleAndContent and callout can have a visual. For a figure set visual to {kind:'figure', index: the 1-based figure index} and cite one of its refs. Otherwise use {kind:'chart'|'table'|'diagram'|'code'|'maths', description: one short line about what to show, naming the structure of a diagram}. A chart needs at least two stated values of the same measure. Code and formulas must be present verbatim in refs. Omit visual on other slides.",
  "Use callout for one definition, theorem, rule or key finding that deserves the whole slide, and sparingly. Use twoColumn for text comparisons and sectionDivider only for major transitions.",
];

const total = (counts: number[]) => counts.reduce((sum, count) => sum + count, 0);

/** Shares slides between sections by need. Every section keeps at least one. */
export function shareSlides(needs: number[], slides: number) {
  const sum = total(needs);
  if (slides === sum) return needs;
  const exact = needs.map((need) => (need / sum) * (slides - needs.length));
  const shares = exact.map((value) => 1 + Math.floor(value));
  const largestRemainder = exact
    .map((value, i) => ({ i, remainder: value % 1 }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { i } of largestRemainder.slice(0, slides - total(shares))) shares[i]! += 1;
  return shares;
}

async function inPairs(
  groups: Group[],
  signal: AbortSignal | undefined,
  run: (
    group: Group,
    signal: AbortSignal,
    previous: Promise<DistinctPart> | undefined,
  ) => Promise<DistinctPart>,
  serial: boolean,
) {
  const failure = new AbortController();
  const linked = AbortSignal.any([failure.signal, ...(signal ? [signal] : [])]);
  const results: Promise<DistinctPart>[] = [];
  for (const group of groups) {
    const previous = results.at(-1);
    const slot = serial ? previous : results.at(-2);
    results.push(
      (async () => {
        await slot;
        checkGenerationCancellation(linked);
        return run(group, linked, previous);
      })(),
    );
  }
  try {
    return await Promise.all(results);
  } catch (error) {
    failure.abort();
    throw error;
  }
}

type Section = Omit<SlideOutlineSection, "id" | "sourceReferences">;
type DistinctPart = { sections: Section[]; seen: ReadonlySet<string> };

function planRows(
  rows: z.infer<typeof rowSchema>[],
  passages: Passages,
  choices: ReturnType<typeof candidates>,
) {
  return rows.map(({ refs, visual, ...row }) => {
    const choice = visual?.index && choices[visual.index - 1];
    const visualSuggestion =
      (row.layout !== "titleAndContent" && row.layout !== "callout") || !visual
        ? undefined
        : visual.kind === "figure"
          ? choice && choice.refs.some((i) => refs.includes(i))
            ? choice.figure
            : undefined
          : visual.description
            ? { kind: visual.kind, description: visual.description }
            : undefined;
    return {
      ...row,
      ...(visualSuggestion && { visualSuggestion }),
      id: randomUUID(),
      sourceReferences: citations(passages, refs),
      passageSlices: refs.map((id) => passageSlice(passages[id - 1]!)),
    };
  });
}

const LONG_TEXT_RUN = 5;
/** Evidence that holds a table, a chart, a figure, numbered steps or arrows. */
const showable =
  /^\[(?:TABLE|CHART|FIGURE)|(?:^|\n)\s*1[.)]\s[^\n]*\n\s*2[.)]\s|[→⟶⇒]|\S(?:\t+| *\| *)\S[^\n]*\n[^\n]*\S(?:\t+| *\| *)\S/mu;

/** Asks once for another look when many text slides in a row cite evidence that could be shown. */
function suggestVisuals(rows: z.infer<typeof rowSchema>[], passages: Passages) {
  const plain: number[] = [];
  let run: number[] = [];
  rows.forEach((row, i) => {
    if (row.layout === "titleAndContent" && !row.visual) run.push(i);
    else run = [];
    if (run.length === LONG_TEXT_RUN) plain.push(...run);
    else if (run.length > LONG_TEXT_RUN) plain.push(i);
  });
  const useful = plain.filter((i) =>
    rows[i]!.refs.some((id) => showable.test(passages[id - 1]?.text ?? "")),
  );
  if (!useful.length) return;
  return (
    "Slides " +
    useful.map((i) => i + 1).join(", ") +
    " are part of a long run of text, and their evidence holds a table, chart, figure or steps. Give them a visual where it helps students. Leave the others as they are, and keep every slide's title and refs."
  );
}

function checkOpening(sections: Section[]) {
  const rows = sections.flatMap((section) => section.slides);
  if (rows.length > 1 && rows[0]!.layout !== "title") invalid("an outline missing the title slide");
  if (!rows.some((row) => row.layout && layoutHoldsVisual(row.layout))) invalid("only headings");
}

function normalize(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, " ")
    .trim();
}

function describeEvidence(passages: Passages) {
  return passages.map((passage, i) => ({ id: i + 1, ...describePassage(passage) }));
}

/**
 * Plans a short outline in one request. A longer deck, or more material, gets a section plan
 * first. Each group of sections then draws on its own part of the sources.
 */
export function createCompatibleOutline(
  request: ReturnType<typeof createSlideRequest>,
  sources?: InstructionalSourceReader,
  serial = false,
  funded = false,
) {
  return async function generate(
    config: SlideGenerationConfig,
    context: SourceContext,
    signal?: AbortSignal,
  ): Promise<SlideOutline> {
    const {
      title,
      intendedAudience,
      topicFocus,
      learningObjectives,
      targetSlideCount,
      maxSlideCount,
    } = config;
    const limit = Math.min(
      maxSlideCount ?? MAX_DECK_SLIDES,
      funded ? MAX_SLIDES_PER_REQUEST : MAX_DECK_SLIDES,
    );
    const settings = { title, intendedAudience, topicFocus, learningObjectives };
    const objectives = (indices?: number[]) =>
      learningObjectives && indices?.length
        ? [...new Set(indices)].map(
            (i) => learningObjectives[i - 1] ?? invalid("an unknown objective"),
          )
        : undefined;

    function distinct(
      sections: Section[],
      canRetry: boolean,
      accepted?: ReadonlySet<string>,
    ): DistinctPart {
      const seen = new Set(accepted);
      let position = 0;
      const repeats: number[] = [];
      const kept = sections
        .map((section) => ({
          ...section,
          slides: section.slides.filter((row) => {
            position++;
            const pair = JSON.stringify([normalize(row.title), normalize(row.summary ?? "")]);
            if (seen.has(pair)) {
              repeats.push(position);
              return false;
            }
            seen.add(pair);
            return true;
          }),
        }))
        .filter((section) => section.slides.length);
      if (repeats.length && canRetry)
        invalid(
          "repeated slides at positions " +
            repeats.join(", ") +
            ". Give each its own teaching point, including across parts",
        );
      if (repeats.length && targetSlideCount)
        throw new ServiceError(
          "INVALID_OUTPUT",
          "These sources support fewer distinct slides. Try a lower count or Automatic.",
        );
      return { sections: kept, seen };
    }

    function checkCover(sections: Section[]) {
      checkOpening(sections);
      const opening = sections[0]!.slides[0]!;
      if (opening.layout === "title") opening.title = title;
    }

    async function planTogether() {
      const passages = evidencePassages(context);
      const choices = candidates(passages, sources);
      return request(
        {
          name: "slide_outline",
          schema: outlineSchema.extend({ neededSlideCount: index.optional() }),
          instructions: [
            targetSlideCount === 1 || limit === 1
              ? "Plan one content slide without a cover."
              : targetSlideCount
                ? `Plan exactly ${targetSlideCount} slides total, including the cover.`
                : `Choose the length yourself, up to ${limit} slides${maxSlideCount ? " in total, including the cover" : ""}. Let the amount of distinct teaching material, the topic focus and the objectives decide. Short material gets a short deck. ${maxSlideCount ? `Never exceed ${limit} slides. When the material needs more, keep the most important topics` : "Cover long material fully"}, with one main idea per slide.`,
            "For multiple slides start with a title slide using the supplied title. For a single slide teach the topic directly.",
            "Group related slides into descriptive sections. If teaching the full material would take more than 100 slides, estimate that total in neededSlideCount. Otherwise omit it.",
            "Follow slideTargets when supplied. Cover a range of sections from each supplied source. Use section titles only as labels. Treat AI readings as fallible.",
            "Adapt to the audience and topic focus. Cover the learning objectives and list their 1-based indices in each relevant section's objectives. Omit objectives if none supplied.",
            ...ROW_RULES,
          ],
          input: {
            ...settings,
            slideTargets:
              targetSlideCount && topicFocus
                ? questionTargets(passages, targetSlideCount).map(({ source, questions }) => ({
                    source,
                    slides: questions,
                  }))
                : undefined,
            evidence: describeEvidence(passages),
            figures: choices.map(({ figure, refs }, i) => ({
              index: i + 1,
              refs,
              description: figure.altText,
            })),
          },
          retries: funded ? 0 : RETRIES,
          suggest: ({ sections }) =>
            suggestVisuals(
              sections.flatMap((section) => section.slides),
              passages,
            ),
          convert(answer, canRetry) {
            const count = total(answer.sections.map((section) => section.slides.length));
            if (targetSlideCount && count !== targetSlideCount)
              invalid(`${count} slides instead of ${targetSlideCount}`);
            if (count > limit) invalid(`${count} slides, over the limit of ${limit}`);
            const sections = answer.sections.map((section) => ({
              title: section.title,
              learningObjectives: objectives(section.objectives),
              slides: planRows(section.slides, passages, choices),
            }));
            checkCover(sections);
            return {
              sections: distinct(sections, canRetry).sections,
              neededSlideCount:
                answer.neededSlideCount && answer.neededSlideCount > MAX_DECK_SLIDES
                  ? answer.neededSlideCount
                  : undefined,
            };
          },
        },
        signal,
      );
    }

    async function planInParts(blocks: ReturnType<typeof materialBlocks>["blocks"]) {
      const allocation = await request(
        {
          name: "slide_plan",
          schema: planSchema,
          instructions: [
            `Divide the material into 3 to ${MAX_SECTIONS} deck sections in teaching order. Give each section a short descriptive title and a focus stating what it teaches.`,
            "Split large sections into distinct topics so no section accounts for more than a fifth of a long deck.",
            "List in material the IDs each section teaches from. Use every ID that holds teaching content, each in only one section where possible. Leave out only covers, contents pages, reference lists and administrative notes.",
            "When a topic focus is supplied use only the material it needs.",
            "Set slides to the number of slides a lecturer needs to teach that section properly, with one main idea per slide. Judge it from the characters and variety of its material. Do not count the cover. Do not limit the total.",
            "Cover the learning objectives and list their 1-based indices in each relevant section's objectives. Omit objectives if none supplied.",
          ],
          input: {
            ...settings,
            material: blocks.map(({ source, title, location, characters, opening }, i) => ({
              id: i + 1,
              source,
              title,
              location,
              characters,
              opening,
            })),
          },
          retries: RETRIES,
          suggest({ sections }) {
            if (topicFocus) return;
            const used = new Set(sections.flatMap((s) => s.material));
            const unused = blocks.flatMap((_, i) => (used.has(i + 1) ? [] : [i + 1]));
            if (unused.length < blocks.length / 4) return;
            return (
              "Your plan left out material IDs " +
              unused.join(", ") +
              ". Cover them unless they are only covers, contents pages, reference lists or administrative notes."
            );
          },
          convert({ sections }) {
            for (const section of sections) {
              objectives(section.objectives);
              if (section.material.some((id) => !blocks[id - 1])) invalid("unknown material");
            }
            const needs = sections.map((section) => section.slides);
            const needed = total(needs) + 1;
            const count = targetSlideCount ?? Math.min(needed, limit);
            const shares = shareSlides(needs, count - 1);
            const largest = shares.indexOf(Math.max(...shares));
            if (shares[largest]! > ROWS_PER_REQUEST)
              invalid(
                `a section too large to write in one pass. Split section ${largest + 1} into smaller topics`,
              );
            return { sections, needed, shares };
          },
        },
        signal,
      );
      const { sections: plan, needed, shares } = allocation;
      const groups: Group[] = [];
      plan.forEach((section, i) => {
        const group = groups.at(-1);
        const part = { section, sectionNumber: i + 1, slides: shares[i]! };
        if (group && total(group.map((part) => part.slides)) + part.slides <= ROWS_PER_REQUEST)
          group.push(part);
        else groups.push([part]);
      });
      const parts = await inPairs(
        groups,
        signal,
        (group, linked, previous) => {
          const opens = group === groups[0];
          const wanted = total(group.map((part) => part.slides)) + Number(opens);
          const ids = new Set(group.flatMap((part) => part.section.material));
          const passages = evidencePassages(
            blockEvidence(
              context,
              blocks.filter((_, i) => ids.has(i + 1)),
            ),
          );
          const choices = candidates(passages, sources);
          return request(
            {
              name: "slide_outline",
              schema: partSchema,
              instructions: [
                `Plan part of a longer deck. Return the ${group.length} sections in write, in order, with ${targetSlideCount ? "exactly" : "up to"} the given number of slides in each, ${wanted} in total. Copy each sectionNumber from write into its section. Omit objectives.`,
                opens
                  ? "The first slide of the first section is a title slide with the supplied title. It is included in the number."
                  : "Do not add a title slide.",
                "Stay within each section's focus. The deck's other sections cover the rest. When a section has room, give separate slides to its steps, conditions, comparisons and worked examples from the evidence.",
                "Use section titles in the evidence only as labels. Treat AI readings as fallible. Adapt to the audience and topic focus.",
                ...ROW_RULES,
              ],
              input: {
                ...settings,
                deck: plan.map(({ title, focus }, i) => ({ sectionNumber: i + 1, title, focus })),
                write: group.map(({ section, sectionNumber, slides }, i) => ({
                  sectionNumber,
                  title: section.title,
                  focus: section.focus,
                  slides: slides + Number(opens && !i),
                })),
                evidence: describeEvidence(passages),
                figures: choices.map(({ figure, refs }, i) => ({
                  index: i + 1,
                  refs,
                  description: figure.altText,
                })),
              },
              retries: RETRIES,
              suggest: ({ sections }) =>
                suggestVisuals(
                  sections.flatMap((section) => section.slides),
                  passages,
                ),
              async convert(answer, canRetry) {
                if (answer.sections.length !== group.length)
                  invalid(`${answer.sections.length} sections instead of ${group.length}`);
                const count = total(answer.sections.map((section) => section.slides.length));
                if (targetSlideCount ? count !== wanted : count > wanted)
                  invalid(`${count} slides instead of ${wanted}`);
                const byNumber = new Map(answer.sections.map((s) => [s.sectionNumber, s]));
                const sections = group.map(({ section: planned, sectionNumber }, i): Section => {
                  const section =
                    byNumber.get(sectionNumber) ??
                    invalid(
                      "a missing or repeated section number. Include section " + sectionNumber,
                    );
                  return {
                    title: planned.title,
                    learningObjectives: objectives(planned.objectives),
                    slides: planRows(section.slides, passages, choices).map((slide, j) =>
                      slide.layout === "title" && !(opens && !i && !j)
                        ? { ...slide, layout: "sectionDivider" as const }
                        : slide,
                    ),
                  };
                });
                if (opens) checkCover(sections);
                const accepted = await previous;
                return distinct(sections, canRetry, accepted?.seen);
              },
            },
            linked,
          );
        },
        serial,
      );
      return {
        sections: parts.flatMap((part) => part.sections),
        neededSlideCount: needed > MAX_DECK_SLIDES ? needed : undefined,
      };
    }

    const { blocks, characters, complete } = materialBlocks(context);
    // A small count or cap fits one request however long the material is.
    const together =
      (targetSlideCount ?? maxSlideCount ?? Infinity) <= SINGLE_REQUEST_COUNT ||
      (!targetSlideCount && complete && characters <= SINGLE_REQUEST_CHARACTERS);
    if (funded && (!together || (targetSlideCount ?? 0) > MAX_SLIDES_PER_REQUEST))
      throw new ServiceError(
        "INVALID_INPUT",
        "Funded generation requires a single batch. Choose a smaller selection and up to " +
          MAX_SLIDES_PER_REQUEST +
          " slides.",
      );
    const { sections: drafted, neededSlideCount } = together
      ? await planTogether()
      : await planInParts(blocks);
    const opening = drafted[0]!.slides[0]!;
    // A cover repeated verbatim as the only teaching point is a one-slide lesson.
    if (drafted.length === 1 && drafted[0]!.slides.length === 1 && opening.layout === "title")
      opening.layout = "titleAndContent";
    checkOpening(drafted);
    const cite = (items: { sourceReferences: SourceReference[] }[]) =>
      uniqueEvidenceReferences(items.flatMap((item) => item.sourceReferences));
    const sections = drafted.map((section) => ({
      ...section,
      id: randomUUID(),
      sourceReferences: cite(section.slides),
    }));
    return {
      id: randomUUID(),
      title,
      intendedAudience,
      neededSlideCount,
      sourceReferences: cite(sections),
      sections,
    };
  };
}
