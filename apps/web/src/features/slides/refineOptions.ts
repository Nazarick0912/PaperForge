import {
  slideVisual,
  type Slide,
  type SlideContent,
  type SlideDiagram,
  type SlideVisual,
} from "@paperforge/shared";
import type { SlideRefinement } from "../../lib/api/slides";

export type RefineSelection = SlideRefinement["selection"];
export interface RefineChoice {
  label: string;
  instruction: string;
  /** Without it the slide text is rewritten and its visual stays. */
  refine?: SlideRefinement;
}
export interface RefineMenu {
  subject: string;
  wording: boolean;
  groups: { heading?: string; choices: RefineChoice[] }[];
  note?: string;
}

const subjects: Record<SlideVisual["kind"], string> = {
  table: "table",
  chart: "chart",
  diagram: "diagram",
  code: "code",
  maths: "formula",
  figure: "figure",
};
const structures: Record<SlideDiagram["structure"], string> = {
  process: "Process",
  hierarchy: "Hierarchy",
  cycle: "Cycle",
  network: "Network",
  timeline: "Timeline",
  comparison: "Comparison",
};
// Words that suggest an order or a parent and its parts. The server still checks the source.
const connected =
  /→|⇒|[-=]>|\b(?:then|next|first|finally|after|before|followed by|steps?|stages?|phases?|process|sequence|cycle|repeats?|returns? to|leads? to|results? in|causes?|becomes?|consists? of|divided into|includes?|contains?|comprises?|types? of|parts? of)\b/iu;

function bodyLines(body: SlideContent) {
  return body.blocks.flatMap((block) =>
    (block.type === "paragraph" ? [block] : block.items).map((item) =>
      item.inlines.map((node) => node.text).join(""),
    ),
  );
}

// Each needs its own kind of evidence, so it is only offered when the wording points to it.
const relations =
  /\b(?:connect(?:s|ed)?|link(?:s|ed)?|sends?|calls?|depends? on|routes?|nodes?|edges?|weights?|network)\b/iu;
const contrasts = /\b(?:whereas|while|unlike|compared|versus|vs|in contrast)\b/iu;
const dated = /\b(?:1\d|20)\d{2}\b/u;

function slideLines(slide: Slide): string[] {
  if (slide.layout === "titleAndContent") return bodyLines(slide.body);
  if (slide.layout === "callout" && slide.explanation) return bodyLines(slide.explanation);
  return [];
}

function textConversions(slide: Slide): RefineChoice[] {
  if (slideVisual(slide)) return [];
  const lines = slideLines(slide).filter((line) => line.trim());
  const content = slide.layout === "callout" ? slide.explanation : undefined;
  const { blocks } = slide.layout === "titleAndContent" ? slide.body : (content ?? { blocks: [] });
  const ordered = blocks.some((b) => b.type === "orderedList" && b.items.length > 1);
  const count = (pattern: RegExp) => lines.filter((line) => pattern.test(line)).length;
  const choices: RefineChoice[] = [];
  function offer(name: string, refine: Omit<SlideRefinement, "selection">) {
    const label = "Turn into a " + name;
    choices.push({ label, instruction: label, refine: { selection: "text", ...refine } });
  }
  if (lines.length > 1) offer("table", { action: "to-table" });
  if (count(/\d/u) > 1) offer("chart", { action: "to-chart" });
  if (ordered || count(connected)) offer("diagram", { action: "to-diagram" });
  const diagram = (diagramStructure: SlideDiagram["structure"]) =>
    offer(diagramStructure, { action: "to-diagram", diagramStructure });
  if (count(dated) > 1) diagram("timeline");
  if (count(relations)) diagram("network");
  if (count(contrasts)) diagram("comparison");
  return choices;
}

function visualChoice(label: string, refine: Omit<SlideRefinement, "selection">, instruction = "") {
  return { label, instruction: instruction || label, refine: { selection: "visual", ...refine } };
}

/** Targets that the content of a visual can support. */
function visualTargets(visual: SlideVisual) {
  const table = visualChoice("Table", { action: "to-table" }, "Change to a table");
  const diagram = visualChoice("Diagram", { action: "to-diagram" }, "Change to a diagram");
  const chart = visualChoice("Chart", { action: "to-chart" }, "Change to a chart");
  const bullets = visualChoice("Bullet points", { action: "to-text" }, "Change to bullet points");
  switch (visual.kind) {
    case "table": {
      // Diagram labels are short and distinct.
      const names = visual.rows.map(([name = ""]) => name.trim());
      const labels = new Set(names.filter((name) => name && name.length <= 40));
      const filled = visual.rows.flat().some((cell) => cell.trim());
      const distinct = names.length > 1 && labels.size === names.length;
      const plotted = visual.header.some(
        (_, column) =>
          column > 0 && visual.rows.every((row) => /^[^\d\p{L}]*\d/u.test(row[column] ?? "")),
      );
      return [
        ...(distinct && plotted ? [chart] : []),
        ...(distinct ? [diagram] : []),
        ...(filled ? [bullets] : []),
      ];
    }
    case "diagram":
      return [...(visual.labels.length > 2 ? [table] : []), bullets];
    case "chart":
      return [table, bullets];
    case "code":
    case "maths":
      return [bullets];
    case "figure":
      return [];
  }
}

function canSimplify(visual: SlideVisual) {
  switch (visual.kind) {
    case "table":
      return visual.rows.length > 1 || visual.header.length > 2;
    case "diagram":
      return visual.labels.length > 2;
    case "chart":
      return visual.categories.length > 2 || visual.series.length > 1;
    case "code":
      return visual.block.text.split("\n").filter((line) => line.trim()).length > 1;
    case "maths":
    case "figure":
      return false;
  }
}

/** Whether a diagram could plausibly take another style. The server checks the source. */
function suitsStyle({ structure, labels }: SlideDiagram, style: SlideDiagram["structure"]) {
  switch (style) {
    case "process":
    case "hierarchy":
      return true;
    case "cycle":
    case "network":
      return labels.length > 2;
    case "timeline":
      return structure === "process" || labels.every((label) => /\d/u.test(label));
    case "comparison":
      return labels.length > 2 && labels.length % 2 === 0;
  }
}

export function refineMenu(slide: Slide, selection: RefineSelection): RefineMenu {
  const visual = slideVisual(slide);
  if (selection === "text" || !visual) {
    const choices = textConversions(slide);
    return {
      subject: "slide text",
      wording: true,
      groups: choices.length ? [{ choices }] : [],
      note: visual && `Select the ${subjects[visual.kind]} on the slide to change it.`,
    };
  }
  const styles =
    visual.kind === "diagram"
      ? (Object.keys(structures) as SlideDiagram["structure"][])
          .filter((key) => key !== visual.structure && suitsStyle(visual, key))
          .map((diagramStructure) =>
            visualChoice(
              structures[diagramStructure],
              { action: "diagram-style", diagramStructure },
              `Change to a ${diagramStructure} diagram`,
            ),
          )
      : [];
  // Two columns have no single block of text to add the points to, so the server refuses this.
  const targets = visualTargets(visual).filter(
    ({ refine }) => slide.layout !== "twoColumn" || refine.action !== "to-text",
  );
  return {
    subject: subjects[visual.kind],
    wording: false,
    groups: [
      { heading: "Change to…", choices: targets },
      { heading: "Diagram style", choices: styles },
      {
        choices: canSimplify(visual)
          ? [visualChoice("Simplify", { action: "simplify-visual" }, "Simplify this visual")]
          : [],
      },
    ].filter((group) => group.choices.length) as RefineMenu["groups"],
    note:
      visual.kind === "figure"
        ? "This image comes from your source, so it can't be redrawn. Use Visual to choose another figure."
        : undefined,
  };
}
