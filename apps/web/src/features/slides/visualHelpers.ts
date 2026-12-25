import {
  SlideVisualSchema,
  slidePresentation,
  type SlideDiagram,
  type SlideFigure,
  type SlideTable,
  type SlideThemeId,
  type SlideVisual,
  type SourceReference,
} from "@paperforge/shared";
import { measureEquation } from "../../components/studio/VisualPreview";
import type { SlideDoc } from "../../lib/workspace";
import { withBox } from "./boxes";
import { previewSlide } from "./deck";
import { fitVisualBox } from "./visualBoxes";

export type ContentSlide = Extract<SlideDoc, { layout: "titleAndContent" }>;
export type VisualKind = SlideVisual["kind"];
export type DirectVisualKind = Exclude<VisualKind, "figure">;

export function figureReferences(
  references: SourceReference[],
  previous?: SlideFigure,
  visual?: SlideFigure,
) {
  const same = (ref: SourceReference, figure: SlideFigure) =>
    ref.documentId.toLowerCase() === figure.citation.documentId.toLowerCase() &&
    ref.segmentId?.toLowerCase() === figure.citation.segmentId.toLowerCase();
  const refs = references.filter(
    (r) => previous?.kind !== "figure" || !previous.citationAdded || !same(r, previous),
  );
  if (visual?.kind === "figure") {
    const figure = visual;
    const added = !refs.some((r) => same(r, figure));
    if (added) refs.push(figure.citation);
    visual = { ...figure };
    if (added) visual.citationAdded = true;
    else delete visual.citationAdded;
  }
  return { sourceReferences: refs, figure: visual };
}

export function withVisual(slide: ContentSlide, visual?: SlideVisual): ContentSlide {
  const { sourceReferences, figure } = figureReferences(
    slide.sourceReferences,
    slide.visual?.kind === "figure" ? slide.visual : undefined,
    visual?.kind === "figure" ? visual : undefined,
  );
  const result = { ...slide, sourceReferences, visual: figure ?? visual };
  if (!visual) delete result.visual;
  return result;
}

type Structure = SlideDiagram["structure"];

export function linked(structure: Structure, labels: string[]): SlideDiagram {
  const links = labels
    .slice(1)
    .map((_, i) => ({ from: structure === "hierarchy" ? 0 : i, to: i + 1 }));
  if (structure === "cycle") links.push({ from: labels.length - 1, to: 0 });
  return { kind: "diagram", structure, labels, links };
}

/** Follow the links, since array order need not be the reading order. */
export function ordered(diagram: SlideDiagram): SlideDiagram {
  const { structure, labels, links } = diagram;
  if (structure === "hierarchy") return diagram;
  let i =
    structure === "cycle" ? 0 : labels.findIndex((_, idx) => !links.some((l) => l.to === idx));
  if (i < 0) i = 0;
  return linked(
    structure,
    labels.map(() => {
      const text = labels[i]!;
      i = links.find((l) => l.from === i)?.to ?? 0;
      return text;
    }),
  );
}

export function diagramParent(diagram: SlideDiagram, index: number): number | undefined {
  return diagram.links.find((link) => link.to === index)?.from;
}

export function diagramRoot(diagram: SlideDiagram): number {
  const root = diagram.labels.findIndex((_, i) => diagramParent(diagram, i) === undefined);
  return root >= 0 ? root : 0;
}

export function diagramAncestor(diagram: SlideDiagram, candidate: number, node: number): boolean {
  const parent = diagramParent(diagram, node);
  return (
    node === candidate || (parent !== undefined && diagramAncestor(diagram, candidate, parent))
  );
}

/** Returns indices in display/reading order. */
export function diagramReadingOrder(diagram: SlideDiagram): number[] {
  const { structure, labels, links } = diagram;
  if (structure === "hierarchy") return labels.map((_, i) => i);
  const start =
    structure === "cycle" ? 0 : labels.findIndex((_, i) => !links.some((link) => link.to === i));
  let current = start >= 0 ? start : 0;
  const order: number[] = [];
  const seen = new Set<number>();
  for (let step = 0; step < labels.length; step++) {
    if (seen.has(current)) break;
    seen.add(current);
    order.push(current);
    current = links.find((link) => link.from === current)?.to ?? 0;
  }
  for (let i = 0; i < labels.length; i++) if (!seen.has(i)) order.push(i);
  return order;
}

export function reorderDiagram(
  diagram: SlideDiagram,
  index: number,
  to?: number,
): { diagram: SlideDiagram; nextIndex: number } {
  const normalized = diagram.structure === "hierarchy" ? diagram : ordered(diagram);
  const mappedIndex =
    diagram.structure === "hierarchy"
      ? index
      : Math.max(0, diagramReadingOrder(diagram).indexOf(index));
  const { structure, labels } = normalized;
  const tree = structure === "hierarchy";
  const root = diagramRoot(normalized);
  const order = labels.map((_, j) => j);
  order.splice(mappedIndex, 1);
  if (to !== undefined) {
    const clampedTo = Math.max(0, Math.min(order.length, to));
    order.splice(clampedTo, 0, mappedIndex);
  }
  const nextLabels = order.map((j) => labels[j]!);
  const nextIndex =
    to !== undefined
      ? Math.max(0, Math.min(nextLabels.length - 1, to))
      : Math.max(0, Math.min(nextLabels.length - 1, mappedIndex));
  if (!tree) return { diagram: linked(structure, nextLabels), nextIndex };
  const idx = (j: number) => order.indexOf(j);
  const newRoot = idx(root) < 0 ? order[0]! : root;
  const edges = order.flatMap((j) => {
    if (j === newRoot) return [];
    const p = diagramParent(normalized, j);
    const from =
      p === mappedIndex && to === undefined
        ? (diagramParent(normalized, mappedIndex) ?? newRoot)
        : (p ?? newRoot);
    return [{ from: idx(from), to: idx(j) }];
  });
  return { diagram: { ...normalized, labels: nextLabels, links: edges }, nextIndex };
}

export function addDiagramNode(
  diagram: SlideDiagram,
  afterIndex: number,
): { diagram: SlideDiagram; nextIndex: number } {
  const normalized = diagram.structure === "hierarchy" ? diagram : ordered(diagram);
  const { structure, labels, links } = normalized;
  const nextText = `Step ${labels.length + 1}`;
  if (structure === "hierarchy") {
    const parent =
      afterIndex >= 0 && afterIndex < labels.length ? afterIndex : diagramRoot(normalized);
    return {
      diagram: {
        ...normalized,
        labels: [...labels, nextText],
        links: [...links, { from: parent, to: labels.length }],
      },
      nextIndex: labels.length,
    };
  }
  const readingPos = Math.max(0, diagramReadingOrder(diagram).indexOf(afterIndex));
  const insertAt = Math.min(labels.length, readingPos + 1);
  const nextLabels = [...labels];
  nextLabels.splice(insertAt, 0, nextText);
  return { diagram: linked(structure, nextLabels), nextIndex: insertAt };
}

export function setDiagramParent(
  diagram: SlideDiagram,
  child: number,
  newParent: number,
): SlideDiagram {
  if (diagram.structure !== "hierarchy") return diagram;
  if (diagramAncestor(diagram, child, newParent)) return diagram;
  return {
    ...diagram,
    links: diagram.links.map((link) => (link.to === child ? { from: newParent, to: child } : link)),
  };
}

export function setDiagramStructure(diagram: SlideDiagram, structure: Structure): SlideDiagram {
  const labels = diagram.structure === "hierarchy" ? diagram.labels : ordered(diagram).labels;
  return linked(structure, labels);
}

export function updateTableCell(
  table: SlideTable,
  row: number,
  col: number,
  value: string,
): SlideTable {
  const clean = value.replace(/[\r\n\u2028\u2029]+/gu, " ").slice(0, 80);
  if (row === 0) {
    return { ...table, header: table.header.map((c, j) => (j === col ? clean : c)) };
  }
  return {
    ...table,
    rows: table.rows.map((r, i) => (i === row - 1 ? r.map((c, j) => (j === col ? clean : c)) : r)),
  };
}

export function addTableRow(
  table: SlideTable,
  afterRow?: number,
): { table: SlideTable; nextRow: number } {
  const width = table.header.length;
  const insertAt =
    afterRow !== undefined && afterRow >= 1
      ? Math.min(table.rows.length, afterRow)
      : table.rows.length;
  const rows = [...table.rows];
  rows.splice(insertAt, 0, Array<string>(width).fill(""));
  return { table: { ...table, rows }, nextRow: insertAt + 1 };
}

export function removeTableRow(
  table: SlideTable,
  row: number,
): { table: SlideTable; nextRow: number } {
  if (row < 1 || table.rows.length <= 1) return { table, nextRow: Math.max(1, row) };
  const rows = table.rows.filter((_, i) => i !== row - 1);
  return { table: { ...table, rows }, nextRow: Math.min(row, rows.length) };
}

export function moveTableRow(
  table: SlideTable,
  row: number,
  direction: -1 | 1,
): { table: SlideTable; nextRow: number } {
  const from = row - 1;
  const to = from + direction;
  if (from < 0 || to < 0 || from >= table.rows.length || to >= table.rows.length) {
    return { table, nextRow: row };
  }
  const rows = [...table.rows];
  const [moved] = rows.splice(from, 1);
  rows.splice(to, 0, moved!);
  return { table: { ...table, rows }, nextRow: to + 1 };
}

export function addTableColumn(
  table: SlideTable,
  afterCol?: number,
): { table: SlideTable; nextCol: number } {
  const insertAt =
    afterCol !== undefined && afterCol >= 0
      ? Math.min(table.header.length, afterCol + 1)
      : table.header.length;
  const header = [...table.header];
  header.splice(insertAt, 0, "");
  const rows = table.rows.map((r) => {
    const next = [...r];
    next.splice(insertAt, 0, "");
    return next;
  });
  return { table: { ...table, header, rows }, nextCol: insertAt };
}

export function removeTableColumn(
  table: SlideTable,
  col: number,
): { table: SlideTable; nextCol: number } {
  if (table.header.length <= 2 || col < 0 || col >= table.header.length) {
    return { table, nextCol: Math.max(0, Math.min(table.header.length - 1, col)) };
  }
  const header = table.header.filter((_, j) => j !== col);
  const rows = table.rows.map((r) => r.filter((_, j) => j !== col));
  return { table: { ...table, header, rows }, nextCol: Math.min(col, header.length - 1) };
}

export function moveTableColumn(
  table: SlideTable,
  col: number,
  direction: -1 | 1,
): { table: SlideTable; nextCol: number } {
  const to = col + direction;
  if (col < 0 || to < 0 || col >= table.header.length || to >= table.header.length) {
    return { table, nextCol: col };
  }
  const move = (arr: string[]) => {
    const copy = [...arr];
    const [item] = copy.splice(col, 1);
    copy.splice(to, 0, item!);
    return copy;
  };
  return {
    table: { ...table, header: move(table.header), rows: table.rows.map(move) },
    nextCol: to,
  };
}

export function starterVisual(kind: DirectVisualKind): SlideVisual {
  switch (kind) {
    case "table":
      return {
        kind: "table",
        header: ["Topic", "Details"],
        rows: [
          ["", ""],
          ["", ""],
        ],
      };
    case "diagram":
      return linked("process", ["Step 1", "Step 2", "Step 3"]);
    case "code":
      return {
        kind: "code",
        block: { type: "codeBlock", text: "// Enter code" },
      };
    case "maths":
      return {
        kind: "maths",
        block: { type: "blockMath", latex: "x = y" },
      };
  }
}

/** Looks up the credit after the visual changes, since a figure can add or drop a source. */
export type CitationFor = (slide: SlideDoc) => string | undefined;

export function applyVisualToSlide(
  slide: ContentSlide,
  visual: SlideVisual | undefined,
  theme: SlideThemeId,
  citationFor?: CitationFor,
): ContentSlide {
  const changed = withVisual(visual ? slide : withBox(slide, "visual"), visual);
  return fitVisualBox(changed, theme, citationFor?.(changed));
}

export function validateVisualDraft(
  slide: ContentSlide,
  draft: SlideVisual,
  theme: SlideThemeId,
  citationFor?: CitationFor,
): { ok: true; slide: ContentSlide; visual: SlideVisual } | { ok: false; error: string } {
  const parsed = SlideVisualSchema.safeParse(draft);
  if (!parsed.success) {
    if (draft.kind === "table" && !draft.header.some((cell) => /\S/u.test(cell))) {
      return { ok: false, error: "Enter at least one column header." };
    }
    if (draft.kind === "diagram" && draft.labels.some((label) => !label.trim())) {
      return { ok: false, error: "Fill in every diagram label." };
    }
    if (draft.kind === "code") {
      return {
        ok: false,
        error: draft.block.text.trim()
          ? "Shorten the code to fit a slide at 12 pt."
          : "Enter code to show on the slide.",
      };
    }
    if (draft.kind === "maths") {
      if (!draft.block.latex.trim()) {
        return { ok: false, error: "Enter a formula without dollar signs." };
      }
      try {
        measureEquation(draft);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Check the formula." };
      }
    }
    if (draft.kind === "figure" && !draft.altText.trim()) {
      return { ok: false, error: "Enter alt text for the figure." };
    }
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the visual content.",
    };
  }
  const fitted = applyVisualToSlide(slide, parsed.data, theme, citationFor);
  const pages = slidePresentation.layout(previewSlide(fitted), theme, measureEquation);
  const area = pages.find((page) => page.visual)?.visual;
  if (area?.error) return { ok: false, error: area.error };
  return { ok: true, slide: fitted, visual: fitted.visual! };
}
