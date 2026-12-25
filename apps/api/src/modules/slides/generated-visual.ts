import {
  slideFigures,
  SlideVisualSchema,
  slidePresentation,
  type Slide,
  type SlideFigure,
  type SlideThemeId,
  type SlideVisual,
  type SlideVisualSuggestion,
} from "@paperforge/shared";
import { z } from "zod";
import {
  uniqueEvidenceReferences,
  type InstructionalSourceReader,
} from "../../services/ai/evidence.js";
import { describePassage } from "../../services/ai/passage-packing.js";
import { covers } from "../../services/ai/slide-generation.js";
import type { Passages } from "./compatible-request.js";
import { slideEvidence } from "./slide-evidence.js";
import { equationTree } from "./slide-equation.js";
import { approximateNumbers } from "./slide-precision.js";
import { containsFormula, relationshipsSupported } from "./visual-grounding.js";
import { visualMeasurementsSupported } from "./visual-evidence.js";

export type VisualSources = InstructionalSourceReader & {
  readVisualAsset?: (documentId: string, assetId: string) => { kind: string };
};

export function candidates(passages: Passages, sources?: InstructionalSourceReader) {
  const ids = new Set(passages.flatMap((p) => p.references.map((r) => r.documentId.toLowerCase())));
  const choices: { figure: SlideFigure; refs: number[] }[] = [];
  for (const id of ids) {
    const document = sources?.get(id)?.document;
    if (!document) continue;
    for (const { asset, citation, reading } of slideFigures(document)) {
      const refs = passages.flatMap((p, i) =>
        p.references.some((r) => covers(r, citation)) ? [i + 1] : [],
      );
      if (refs.length)
        choices.push({
          refs,
          figure: {
            kind: "figure",
            assetId: asset.id,
            citation,
            altText: reading.replace(/\s+/gu, " ").trim().slice(0, 240),
          },
        });
    }
  }
  return choices;
}

export function visualEvidence(passages: Passages, sources?: InstructionalSourceReader) {
  const references = uniqueEvidenceReferences(passages.flatMap((p) => p.references));
  const items = sources ? slideEvidence(references, sources, true) : [];
  return passages.map((passage) => {
    const cited = items.filter(({ reference }) =>
      passage.references.some((r) => covers(r, reference)),
    );
    const numbers = approximateNumbers(cited, passage.text);
    return {
      ...describePassage(passage),
      ...(numbers.length && { approximateNumbers: numbers }),
    };
  });
}

// A malformed visual can cost a retry, never the valid text in its batch.
export const draftVisual = z
  .strictObject({
    header: z.array(z.string()).optional(),
    rows: z.array(z.array(z.string())).optional(),
    structure: z.enum(["process", "cycle", "hierarchy"]).optional(),
    labels: z.array(z.string()).optional(),
    links: z.array(z.strictObject({ from: z.int(), to: z.int() })).optional(),
    latex: z.string().optional(),
    code: z.string().optional(),
  })
  .optional()
  .catch(undefined);

export const visualRules = [
  "Write each visual with its explanation. Explain what students should notice and why it matters in short points that also stand alone. Never point at a missing image. Omit visual unless requested.",
  "For a figure cite the supplied figure evidence ID and omit visual. PaperForge adds the selected image.",
  "For other requests provide visual as an object with ONLY the fields for that kind. Use only the cited passages. Copy numbers, signs, units and precision exactly.",
  "Write ≈ before a number only if the passage lists it in approximateNumbers or already marks it with ≈ or ~. An entry such as 3 (minutes) covers only that unit or column. Copy every other number without ≈, even from an AI-read passage.",
  "Table: header (2–5 strings, at least one nonblank, leave the corner empty if the source does) and rows (1–8 arrays of matching width). Keep cells brief, at most 80 characters each and 1100 total. Keep each measurement with its source row label and original units. Copy header words from the evidence or approved outline. Use only words present in cited passages for all cell values.",
  "Diagram: structure (process, cycle or hierarchy), labels (2–8 verbatim source phrases, each at most 40 characters), links (objects with zero-based from and to). Make one chain or closed ring in the order the cited passage presents, or a rooted tree with each parent and child named together.",
  "Code: code is one short continuous excerpt of complete lines copied verbatim from a cited passage including indentation and newlines. No fences, no rewriting. Maths: latex is one short formula copied from evidence without delimiters.",
];

/** Why a drafted visual was turned down. */
export type VisualProblem = "missing" | "excerpt" | "numbers" | "relationships" | "size";

/** Checks a drafted visual against the cited passages and the slide, and names what failed. */
export function inspectVisual(
  slide: Extract<Slide, { layout: "titleAndContent" }>,
  plan: SlideVisualSuggestion,
  draft: z.infer<typeof draftVisual>,
  cited: Passages,
  theme: SlideThemeId,
  figure?: SlideFigure,
  sources?: VisualSources,
  summary?: string,
): { visual: SlideVisual; problem?: undefined } | { visual?: undefined; problem: VisualProblem } {
  const { kind } = plan;
  const candidate =
    kind === "figure"
      ? figure
      : kind === "code"
        ? { kind, block: { type: "codeBlock", text: draft?.code } }
        : kind === "maths"
          ? { kind, block: { type: "blockMath", latex: draft?.latex } }
          : kind === "diagram"
            ? {
                ...draft,
                kind,
                labels: draft?.labels?.map((label) => label.replace(/\s+/gu, " ").trim()),
              }
            : { ...draft, kind };
  const parsed = SlideVisualSchema.safeParse(candidate);
  if (!parsed.success) return { problem: "missing" };
  const visual = parsed.data;
  if (visual.kind === "figure" && !slide.sourceReferences.some((r) => covers(r, visual.citation)))
    return { problem: "missing" };
  if (
    visual.kind === "figure" &&
    sources?.readVisualAsset &&
    sources.readVisualAsset(visual.citation.documentId, visual.assetId).kind !== "ok"
  )
    return { problem: "missing" };
  if (visual.kind === "table" && [...visual.header, ...visual.rows.flat()].join("").length > 1100)
    return { problem: "size" };
  if (
    visual.kind === "code" &&
    !cited.some((p) => ("\n" + p.text + "\n").includes("\n" + visual.block.text + "\n"))
  )
    return { problem: "excerpt" };
  if (visual.kind === "maths" && !cited.some((p) => containsFormula(p.text, visual.block.latex)))
    return { problem: "excerpt" };
  if (
    (visual.kind === "table" || visual.kind === "diagram") &&
    !visualMeasurementsSupported(
      visual,
      cited.map((p) => ({
        // One origin covers a whole passage. With the source at hand, only look for the
        // numbers here. Their precision is checked against its individual items below.
        data: sources
          ? { text: p.text.replace(/[≈~∼]/gu, " "), origin: "native" }
          : { text: p.text, origin: p.origin === "native" ? "native" : "ai" },
      })),
    )
  )
    return { problem: "numbers" };
  // Literal terms keep invented entities out of generated cells and nodes.
  // Numeric precision and units are checked separately above.
  if (visual.kind === "table" || visual.kind === "diagram") {
    // The structured source also carries units, precision and uncertainty that
    // may be absent from an abbreviated passage.
    const evidence = sources ? slideEvidence(slide.sourceReferences, sources, true) : [];
    if (sources && !visualMeasurementsSupported(visual, evidence)) return { problem: "numbers" };
    if (
      !relationshipsSupported(visual, cited, evidence, [
        slide.title,
        summary ?? "",
        plan.kind === "figure" ? "" : plan.description,
      ])
    )
      return { problem: "relationships" };
  }
  const pages = slidePresentation.layout({ ...slide, visual }, theme, equationTree);
  if (pages.some((page) => page.visual && !page.visual.error)) return { visual };
  return { problem: "size" };
}

export function checkedVisual(...args: Parameters<typeof inspectVisual>) {
  return inspectVisual(...args).visual;
}
