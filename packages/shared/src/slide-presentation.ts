import type { TextInlineNode } from "./schemas/portable-content.js";
import type { SlideContent, SlideThemeId } from "./schemas/slides/content.js";
import type { Slide, SlideColumn } from "./schemas/slides/layouts.js";

const georgia = { label: "Georgia", family: 'Georgia, "Times New Roman", serif' };
const arial = { label: "Arial", family: "Arial, Helvetica, sans-serif" };
const trebuchet = { label: "Trebuchet MS", family: '"Trebuchet MS", Arial, sans-serif' };
const segoe = { label: "Segoe UI", family: '"Segoe UI", Arial, sans-serif' };

const slideThemes = {
  "academic-clean": {
    label: "Academic Clean",
    background: "#ffffff",
    foreground: "#152346",
    accent: "#4338ca",
    divider: "#1d2b53",
    dividerText: "#ffffff",
    heading: georgia,
    body: arial,
  },
  "slate-minimal": {
    label: "Slate Minimal",
    background: "#edf3f4",
    foreground: "#253438",
    accent: "#2d746d",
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
    divider: "#67352a",
    dividerText: "#fff4e3",
    heading: georgia,
    body: trebuchet,
  },
  "deep-navy": {
    label: "Deep Navy",
    background: "#0b1832",
    foreground: "#edf5ff",
    accent: "#86d7fa",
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
    divider: string;
    dividerText: string;
    heading: { label: string; family: string };
    body: { label: string; family: string };
  }
>;

const slideTextSizes = {
  standard: { label: "Standard", titlePt: 40, bodyPt: 24 },
  large: { label: "Large", titlePt: 48, bodyPt: 30 },
} as const;

export type SlideTextSize = keyof typeof slideTextSizes;

type TextRole = "title" | "subtitle" | "body" | "columnHeading" | "continuation";
type Marker = "bullet" | number;
type ListInfo = { key: number; type: "orderedList" | "unorderedList" };
type Paragraph = { role: TextRole; inlines: TextInlineNode[]; marker?: Marker; list?: ListInfo };
type TextArea = { x: number; width: number };
type Rect = TextArea & { y: number; height: number };
type MeasuredParagraph = TextArea & {
  role: TextRole;
  lines: TextInlineNode[][];
  pointSize: number;
  lineHeight: number;
  indent: number;
  marker?: Marker;
  list?: ListInfo;
};

export type PlacedSlideText = MeasuredParagraph & { y: number };
type Decoration = Rect & {
  shape?: "ellipse";
  fill?: string;
  opacity?: number;
  stroke?: string;
  strokeWidth?: number;
};

const WIDTH = 960;
const HEIGHT = 540;
const TOP = 37;
const BOTTOM = 501;
const CONTINUATION_TOP = 69;
const LEFT = 60;
const BODY = { x: LEFT, width: 840 };
const INTRO = { x: LEFT, width: 585 };
const LEFT_COLUMN = { x: LEFT + 10, width: 390 };
const RIGHT_COLUMN = { x: 500, width: 390 };
const LIST_INDENT = 30;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function plain(role: TextRole, text: string, bold = false): Paragraph {
  return { role, inlines: [{ type: "text", text, marks: bold ? ["bold"] : undefined }] };
}

function bodyParagraphs(content: SlideContent): Paragraph[] {
  return content.blocks.flatMap((block, key) =>
    block.type === "paragraph"
      ? [{ role: "body", inlines: block.inlines }]
      : block.items.map(({ inlines }, index) => ({
          role: "body",
          inlines,
          marker: block.type === "orderedList" ? index + 1 : "bullet",
          list: { key, type: block.type },
        })),
  );
}

function columnParagraphs(column: SlideColumn): Paragraph[] {
  return [
    ...(column.heading ? [plain("columnHeading", column.heading, true)] : []),
    ...bodyParagraphs(column.content),
  ];
}

function glyphWidth(text: string, size: number, bold: boolean) {
  // Leave room for the slightly different metrics used by PowerPoint, Impress and fallback fonts.
  let em = 1.15;
  if (/^[ilI1|.,:;'`!\s]$/u.test(text)) em = 0.39;
  else if (/^[mMwW@%&]$/u.test(text)) em = 1.02;
  else if (/^[A-Z]$/u.test(text)) em = 0.78;
  else if (/^[\u0020-\u024F]$/u.test(text)) em = 0.64;
  return size * (em + (bold ? 0.05 : 0));
}

function wrapLines(inlines: TextInlineNode[], pointSize: number, width: number) {
  const letters = inlines.flatMap(({ text, marks }) =>
    Array.from(
      graphemes.segment(text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ")),
      ({ segment }) => ({
        segment,
        marks,
        width: glyphWidth(segment, pointSize, marks?.includes("bold") ?? false),
      }),
    ),
  );
  const lines: TextInlineNode[][] = [];
  let start = 0;
  let cursor = 0;
  let breakAfter = 0;
  let used = 0;

  function emit(end: number, nextStart = end) {
    const line: TextInlineNode[] = [];
    for (const { segment, marks } of letters.slice(start, end)) {
      const previous = line.at(-1);
      if (previous && previous.marks === marks) previous.text += segment;
      else line.push({ type: "text", text: segment, marks });
    }
    lines.push(line);
    start = nextStart;
    cursor = start;
    breakAfter = start;
    used = 0;
  }

  while (cursor < letters.length) {
    const letter = letters[cursor]!;
    if (letter.segment === "\n") emit(cursor, cursor + 1);
    else if (used + letter.width > width && cursor > start) {
      emit(breakAfter > start ? breakAfter : cursor);
    } else {
      used += letter.width;
      cursor += 1;
      if (letter.segment === " " || letter.segment === "-") breakAfter = cursor;
    }
  }
  emit(cursor);
  return lines;
}

function measure(paragraph: Paragraph, area: TextArea, pointSize: number): MeasuredParagraph {
  const indent = paragraph.marker === undefined ? 0 : LIST_INDENT;
  return {
    ...area,
    role: paragraph.role,
    marker: paragraph.marker,
    list: paragraph.list,
    indent,
    pointSize,
    lineHeight: Math.ceil(pointSize * 1.22),
    lines: wrapLines(paragraph.inlines, pointSize, area.width - indent - 8),
  };
}

function gap({ role, pointSize }: MeasuredParagraph) {
  return role === "body" ? Math.ceil(pointSize * 0.22) : 8;
}

function flowHeight(paragraphs: MeasuredParagraph[]) {
  return paragraphs.reduce(
    (height, paragraph) => height + paragraph.lines.length * paragraph.lineHeight + gap(paragraph),
    0,
  );
}

function paginate(paragraphs: MeasuredParagraph[], start: number) {
  let y = start;
  let page: PlacedSlideText[] = [];
  const pages = [page];
  for (const paragraph of paragraphs) {
    let line = 0;
    while (line < paragraph.lines.length) {
      const capacity = Math.floor((BOTTOM - y) / paragraph.lineHeight);
      const continuationCapacity = Math.floor((BOTTOM - CONTINUATION_TOP) / paragraph.lineHeight);
      const moveWholeParagraph =
        line === 0 &&
        paragraph.lines.length > capacity &&
        paragraph.lines.length <= continuationCapacity;
      if (capacity < 1 || moveWholeParagraph) {
        page = [];
        pages.push(page);
        y = CONTINUATION_TOP;
        continue;
      }
      const lines = paragraph.lines.slice(line, line + capacity);
      page.push({ ...paragraph, y, lines, marker: line === 0 ? paragraph.marker : undefined });
      y += lines.length * paragraph.lineHeight;
      line += lines.length;
    }
    y += gap(paragraph);
  }
  return { pages, end: y };
}

function* reductionSteps(extra: number, floor: number) {
  for (let size = extra; size > floor; size -= 2) yield size;
  yield floor;
}

function planSlide(slide: Slide, theme: SlideThemeId, size: SlideTextSize = "standard") {
  const palette = slideThemes[theme];
  const { titlePt, bodyPt } = slideTextSizes[size];
  const divider = slide.layout === "sectionDivider";
  const intro = slide.layout === "title" || divider;
  const headerArea = intro ? INTRO : BODY;
  const headerLimit = intro ? BOTTOM - TOP : 143;
  let header: MeasuredParagraph[] = [];
  for (const points of reductionSteps(titlePt, 26)) {
    header = [measure(plain("title", slide.title, true), headerArea, points)];
    if (slide.subtitle) {
      header.push(
        measure(
          plain("subtitle", slide.subtitle),
          headerArea,
          Math.min(bodyPt, Math.round(points * 0.65)),
        ),
      );
    }
    if (flowHeight(header) <= headerLimit) break;
  }
  const height = flowHeight(header);
  const headerStart = intro && height < BOTTOM - TOP ? Math.round((HEIGHT - height) / 2) : TOP;
  const { pages, end } = paginate(header, headerStart);
  const separators = new Map<number, Decoration[]>();

  const columns = slide.layout === "twoColumn";
  const regions = columns
    ? [
        { area: LEFT_COLUMN, paragraphs: columnParagraphs(slide.leftColumn) },
        { area: RIGHT_COLUMN, paragraphs: columnParagraphs(slide.rightColumn) },
      ]
    : slide.layout === "titleAndContent"
      ? [{ area: BODY, paragraphs: bodyParagraphs(slide.body) }]
      : [];
  const bodyStart = end + 10;
  let measuredRegions: MeasuredParagraph[][] = [];
  for (const points of reductionSteps(bodyPt, 16)) {
    measuredRegions = regions.map(({ area, paragraphs }) =>
      paragraphs.map((paragraph) => measure(paragraph, area, points)),
    );
    if (measuredRegions.every((region) => flowHeight(region) <= BOTTOM - bodyStart)) break;
  }
  const bodyPage = pages.length - 1;
  for (const region of measuredRegions) {
    paginate(region, bodyStart).pages.forEach((text, index) => {
      const pageIndex = bodyPage + index;
      const page = pages[pageIndex] ?? (pages[pageIndex] = []);
      page.push(...text);
      const first = text[0];
      if (columns && first) {
        const lines = separators.get(pageIndex) ?? [];
        lines.push({
          x: first.x - 10,
          y: first.y - 7,
          width: first.width + 20,
          height: 2,
          fill: palette.accent,
        });
        separators.set(pageIndex, lines);
      }
    });
  }

  const baseDecorations: Decoration[] = [
    { x: 0, y: 0, width: 8, height: HEIGHT, fill: palette.accent },
  ];
  if (intro) {
    baseDecorations.push(
      { x: 681, y: 0, width: 279, height: HEIGHT, fill: palette.accent, opacity: 0.15 },
      {
        shape: "ellipse",
        x: 732,
        y: 181,
        width: 153,
        height: 153,
        stroke: palette.accent,
        strokeWidth: 2,
        opacity: 0.55,
      },
      {
        shape: "ellipse",
        x: 765,
        y: 214,
        width: 87,
        height: 87,
        stroke: palette.accent,
        strokeWidth: 2,
        opacity: 0.55,
      },
    );
  }
  return pages.map((text, index) => ({
    background: divider ? palette.divider : palette.background,
    foreground: divider ? palette.dividerText : palette.foreground,
    heading: palette.heading,
    body: palette.body,
    decorations: [...baseDecorations, ...(separators.get(index) ?? [])],
    text:
      index === 0
        ? text
        : [{ ...measure(plain("continuation", "Continued"), BODY, 14), y: TOP }, ...text],
  }));
}

export const slidePresentation = {
  width: WIDTH,
  height: HEIGHT,
  themes: slideThemes,
  textSizes: slideTextSizes,
  layout: planSlide,
} as const;
