import {
  SlideDiagramSchema,
  SlideVisualSchema,
  slidePresentation,
  type SlideChart,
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
import { previewSlide, type VisualSlide } from "./deck";
import { fitVisualBox } from "./visualBoxes";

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

export function withVisual<T extends VisualSlide>(slide: T, visual?: SlideVisual): T {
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

type Link = SlideDiagram["links"][number];
const isChain = (structure: Structure) =>
  structure === "process" || structure === "timeline" || structure === "cycle";
/** The first label on the right side of a comparison. */
const rightSide = ({ labels }: SlideDiagram) => Math.ceil(labels.length / 2);

/** The usual links for a structure. */
export function linked(structure: Structure, labels: string[]): SlideDiagram {
  if (structure === "comparison") {
    const half = Math.ceil(labels.length / 2);
    const links = labels
      .slice(0, half)
      .map((_, i) => ({ from: i, to: Math.min(half + i, labels.length - 1) }));
    return { kind: "diagram", structure, labels, links, directed: false };
  }
  const links = labels
    .slice(1)
    .map((_, i) => ({ from: structure === "hierarchy" ? 0 : i, to: i + 1 }));
  if (structure === "cycle") links.push({ from: labels.length - 1, to: 0 });
  return { kind: "diagram", structure, labels, links };
}

/**
 * Links the labels again in a new order. An entry is an existing label's index or the text of a
 * new one. A link keeps its own label while it still joins the same two labels.
 */
function relinked(
  diagram: SlideDiagram,
  order: (number | string)[],
  structure = diagram.structure,
): SlideDiagram {
  const next = linked(
    structure,
    order.map((entry) => (typeof entry === "string" ? entry : diagram.labels[entry]!)),
  );
  const links = next.links.map((link) => {
    const label = diagram.links.find(
      ({ from, to }) => from === order[link.from] && to === order[link.to],
    )?.label;
    return label ? { ...link, label } : link;
  });
  const { directed } = diagram;
  return {
    ...next,
    links,
    ...(structure === diagram.structure && directed !== undefined && { directed }),
  };
}

/** Moves labels and drops missing ones. Every link that still has both ends stays. */
function rearranged(diagram: SlideDiagram, order: number[]): SlideDiagram {
  const place = new Map(order.map((from, to) => [from, to]));
  const links = diagram.links.flatMap(({ from, to, ...link }): Link[] => {
    const [a, b] = [place.get(from), place.get(to)];
    return a === undefined || b === undefined ? [] : [{ ...link, from: a, to: b }];
  });
  return { ...diagram, labels: order.map((i) => diagram.labels[i]!), links };
}

/** Follow the links, since array order need not be the reading order. */
export function ordered(diagram: SlideDiagram): SlideDiagram {
  if (!isChain(diagram.structure)) return diagram;
  return relinked(diagram, diagramReadingOrder(diagram));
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
  if (!isChain(structure)) return labels.map((_, i) => i);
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

/** Where a label can move among the others in reading order. */
export function diagramMoves(diagram: SlideDiagram, index: number) {
  const { structure, labels } = diagram;
  const position = Math.max(0, diagramReadingOrder(diagram).indexOf(index));
  // Each side of a comparison keeps its own labels.
  const half = structure === "comparison" ? rightSide(diagram) : labels.length;
  const start = position < half ? 0 : half;
  const end = position < half ? half : labels.length;
  return { position, up: position > start, down: position < end - 1 };
}

/** Removing the last link between two parts would leave a network in pieces, so rejoin them. */
function reconnected(diagram: SlideDiagram, hubs: number[]): SlideDiagram {
  const links = [...diagram.links];
  const reached = new Set<number>();
  const visit = (index: number) => {
    if (reached.has(index)) return;
    reached.add(index);
    for (const { from, to } of links) {
      if (from === index) visit(to);
      if (to === index) visit(from);
    }
  };
  visit(hubs[0] ?? 0);
  for (const index of [...hubs, ...diagram.labels.keys()])
    if (!reached.has(index)) {
      links.push({ from: hubs[0] ?? 0, to: index });
      visit(index);
    }
  return { ...diagram, links };
}

function reorderNetwork(diagram: SlideDiagram, index: number, to?: number) {
  const order = diagram.labels.map((_, j) => j).filter((j) => j !== index);
  if (to !== undefined) {
    order.splice(to, 0, index);
    return rearranged(diagram, order);
  }
  const neighbours = diagram.links.flatMap(({ from, to }) =>
    from === index ? [to] : to === index ? [from] : [],
  );
  return reconnected(
    rearranged(diagram, order),
    neighbours.map((j) => order.indexOf(j)),
  );
}

/** Both labels of a comparison row move or go together. */
function reorderComparison(diagram: SlideDiagram, index: number, to?: number) {
  const half = rightSide(diagram);
  const indexes = diagram.labels.map((_, j) => j);
  const sides = [indexes.slice(0, half), indexes.slice(half)];
  const row = index % half;
  for (const side of sides) {
    if (row >= side.length) continue;
    const [moved] = side.splice(row, 1);
    if (to !== undefined) side.splice(to % half, 0, moved!);
  }
  const next = rearranged(diagram, sides.flat());
  const count = sides[0]!.length;
  const linkedTo = (j: number) => next.links.some((link) => link.from === j || link.to === j);
  for (const j of next.labels.keys())
    if (!linkedTo(j)) {
      const other = j < count ? Math.min(count + j, next.labels.length - 1) : j - count;
      next.links.push(j < count ? { from: j, to: other } : { from: other, to: j });
    }
  return next;
}

/** Moves a label to `to`, or removes it. */
export function reorderDiagram(
  diagram: SlideDiagram,
  index: number,
  to?: number,
): { diagram: SlideDiagram; nextIndex: number } {
  const { structure } = diagram;
  if (structure === "network" || structure === "comparison") {
    const next = (structure === "network" ? reorderNetwork : reorderComparison)(diagram, index, to);
    return { diagram: next, nextIndex: Math.min(to ?? index, next.labels.length - 1) };
  }
  const reading = diagramReadingOrder(diagram);
  const position = Math.max(0, reading.indexOf(index));
  const order = reading.filter((j) => j !== index);
  if (to !== undefined) order.splice(Math.max(0, to), 0, index);
  const nextIndex = Math.max(0, Math.min(order.length - 1, to ?? position));
  if (structure !== "hierarchy") return { diagram: relinked(diagram, order), nextIndex };

  const root = diagramRoot(diagram);
  const newRoot = order.includes(root) ? root : order[0]!;
  const links = order.flatMap((j): Link[] => {
    if (j === newRoot) return [];
    const parent = diagramParent(diagram, j);
    const from =
      parent === index && to === undefined
        ? (diagramParent(diagram, index) ?? newRoot)
        : (parent ?? newRoot);
    const label = diagram.links.find((link) => link.from === from && link.to === j)?.label;
    return [{ from: order.indexOf(from), to: order.indexOf(j), ...(label && { label }) }];
  });
  const labels = order.map((j) => diagram.labels[j]!);
  return { diagram: { ...diagram, labels, links }, nextIndex };
}

/** A comparison grows by one label on each side. */
export function canAddNode({ structure, labels }: SlideDiagram) {
  return labels.length <= (structure === "comparison" ? 6 : 7);
}
export function canRemoveNode({ structure, labels }: SlideDiagram) {
  return labels.length > (structure === "comparison" ? 3 : 2);
}

export function addDiagramNode(
  diagram: SlideDiagram,
  afterIndex: number,
): { diagram: SlideDiagram; nextIndex: number } {
  const { structure, labels, links } = diagram;
  const nextText = `Step ${labels.length + 1}`;
  if (structure === "comparison") {
    const half = rightSide(diagram);
    const at = (afterIndex % half) + 1;
    // An odd comparison has one label fewer on the right.
    const right = labels.length - half;
    const move = (i: number) => (i < half ? i + Number(i >= at) : i + 1 + Number(i - half >= at));
    const text = `Point ${half + 1}`;
    const nextLabels = [...labels];
    nextLabels.splice(half + Math.min(at, right), 0, text);
    nextLabels.splice(at, 0, text);
    const to = half + 1 + Math.min(at, right);
    const nextLinks = links.map((link) => ({
      ...link,
      from: move(link.from),
      to: move(link.to),
    }));
    return {
      diagram: { ...diagram, labels: nextLabels, links: [...nextLinks, { from: at, to }] },
      nextIndex: afterIndex < half ? at : to,
    };
  }
  if (!isChain(structure)) {
    const parent =
      afterIndex >= 0 && afterIndex < labels.length ? afterIndex : diagramRoot(diagram);
    return {
      diagram: {
        ...diagram,
        labels: [...labels, nextText],
        links: [...links, { from: parent, to: labels.length }],
      },
      nextIndex: labels.length,
    };
  }
  const order: (number | string)[] = diagramReadingOrder(diagram);
  const insertAt = Math.max(0, order.indexOf(afterIndex)) + 1;
  order.splice(insertAt, 0, nextText);
  return { diagram: relinked(diagram, order), nextIndex: insertAt };
}

/** Labels that this one is not linked to yet. */
export function unlinkedLabels({ labels, links, directed }: SlideDiagram, index: number): number[] {
  return [...labels.keys()].filter(
    (other) =>
      other !== index &&
      !links.some(
        ({ from, to }) =>
          (from === index && to === other) ||
          (directed === false && from === other && to === index),
      ),
  );
}

export function canAddLink({ links }: SlideDiagram) {
  return links.length < 14;
}

/** Whether every label stays connected without this link. */
export function canRemoveLink(diagram: SlideDiagram, index: number) {
  return SlideDiagramSchema.safeParse(removeDiagramLink(diagram, index)).success;
}

export function removeDiagramLink(diagram: SlideDiagram, index: number): SlideDiagram {
  return { ...diagram, links: diagram.links.filter((_, i) => i !== index) };
}

export function setLinkLabel(diagram: SlideDiagram, index: number, value: string): SlideDiagram {
  const label = singleLine(value, 24);
  return {
    ...diagram,
    links: diagram.links.map(({ from, to, label: old }, i) => {
      const text = i === index ? label : old;
      return { from, to, ...(text && { label: text }) };
    }),
  };
}

export function setArrows({ directed: _, ...diagram }: SlideDiagram, arrows: boolean) {
  return arrows ? diagram : { ...diagram, directed: false };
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
  if (structure === diagram.structure) return ordered(diagram);
  // A path, a tree and a ring are networks already.
  if (structure === "network" && diagram.structure !== "comparison")
    return { ...setArrows(ordered(diagram), true), structure };
  return relinked(diagram, diagramReadingOrder(diagram), structure);
}

export function singleLine(value: string, max: number) {
  return value.replace(/[\r\n\u2028\u2029]+/gu, " ").slice(0, max);
}

export function updateTableCell(
  table: SlideTable,
  row: number,
  col: number,
  value: string,
): SlideTable {
  const clean = singleLine(value, 80);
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

type ChartSeries = SlideChart["series"][number];
const unused = (names: string[], prefix: string) => {
  let number = names.length + 1;
  while (names.some((name) => name.trim().toLowerCase() === `${prefix} ${number}`.toLowerCase()))
    number++;
  return `${prefix} ${number}`;
};

export function setChartText(
  chart: SlideChart,
  key: "title" | "xLabel" | "yLabel",
  value: string,
): SlideChart {
  const { [key]: _, ...rest } = chart;
  const text = singleLine(value, key === "title" ? 80 : 40);
  return text.trim() ? { ...rest, [key]: text } : rest;
}

export function setChartCategory(chart: SlideChart, index: number, value: string): SlideChart {
  const text = singleLine(value, 40);
  return { ...chart, categories: chart.categories.map((c, i) => (i === index ? text : c)) };
}

export function setChartSeries(
  chart: SlideChart,
  index: number,
  change: Partial<Pick<ChartSeries, "name" | "values">> & { approximate?: boolean },
): SlideChart {
  return {
    ...chart,
    series: chart.series.map((entry, i) => {
      if (i !== index) return entry;
      const { approximate, ...next } = { ...entry, ...change };
      return approximate ? { ...next, approximate } : next;
    }),
  };
}

export function setChartValue(chart: SlideChart, series: number, category: number, value: number) {
  const values = chart.series[series]!.values.map((old, i) => (i === category ? value : old));
  return setChartSeries(chart, series, { values });
}

export function addChartCategory(chart: SlideChart, after = chart.categories.length - 1) {
  const at = after + 1;
  const insert = <V>(items: V[], item: V) => [...items.slice(0, at), item, ...items.slice(at)];
  const next: SlideChart = {
    ...chart,
    categories: insert(chart.categories, unused(chart.categories, "Category")),
    series: chart.series.map((entry) => ({ ...entry, values: insert(entry.values, 0) })),
  };
  return { chart: next, category: at };
}

export function removeChartCategory(chart: SlideChart, index: number): SlideChart {
  const keep = <V>(items: V[]) => items.filter((_, i) => i !== index);
  return {
    ...chart,
    categories: keep(chart.categories),
    series: chart.series.map((entry) => ({ ...entry, values: keep(entry.values) })),
  };
}

export function addChartSeries(chart: SlideChart): SlideChart {
  const name = unused(
    chart.series.map((entry) => entry.name),
    "Series",
  );
  return {
    ...chart,
    series: [...chart.series, { name, values: chart.categories.map(() => 0) }],
  };
}

export function removeChartSeries(chart: SlideChart, index: number): SlideChart {
  return { ...chart, series: chart.series.filter((_, i) => i !== index) };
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
    case "chart":
      return {
        kind: "chart",
        chartType: "bar",
        categories: ["Category 1", "Category 2", "Category 3"],
        series: [{ name: "Series 1", values: [1, 2, 3] }],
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
  slide: VisualSlide,
  visual: SlideVisual | undefined,
  theme: SlideThemeId,
  citationFor?: CitationFor,
): VisualSlide {
  const changed = withVisual(visual ? slide : withBox(slide, "visual"), visual);
  return fitVisualBox(changed, theme, citationFor?.(changed));
}

export function validateVisualDraft(
  slide: VisualSlide,
  draft: SlideVisual,
  theme: SlideThemeId,
  citationFor?: CitationFor,
): { ok: true; slide: VisualSlide; visual: SlideVisual } | { ok: false; error: string } {
  const parsed = SlideVisualSchema.safeParse(draft);
  if (!parsed.success) {
    if (draft.kind === "table" && !draft.header.some((cell) => /\S/u.test(cell))) {
      return { ok: false, error: "Enter at least one column header." };
    }
    if (draft.kind === "diagram" && draft.labels.some((label) => !label.trim())) {
      return { ok: false, error: "Fill in every diagram label." };
    }
    if (draft.kind === "chart") {
      const { categories, series } = draft;
      if (categories.some((name) => !name.trim()))
        return { ok: false, error: "Name every category." };
      if (series.some(({ name }) => !name.trim()))
        return { ok: false, error: "Name every series." };
      if (series.some(({ values }) => !values.every(Number.isFinite)))
        return { ok: false, error: "Enter a number for every value." };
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
