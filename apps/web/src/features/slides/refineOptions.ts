import type { Slide, SlideContent, SlideDiagram, SlideVisual } from "@paperforge/shared";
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
  diagram: "diagram",
  code: "code",
  maths: "formula",
  figure: "figure",
};
const structures: Record<SlideDiagram["structure"], string> = {
  process: "Process",
  hierarchy: "Hierarchy",
  cycle: "Cycle",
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

function textConversions(slide: Slide): RefineChoice[] {
  if (slide.layout !== "titleAndContent" || slide.visual) return [];
  const lines = bodyLines(slide.body).filter((line) => line.trim());
  const ordered = slide.body.blocks.some((b) => b.type === "orderedList" && b.items.length > 1);
  const choices: RefineChoice[] = [];
  if (lines.length > 1)
    choices.push({
      label: "Turn into a table",
      instruction: "Turn into a table",
      refine: { selection: "text", action: "to-table" },
    });
  if (ordered || lines.some((line) => connected.test(line)))
    choices.push({
      label: "Turn into a diagram",
      instruction: "Turn into a diagram",
      refine: { selection: "text", action: "to-diagram" },
    });
  return choices;
}

function visualChoice(label: string, refine: Omit<SlideRefinement, "selection">, instruction = "") {
  return { label, instruction: instruction || label, refine: { selection: "visual", ...refine } };
}

/** Targets that the content of a visual can support. */
function visualTargets(visual: SlideVisual) {
  const table = visualChoice("Table", { action: "to-table" }, "Change to a table");
  const diagram = visualChoice("Diagram", { action: "to-diagram" }, "Change to a diagram");
  const bullets = visualChoice("Bullet points", { action: "to-text" }, "Change to bullet points");
  switch (visual.kind) {
    case "table": {
      // Diagram labels are short and distinct.
      const names = visual.rows.map(([name = ""]) => name.trim());
      const labels = new Set(names.filter((name) => name && name.length <= 40));
      const filled = visual.rows.flat().some((cell) => cell.trim());
      return [
        ...(names.length > 1 && labels.size === names.length ? [diagram] : []),
        ...(filled ? [bullets] : []),
      ];
    }
    case "diagram":
      return [...(visual.labels.length > 2 ? [table] : []), bullets];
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
    case "code":
      return visual.block.text.split("\n").filter((line) => line.trim()).length > 1;
    case "maths":
    case "figure":
      return false;
  }
}

export function refineMenu(slide: Slide, selection: RefineSelection): RefineMenu {
  const visual = slide.layout === "titleAndContent" ? slide.visual : undefined;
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
          .filter(
            (key) => key !== visual.structure && (key !== "cycle" || visual.labels.length > 2),
          )
          .map((diagramStructure) =>
            visualChoice(
              structures[diagramStructure],
              { action: "diagram-style", diagramStructure },
              `Change to a ${diagramStructure} diagram`,
            ),
          )
      : [];
  return {
    subject: subjects[visual.kind],
    wording: false,
    groups: [
      { heading: "Change to…", choices: visualTargets(visual) },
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
