import {
  slideFigures,
  SlideVisualSchema,
  slidePresentation,
  type Slide,
  type SlideFigure,
  type SlideThemeId,
  type SlideVisualSuggestion,
} from "@paperforge/shared";
import { z } from "zod";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import { covers } from "../../services/ai/slide-generation.js";
import type { Passages } from "./compatible-request.js";
import { slideEvidence } from "./slide-evidence.js";
import { equationTree } from "./slide-equation.js";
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
  "For other requests provide visual as an object with ONLY the fields for that kind. Use only the cited passages. Copy numbers, signs, units and precision exactly. Prefix estimates and AI-read values with ≈.",
  "Table: header (2–5 strings) and rows (1–8 arrays of matching width). Keep cells brief, at most 80 characters each and 1100 total. Use only words present in cited passages for all cell values.",
  "Diagram: structure (process, cycle or hierarchy), labels (2–8 verbatim source phrases, each at most 40 characters), links (objects with zero-based from and to). Make one chain, closed ring or rooted tree respectively.",
  "Code: code is one short continuous excerpt copied verbatim from a cited passage including indentation and newlines. No fences, no rewriting. Maths: latex is one short formula copied from evidence without delimiters.",
];

export function checkedVisual(
  slide: Extract<Slide, { layout: "titleAndContent" }>,
  plan: SlideVisualSuggestion,
  draft: z.infer<typeof draftVisual>,
  cited: Passages,
  theme: SlideThemeId,
  figure?: SlideFigure,
  sources?: VisualSources,
) {
  const { kind } = plan;
  const candidate =
    kind === "figure"
      ? figure
      : kind === "code"
        ? { kind, block: { type: "codeBlock", text: draft?.code } }
        : kind === "maths"
          ? { kind, block: { type: "blockMath", latex: draft?.latex } }
          : { ...draft, kind };
  const parsed = SlideVisualSchema.safeParse(candidate);
  if (!parsed.success) return;
  const visual = parsed.data;
  if (visual.kind === "figure" && !slide.sourceReferences.some((r) => covers(r, visual.citation)))
    return;
  if (
    visual.kind === "figure" &&
    sources?.readVisualAsset &&
    sources.readVisualAsset(visual.citation.documentId, visual.assetId).kind !== "ok"
  )
    return;
  if (visual.kind === "table" && [...visual.header, ...visual.rows.flat()].join("").length > 1100)
    return;
  if (visual.kind === "code" && !cited.some((p) => p.text.includes(visual.block.text))) return;
  if (
    visual.kind === "maths" &&
    !cited.some((p) => p.text.replace(/\s/g, "").includes(visual.block.latex.replace(/\s/g, "")))
  )
    return;
  if (
    (visual.kind === "table" || visual.kind === "diagram") &&
    !visualMeasurementsSupported(
      visual,
      cited.map((p) => ({
        data: { text: p.text, origin: p.origin === "native" ? "native" : "ai" },
      })),
    )
  )
    return;
  // Literal terms keep invented entities out of generated cells and nodes.
  // Numeric precision and units are checked separately above.
  if (visual.kind === "table" || visual.kind === "diagram") {
    // The structured source also carries units, precision and uncertainty that
    // may be absent from an abbreviated passage.
    if (
      sources &&
      !visualMeasurementsSupported(visual, slideEvidence(slide.sourceReferences, sources, true))
    )
      return;
    const phrases = visual.kind === "table" ? visual.rows.flat() : visual.labels;
    const terms = (s: string) =>
      s
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{M}]+/gu) ?? [];
    const vocabulary = new Set(cited.flatMap((p) => terms(p.text)));
    if (phrases.some((phrase) => terms(phrase).some((word) => !vocabulary.has(word)))) return;
  }
  const pages = slidePresentation.layout({ ...slide, visual }, theme, equationTree);
  if (pages.some((page) => page.visual && !page.visual.error)) return visual;
}
