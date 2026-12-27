import { boxLimits, type SlideBoxes } from "./schemas/slides/boxes.js";
import type { TextInlineNode } from "./schemas/portable-content.js";
import type { SlideContent, SlideThemeId } from "./schemas/slides/content.js";
import {
  slideVisual,
  type Slide,
  type SlideColumn,
  type SlideLayoutKind,
} from "./schemas/slides/layouts.js";
import { measureText, unwrapText, wrapText, type SlideFont } from "./slide-text.js";
import {
  citationLines,
  wrapCitation,
  visualArea,
  type MeasureEquation,
  type VisualArea,
} from "./slide-visual-area.js";
import { codeLayout, connection, contain, diagramBreakpoints } from "./slide-visual-layout.js";
import { readEquation } from "./slide-equation.js";

type ThemeFont = { label: SlideFont; family: string };
const times: ThemeFont = {
  label: "Times New Roman",
  family: '"Times New Roman", "Liberation Serif", serif',
};
const arial: ThemeFont = { label: "Arial", family: "Arial, Helvetica, sans-serif" };
const trebuchet: ThemeFont = {
  label: "Trebuchet MS",
  family: '"Trebuchet MS", Arial, sans-serif',
};
const segoe: ThemeFont = { label: "Segoe UI", family: '"Segoe UI", Arial, sans-serif' };

// `series` holds the chart colours in order. Neighbouring colours stay apart for colour-blind readers.
const slideThemes = {
  "academic-clean": {
    label: "Academic Clean",
    background: "#ffffff",
    foreground: "#152346",
    accent: "#4338ca",
    tint: "#eeedfc",
    series: ["#4338ca", "#c2410c", "#0284a8", "#8a6d00"],
    divider: "#1d2b53",
    dividerText: "#ffffff",
    heading: times,
    body: arial,
  },
  "slate-minimal": {
    label: "Slate Minimal",
    background: "#edf3f4",
    foreground: "#253438",
    accent: "#2d746d",
    tint: "#d8e8e5",
    series: ["#008566", "#c2571a", "#5b55b8", "#b03a66"],
    divider: "#294640",
    dividerText: "#effaf7",
    heading: arial,
    body: arial,
  },
  "warm-editorial": {
    label: "Warm Editorial",
    background: "#fff2e1",
    foreground: "#492719",
    accent: "#b75035",
    tint: "#f7e0cd",
    series: ["#b75035", "#1c6fb0", "#8a7a12", "#8a4bb0"],
    divider: "#67352a",
    dividerText: "#fff4e3",
    heading: times,
    body: trebuchet,
  },
  "deep-navy": {
    label: "Deep Navy",
    background: "#0b1832",
    foreground: "#edf5ff",
    accent: "#86d7fa",
    tint: "#1b3353",
    series: ["#3aa5d8", "#d9822b", "#9385ee", "#2f9e6e"],
    divider: "#142b52",
    dividerText: "#edf5ff",
    heading: trebuchet,
    body: segoe,
  },
} satisfies Record<
  SlideThemeId,
  {
    label: string;
    background: string;
    foreground: string;
    accent: string;
    tint: string;
    series: [string, string, string, string];
    divider: string;
    dividerText: string;
    heading: ThemeFont;
    body: ThemeFont;
  }
>;

type Rect = { x: number; y: number; width: number; height: number };
/** Artwork always uses the theme accent. A stroke draws an outline instead of a filled shape. */
export type SlideArtwork = Rect & { shape?: "ellipse"; stroke?: number; opacity?: number };

type ListType = "orderedList" | "unorderedList";
export type SlideParagraph = {
  /** A column heading. */
  heading?: boolean;
  /** Text before wrapping. A newline here is a line break the author typed. */
  inlines: TextInlineNode[];
  /** The same text as it wraps in this area. */
  lines: TextInlineNode[][];
  /** UTF-16 offsets in the field. Paragraph separators count once, soft wraps never count. */
  lineStarts: number[];
  y: number;
  indent: number;
  gapAfter: number;
  /** Items of one list share a key. `start` is the number of its first item on this page. */
  list?: { key: number; type: ListType; number: number; start: number };
};
/** One text box. The preview, the PowerPoint export and any editor read the same areas. */
export type SlideTextArea = Rect & {
  role:
    | "title"
    | "subtitle"
    | "body"
    | "leftColumn"
    | "rightColumn"
    | "statement"
    | "explanation"
    | "continuation";
  anchor: "top" | "bottom";
  pointSize: number;
  lineHeight: number;
  paragraphs: SlideParagraph[];
};
export type SlidePage = {
  visual?: VisualArea;
  background: string;
  foreground: string;
  accent: string;
  heading: ThemeFont;
  body: ThemeFont;
  artwork: SlideArtwork[];
  /** Artwork that moves with the text, such as the rule above each column or a callout's panel. */
  rules: SlideArtwork[];
  areas: SlideTextArea[];
};

const WIDTH = 960;
const HEIGHT = 540;
const TOP = 37;
const BOTTOM = 494;
const CONTINUED_TOP = 82;
const BODY = { x: 60, width: 840 };
const LEFT_COLUMN = { x: 70, width: 390 };
const RIGHT_COLUMN = { x: 500, width: 390 };
const INTRO = { x: 60, width: 585 };
/** On title and section slides the title sits above this line and the subtitle below it. */
const INTRO_SPLIT = 290;
const HEADER_HEIGHT = 143;
const HEADER_GAP = 16;
const RULE_GAP = 12;
/** PowerPoint sets single spacing to 1.2 times the type size in every font. */
const LINE_SPACING = 1.2;
const PARAGRAPH_GAP = 0.3;

type Sizes = { largest: number; preferred: number; smallest: number };
const titleSizes: Sizes = { largest: 40, preferred: 40, smallest: 26 };
const subtitleSizes: Sizes = { largest: 24, preferred: 24, smallest: 16 };
const bodySizes: Sizes = { largest: 32, preferred: 24, smallest: 16 };
const columnSizes: Sizes = { largest: 28, preferred: 24, smallest: 16 };
const explanationSizes: Sizes = { largest: 24, preferred: 24, smallest: 16 };
const statementSizes: Sizes = { largest: 36, preferred: 30, smallest: 18 };
/** The tinted panel around a callout statement, with a solid bar on its left edge. */
const PANEL = { left: 22, right: 18, y: 14, bar: 6 };
/** The least height kept for a visual that shares its page with text. */
const VISUAL_HEIGHT = 180;

type SourceParagraph = {
  heading?: boolean;
  glyphs: ReturnType<typeof measureText>;
  list?: { key: number; type: ListType; number: number; count: number };
};
type Block = {
  role: SlideTextArea["role"];
  x: number;
  width: number;
  paragraphs: SourceParagraph[];
};
type FittedBlock = Omit<Block, "paragraphs"> & {
  pointSize: number;
  paragraphs: (Omit<SourceParagraph, "glyphs"> & {
    lines: ReturnType<typeof wrapText>;
    indent: number;
    gapAfter: number;
  })[];
};

function plainText(text: string, font: ThemeFont, bold = false): SourceParagraph {
  return { glyphs: measureText([{ type: "text", text }], font.label, bold) };
}

function contentParagraphs(content: SlideContent, font: ThemeFont): SourceParagraph[] {
  return content.blocks.flatMap((block, key): SourceParagraph[] =>
    block.type === "paragraph"
      ? [{ glyphs: measureText(block.inlines, font.label) }]
      : block.items.map(({ inlines }, index) => ({
          glyphs: measureText(inlines, font.label),
          list: { key, type: block.type, number: index + 1, count: block.items.length },
        })),
  );
}

function columnParagraphs({ heading, content }: SlideColumn, font: ThemeFont): SourceParagraph[] {
  return [
    ...(heading ? [{ ...plainText(heading, font, true), heading: true }] : []),
    ...contentParagraphs(content, font),
  ];
}

/** Leaves room for the widest number in the list. */
function markerWidth(list: SourceParagraph["list"], pointSize: number) {
  if (!list) return 0;
  const digits = list.type === "orderedList" ? String(list.count).length : 1;
  return Math.round(pointSize * (0.65 + 0.6 * digits));
}

function fitAt({ paragraphs, ...block }: Block, pointSize: number): FittedBlock {
  return {
    ...block,
    pointSize,
    paragraphs: paragraphs.map(({ glyphs, ...paragraph }) => {
      const indent = markerWidth(paragraph.list, pointSize);
      const lines = wrapText(glyphs, pointSize, block.width - indent);
      return { ...paragraph, lines, indent, gapAfter: Math.floor(pointSize * PARAGRAPH_GAP) };
    }),
  };
}

function blockHeight({ paragraphs, pointSize }: FittedBlock) {
  return paragraphs.reduce(
    (height, { lines, gapAfter }) => height + lines.length * pointSize * LINE_SPACING + gapAfter,
    0,
  );
}

/** Gives every block the largest shared type size that fits. Sizes above the preferred one must also leave space to spare. */
function fit(blocks: Block[], height: number, { largest, preferred, smallest }: Sizes) {
  for (let pointSize = largest; ; pointSize = Math.max(smallest, pointSize - 2)) {
    const fitted = blocks.map((block) => fitAt(block, pointSize));
    const used = Math.max(0, ...fitted.map(blockHeight));
    if (used <= height * (pointSize > preferred ? 0.8 : 1) || pointSize === smallest) {
      return { blocks: fitted, spare: height - used };
    }
  }
}

type Position = { page: number; y: number };

/** Lays a block out from a position, continuing on later pages when it is too long. */
function flow(
  block: FittedBlock,
  start: Position,
  pages: SlideTextArea[][],
  boxOverride?: Rect,
): Position {
  const { role, x, width, pointSize } = block;
  const lineHeight = pointSize * LINE_SPACING;
  const bottom = boxOverride ? boxOverride.y + Math.max(lineHeight, boxOverride.height) : BOTTOM;
  const nextTop = boxOverride?.y ?? CONTINUED_TOP;
  const capacityFrom = (top: number) => Math.floor((bottom - top + 0.01) / lineHeight);
  let { page, y } = start;
  let area: SlideTextArea | undefined;
  let offset = 0;
  for (const { lines, list, indent, ...paragraph } of block.paragraphs) {
    let line = 0;
    while (line < lines.length) {
      const capacity = capacityFrom(y);
      const fitsOnNextPage = line === 0 && lines.length <= capacityFrom(nextTop);
      if (capacity < 1 || (lines.length > capacity && fitsOnNextPage)) {
        page += 1;
        y = nextTop;
        area = undefined;
        continue;
      }
      if (!area) {
        const box = {
          x,
          y,
          width,
          height: boxOverride?.height ?? BOTTOM - y,
          anchor: "top" as const,
        };
        area = { role, ...box, pointSize, lineHeight, paragraphs: [] };
        (pages[page] ??= []).push(area);
      }
      const shown = lines.slice(line, line + capacity);
      const previous = area.paragraphs.at(-1)?.list;
      // The rest of a split item has no marker, so it lines up with plain text.
      const item = line === 0 ? list : undefined;
      area.paragraphs.push({
        ...paragraph,
        inlines: unwrapText(shown),
        lines: shown.map(({ inlines }) => inlines),
        lineStarts: shown.map(({ inlines, typedBreak }) => {
          const start = offset;
          for (const run of inlines) offset += run.text.length;
          if (typedBreak) offset++;
          return start;
        }),
        y,
        indent: item ? indent : 0,
        list: item && {
          key: item.key,
          type: item.type,
          number: item.number,
          start: previous?.key === item.key ? previous.start : item.number,
        },
      });
      y += shown.length * lineHeight;
      line += shown.length;
    }
    y += paragraph.gapAfter;
    offset = paragraph.heading ? 0 : offset + 1;
  }
  return { page, y };
}

/** Extends the last box on a page down to where the next one starts. */
function endBoxAt({ page, y }: Position, pages: SlideTextArea[][]) {
  const area = pages[page]?.at(-1);
  if (area) area.height = y - area.y;
}

/** Stacks the title and subtitle from the top of the slide. */
function layoutHeader(title: Block, subtitle: Block | undefined, pages: SlideTextArea[][]) {
  const [fittedTitle] = fit([title], HEADER_HEIGHT - (subtitle ? 40 : 0), titleSizes).blocks;
  let end = flow(fittedTitle!, { page: 0, y: TOP }, pages);
  if (subtitle) {
    endBoxAt(end, pages);
    const [fitted] = fit([subtitle], HEADER_HEIGHT - (end.y - TOP), subtitleSizes).blocks;
    end = flow(fitted!, end, pages);
  }
  return { end, titleSize: fittedTitle!.pointSize };
}

/** The title grows up from the middle and the subtitle down, so editing one never covers the other. */
function layoutIntro(title: Block, subtitle: Block | undefined, pages: SlideTextArea[][]) {
  const upper = fit([title], INTRO_SPLIT - TOP, titleSizes);
  const lower = fit(subtitle ? [subtitle] : [], BOTTOM - INTRO_SPLIT, subtitleSizes);
  if (upper.spare < 0 || lower.spare < 0) {
    layoutHeader(title, subtitle, pages);
    return;
  }
  flow(upper.blocks[0]!, { page: 0, y: TOP + upper.spare }, pages);
  const bottom = INTRO_SPLIT - upper.blocks[0]!.paragraphs[0]!.gapAfter;
  Object.assign(pages[0]![0]!, { y: TOP, height: bottom - TOP, anchor: "bottom" });
  for (const block of lower.blocks) flow(block, { page: 0, y: INTRO_SPLIT }, pages);
}

/** Enlarges the type and spreads the paragraphs when there is little text, within the limits above. */
function layoutBody(
  blocks: Block[],
  { end, titleSize }: ReturnType<typeof layoutHeader>,
  pages: SlideTextArea[][],
) {
  const columns = blocks.length > 1;
  const sizes = columns ? columnSizes : bodySizes;
  const largest = Math.max(sizes.preferred, Math.min(sizes.largest, titleSize - 6));
  const top = end.y + HEADER_GAP + (columns ? RULE_GAP : 0);
  const fitted = fit(blocks, BOTTOM - top, { ...sizes, largest });
  const gaps = Math.max(...blocks.map(({ paragraphs }) => paragraphs.length));
  const extra = (0.7 * Math.max(0, fitted.spare)) / gaps;
  const start = { page: end.page, y: top + Math.min(extra, 24) };
  endBoxAt({ ...start, y: start.y - (columns ? RULE_GAP : 0) }, pages);
  for (const block of fitted.blocks) {
    for (const paragraph of block.paragraphs) {
      // The PowerPoint file stores whole points.
      if (!paragraph.heading) {
        paragraph.gapAfter += Math.floor(Math.min(extra, 0.9 * block.pointSize));
      }
    }
    flow(block, start, pages);
  }
}

type Placement = { index: number; area: VisualArea };
type CheckVisual = (rect: Rect) => VisualArea;

/** Puts a visual below or beside its text, or on a page of its own when neither has room. */
function layoutVisual(
  block: Block | undefined,
  start: Position,
  check: CheckVisual,
  pages: SlideTextArea[][],
  layoutText: () => void,
): Placement {
  const top = start.y;
  const available = BOTTOM - top;
  const candidates: { text?: FittedBlock; area: VisualArea }[] = [];
  if (!block) {
    const area = check({ ...BODY, y: top, height: available });
    if (!area.error) candidates.push({ area });
  } else
    for (const width of [BODY.width, 310, LEFT_COLUMN.width]) {
      const below = width === BODY.width;
      const text = fit([{ ...block, width }], available - (below ? VISUAL_HEIGHT : 0), {
        largest: 24,
        preferred: 24,
        smallest: 18,
      });
      if (text.spare < 0) continue;
      const fitted = text.blocks[0]!;
      const y = below ? top + blockHeight(fitted) + 16 : top;
      const area = check({
        x: below ? BODY.x : BODY.x + width + 32,
        width: below ? BODY.width : BODY.width - width - 32,
        y,
        height: BOTTOM - y,
      });
      if (area.error) continue;
      candidates.push({ text: fitted, area });
    }
  // Prefer readable type, then the largest available rectangle.
  const best = candidates.sort(
    (a, b) =>
      b.area.size - a.area.size ||
      b.area.width * b.area.height - a.area.width * a.area.height ||
      (b.text?.pointSize ?? 0) - (a.text?.pointSize ?? 0),
  )[0];
  if (!best) {
    layoutText();
    return visualPage(check, pages);
  }
  if (best.text) {
    if (block?.role === "body") endBoxAt(start, pages);
    flow(best.text, start, pages);
    endBoxAt({ ...start, y: best.area.y > top ? best.area.y - 8 : BOTTOM }, pages);
  }
  return { index: start.page, area: best.area };
}

function visualPage(check: CheckVisual, pages: SlideTextArea[][]): Placement {
  const area = check({ ...BODY, y: CONTINUED_TOP, height: BOTTOM - CONTINUED_TOP });
  pages.push([]);
  return { index: pages.length - 1, area };
}

/** Keeps both columns above the visual, or gives the visual the next page. */
function layoutColumnsAndVisual(
  columns: Block[],
  header: ReturnType<typeof layoutHeader>,
  check: CheckVisual,
  pages: SlideTextArea[][],
): Placement {
  const top = header.end.y + HEADER_GAP + RULE_GAP;
  const text = fit(columns, BOTTOM - top - VISUAL_HEIGHT - 16, {
    largest: 20,
    preferred: 20,
    smallest: 16,
  });
  if (text.spare >= 0) {
    const y = top + Math.max(...text.blocks.map(blockHeight)) + 16;
    const area = check({ ...BODY, y, height: BOTTOM - y });
    if (!area.error) {
      const start = { page: header.end.page, y: top };
      endBoxAt({ ...start, y: top - RULE_GAP }, pages);
      for (const block of text.blocks) {
        flow(block, start, pages);
        endBoxAt({ ...start, y: y - 8 }, pages);
      }
      return { index: start.page, area };
    }
  }
  layoutBody(columns, header, pages);
  return visualPage(check, pages);
}

/** Sets the statement in a panel and gives the space below it to the explanation and the visual. */
function layoutCallout(
  statement: Block,
  explanation: Block | undefined,
  { end }: ReturnType<typeof layoutHeader>,
  check: CheckVisual | undefined,
  pages: SlideTextArea[][],
): Placement | undefined {
  const top = end.y + HEADER_GAP + PANEL.y;
  const available = BOTTOM - top - PANEL.y;
  const alone = !explanation && !check;
  const share = alone ? 1 : check ? 0.34 : 0.5;
  const fitted = fit([statement], available * share, statementSizes);
  const block = fitted.blocks[0]!;
  const gap = block.paragraphs.at(-1)!.gapAfter;
  const start = { page: end.page, y: top + (alone ? Math.max(0, fitted.spare) * 0.4 : 0) };
  endBoxAt({ ...start, y: top - PANEL.y }, pages);
  const after = flow(block, start, pages);
  endBoxAt({ ...after, y: after.y - gap }, pages);
  const next = { page: after.page, y: after.y - gap + PANEL.y + HEADER_GAP };
  const layoutText = () => {
    if (explanation)
      flow(fit([explanation], BOTTOM - next.y, explanationSizes).blocks[0]!, next, pages);
  };
  if (check) return layoutVisual(explanation, next, check, pages, layoutText);
  layoutText();
}

/** The panel follows its statement onto every page the statement reaches. */
function textArtwork({ role, x, y, width, height }: SlideTextArea): SlideArtwork[] {
  if (role === "leftColumn" || role === "rightColumn")
    return [{ x: x - 10, y: y - RULE_GAP, width: width + 20, height: 2 }];
  if (role !== "statement") return [];
  const panel = { x: x - PANEL.left, y: y - PANEL.y, height: height + 2 * PANEL.y };
  return [
    { ...panel, width: width + PANEL.left + PANEL.right, opacity: 0.12 },
    { ...panel, width: PANEL.bar },
  ];
}

function continuationArea(title: SourceParagraph, font: ThemeFont) {
  const heading = (paragraph: SourceParagraph): Block => ({
    role: "continuation",
    ...BODY,
    paragraphs: [paragraph],
  });
  const oneLine = { largest: 24, preferred: 24, smallest: 14 };
  const height = 24 * (LINE_SPACING + PARAGRAPH_GAP);
  const suffix = plainText(" (continued)", font, true);
  const full = fit([heading({ glyphs: [...title.glyphs, ...suffix.glyphs] })], height, oneLine);
  const pages: SlideTextArea[][] = [];
  const [block] =
    full.spare < 0
      ? fit([heading(plainText("Continued", font, true))], height, oneLine).blocks
      : full.blocks;
  flow(block!, { page: 0, y: TOP }, pages);
  endBoxAt({ page: 0, y: CONTINUED_TOP - RULE_GAP }, pages);
  return pages[0]![0]!;
}

function layoutArtwork(layout: SlideLayoutKind): SlideArtwork[] {
  const bar = { x: 0, y: 0, width: 8, height: HEIGHT };
  if (layout !== "title" && layout !== "sectionDivider") return [bar];
  const ring = { shape: "ellipse", stroke: 2, opacity: 0.55 } as const;
  return [
    bar,
    { x: 681, y: 0, width: 279, height: HEIGHT, opacity: 0.15 },
    { ...ring, x: 732, y: 181, width: 153, height: 153 },
    { ...ring, x: 765, y: 214, width: 87, height: 87 },
  ];
}

/** Rewrap only edited roles. The automatic layout still chooses the type and paragraph spacing. */
function placeText(block: Block, rect: Rect, pages: SlideTextArea[][]) {
  const start = pages.findIndex((areas) => areas.some((area) => area.role === block.role));
  if (start < 0) return;
  const original = pages[start]!.find((area) => area.role === block.role)!;
  const fitted = fitAt({ ...block, x: rect.x, width: rect.width }, original.pointSize);
  const bodyGap = pages
    .flat()
    .filter((area) => area.role === block.role)
    .flatMap((area) => area.paragraphs)
    .find((p) => !p.heading)?.gapAfter;
  for (const p of fitted.paragraphs) if (!p.heading && bodyGap !== undefined) p.gapAfter = bodyGap;
  for (const areas of pages) {
    const index = areas.findIndex((area) => area.role === block.role);
    if (index >= 0) areas.splice(index, 1);
  }
  flow(fitted, { page: start, y: rect.y }, pages, rect);
  if (original.anchor === "bottom") {
    for (const areas of pages) {
      const area = areas.find((a) => a.role === block.role);
      if (!area) continue;
      area.anchor = "bottom";
      const last = area.paragraphs.at(-1)!;
      const shift = rect.y + rect.height - last.y - last.lines.length * area.lineHeight;
      for (const paragraph of area.paragraphs) paragraph.y += shift;
    }
  }
}

function pageBoxes(page: SlidePage): SlideBoxes {
  const result: SlideBoxes = {};
  for (const { role, x, y, width, height } of page.areas)
    if (role !== "continuation") result[role] = { x, y, width, height };
  if (page.visual) {
    const { x, y, width, height, citation } = page.visual;
    result.visual = { x, y, width, height: citation ? citation.y + citation.height - y : height };
  }
  return result;
}

/**
 * Turns one slide into the PowerPoint slides it needs. This is the only place that wraps text,
 * chooses type sizes and positions text boxes.
 */
function layoutSlide(slide: Slide, theme: SlideThemeId, measure?: MeasureEquation): SlidePage[] {
  const palette = slideThemes[theme];
  const { heading, body, accent } = palette;
  const divider = slide.layout === "sectionDivider";
  const intro = slide.layout === "title" || divider;
  const frame = intro ? INTRO : BODY;
  const titleText = plainText(slide.title, heading, true);
  const title: Block = {
    role: "title",
    ...frame,
    paragraphs: [titleText],
  };
  const subtitle: Block | undefined = slide.subtitle
    ? { role: "subtitle", ...frame, paragraphs: [plainText(slide.subtitle, body)] }
    : undefined;
  const pages: SlideTextArea[][] = [[]];
  const blocks: Block[] = subtitle ? [title, subtitle] : [title];
  let placement: Placement | undefined;
  const visual = slideVisual(slide);
  const cited = slide.sourceReferences.length > 0;
  const check = visual && ((rect: Rect) => visualArea(visual, rect, body.label, cited, measure));
  if (slide.layout === "titleAndContent") {
    const paragraphs = contentParagraphs(slide.body, body);
    const header = layoutHeader(title, subtitle, pages);
    const block: Block = { role: "body", ...BODY, paragraphs };
    const layoutText = () => layoutBody([block], header, pages);
    const start = { page: header.end.page, y: header.end.y + HEADER_GAP };
    if (check && !paragraphs.length) {
      // A visual without text takes the whole space below the header.
      endBoxAt(start, pages);
      placement = layoutVisual(undefined, start, check, pages, () => {});
    } else {
      blocks.push(block);
      if (check) placement = layoutVisual(block, start, check, pages, layoutText);
      else layoutText();
    }
  } else if (slide.layout === "twoColumn") {
    const left = columnParagraphs(slide.leftColumn, body);
    const right = columnParagraphs(slide.rightColumn, body);
    const columns: Block[] = [
      { role: "leftColumn", ...LEFT_COLUMN, paragraphs: left },
      { role: "rightColumn", ...RIGHT_COLUMN, paragraphs: right },
    ];
    blocks.push(...columns);
    const header = layoutHeader(title, subtitle, pages);
    if (check) placement = layoutColumnsAndVisual(columns, header, check, pages);
    else layoutBody(columns, header, pages);
  } else if (slide.layout === "callout") {
    const x = BODY.x + PANEL.left;
    const statement: Block = {
      role: "statement",
      x,
      width: BODY.width - PANEL.left - PANEL.right,
      paragraphs: [plainText(slide.statement, heading, true)],
    };
    const explanation: Block | undefined = slide.explanation && {
      role: "explanation",
      ...BODY,
      paragraphs: contentParagraphs(slide.explanation, body),
    };
    blocks.push(statement, ...(explanation ? [explanation] : []));
    const header = layoutHeader(title, subtitle, pages);
    placement = layoutCallout(statement, explanation, header, check, pages);
  } else layoutIntro(title, subtitle, pages);
  if (placement && check && slide.boxes?.visual) placement.area = check(slide.boxes.visual);

  if (slide.boxes) {
    for (const block of blocks) {
      const rect = block.role !== "continuation" && slide.boxes[block.role];
      if (rect) placeText(block, rect, pages);
    }
    for (let index = pages.length - 1; index >= 0; index--) {
      if (pages[index]!.length || placement?.index === index) continue;
      pages.splice(index, 1);
      if (placement && placement.index > index) placement.index--;
    }
  }
  const continued = pages.length > 1 ? [continuationArea(titleText, heading)] : [];
  return pages.map((areas, index) => ({
    ...(placement?.index === index ? { visual: placement.area } : {}),
    background: divider ? palette.divider : palette.background,
    foreground: divider ? palette.dividerText : palette.foreground,
    accent,
    heading,
    body,
    artwork: layoutArtwork(slide.layout),
    rules: areas.flatMap(textArtwork),
    areas:
      index === 0 ||
      (slide.boxes &&
        (areas.some((a) => a.role === "title" || a.y < CONTINUED_TOP) ||
          (placement?.index === index && placement.area.y < CONTINUED_TOP)))
        ? areas
        : [...continued, ...areas],
  }));
}

/** Lays out a whole deck. `number` is the PowerPoint slide number of the first page. */
function layoutDeck(
  { sections, theme }: { sections: { slides: Slide[] }[]; theme: SlideThemeId },
  measure?: MeasureEquation,
) {
  let number = 1;
  return sections
    .flatMap(({ slides }) => slides)
    .map((slide) => {
      const pages = layoutSlide(slide, theme, measure);
      const first = number;
      number += pages.length;
      return { slide, pages, number: first };
    });
}

/** The strip at the bottom of every slide. The footer always stays on one line. */
function layoutFooter(theme: SlideThemeId, text = "") {
  const width = 740;
  const { glyphs } = plainText(text, slideThemes[theme].body);
  let pointSize = 11;
  while (pointSize > 6 && wrapText(glyphs, pointSize, width).length > 1) pointSize -= 1;
  const strip = { y: 506, height: 17 };
  return {
    pointSize,
    text: { ...strip, x: BODY.x, width },
    number: { ...strip, x: 820, width: 80 },
  };
}

export const slidePresentation = {
  visualArea,
  boxLimits,
  pageBoxes,
  codeLayout,
  diagramBreakpoints,
  connection,
  contain,
  readEquation,
  citationLines,
  wrapCitation,
  width: WIDTH,
  height: HEIGHT,
  themes: slideThemes,
  layout: layoutSlide,
  layoutDeck,
  footer: layoutFooter,
} as const;
