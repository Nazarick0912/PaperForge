import {
  SlideLayoutKindSchema,
  slidePresentation,
  slideVisual,
  type Slide,
  type SlideArtwork,
  type SlideDeck,
  type SlideLayoutKind,
  type SlideTextArea,
  type SourceDocument,
} from "@paperforge/shared";
import type { SlideDeckRepository } from "./persistence-routes.js";
import { addSlideVisual } from "./pptx-visual.js";
import { equationTree } from "./slide-equation.js";
import PptxGenJS from "pptxgenjs";
import { finishPackage, type PackageStyle, type PlaceholderStyle } from "./pptx-package.js";

// NodeNext types the default as a CommonJS namespace, although the ESM entry exports the constructor.
const PowerPoint = PptxGenJS as unknown as typeof PptxGenJS.default;
type Presentation = InstanceType<typeof PowerPoint>;
type PptxSlide = ReturnType<Presentation["addSlide"]>;
type MasterObjects = NonNullable<Parameters<Presentation["defineSlideMaster"]>[0]["objects"]>;
type TextRun = Exclude<Parameters<PptxSlide["addText"]>[0], string>[number];

export const PPTX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export class UnsupportedPptxTextError extends Error {
  constructor() {
    super(
      "The deck contains characters PowerPoint cannot store. Remove hidden control characters from the deck text and save it before exporting.",
    );
  }
}

function xmlText(value: string): string {
  if (/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value)) {
    throw new UnsupportedPptxTextError();
  }
  return value;
}

const inches = (points: number) => points / 72;
const rgb = (color: string) => color.slice(1).toUpperCase();
const position = ({ x, y, width, height }: Omit<SlideArtwork, "opacity">) => ({
  x: inches(x),
  y: inches(y),
  w: inches(width),
  h: inches(height),
});

const layoutNames: Record<SlideLayoutKind, string> = {
  title: "Title",
  sectionDivider: "Section",
  titleAndContent: "Content",
  twoColumn: "Two columns",
  callout: "Callout",
};
const areaNames: Record<SlideTextArea["role"], string> = {
  title: "Title",
  continuation: "Title",
  subtitle: "Subtitle",
  body: "Content",
  leftColumn: "Left column",
  rightColumn: "Right column",
  statement: "Statement",
  explanation: "Explanation",
};

/** The prompts a new slide shows in PowerPoint. Their layout also gives each placeholder its position. */
function promptSlide(layout: SlideLayoutKind): Slide {
  const base = { id: layout, title: "Click to add title", sourceReferences: [] };
  const inlines = [{ type: "text" as const, text: "Click to add text" }];
  const content = { blocks: [{ type: "unorderedList" as const, items: [{ inlines }] }] };
  if (layout === "titleAndContent") return { ...base, layout, body: content };
  if (layout === "twoColumn")
    return { ...base, layout, leftColumn: { content }, rightColumn: { content } };
  if (layout === "callout")
    return { ...base, layout, statement: "Click to add statement", explanation: content };
  return { ...base, layout, subtitle: "Click to add subtitle" };
}

/** Theme colour names, so a colour change in PowerPoint reaches every slide. */
function schemeColors(layout: SlideLayoutKind) {
  return layout === "sectionDivider"
    ? { background: "tx2", text: "bg2" }
    : { background: "bg1", text: "tx1" };
}

function shapeOptions({ stroke, opacity = 1, ...shape }: SlideArtwork) {
  const color = { color: "accent1", transparency: Math.round(100 * (1 - opacity)) };
  return {
    ...position(shape),
    ...(stroke ? { line: { ...color, width: stroke } } : { fill: color }),
  };
}

/** Adds one PowerPoint layout per slide layout and returns the styles PptxGenJS cannot hold. */
function defineLayouts(presentation: Presentation, deck: SlideDeck): PackageStyle["layouts"] {
  const { theme } = deck;
  const footer = slidePresentation.footer(theme);
  const styles: PackageStyle["layouts"] = {};
  const used = new Set(deck.sections.flatMap(({ slides }) => slides.map(({ layout }) => layout)));
  for (const layout of SlideLayoutKindSchema.options) {
    // Decks without a callout keep the four layouts they were always exported with.
    if (layout === "callout" && !used.has(layout)) continue;
    const { artwork, areas } = slidePresentation.layout(promptSlide(layout), theme)[0]!;
    const { background, text: color } = schemeColors(layout);
    const placeholders: { name: string; text: string; style: PlaceholderStyle }[] = areas.map(
      ({ role, anchor, pointSize, paragraphs, ...box }) => ({
        name: areaNames[role],
        text: paragraphs[0]!.inlines[0]!.text,
        style: {
          ...box,
          color,
          anchor: anchor === "top" ? "t" : "b",
          heading: role === "title" || role === "statement",
          bullet: !!paragraphs[0]!.list,
          pointSize: paragraphs[0]!.list ? 24 : pointSize,
        },
      }),
    );
    placeholders.push({
      name: "Footer",
      text: "Footer",
      style: { ...footer.text, color, anchor: "ctr", pointSize: footer.pointSize },
    });
    styles[layoutNames[layout]] = Object.fromEntries(
      placeholders.map(({ name, style }) => [name, style]),
    );
    presentation.defineSlideMaster({
      title: layoutNames[layout],
      background: { color: background },
      objects: [
        ...artwork.map((shape) => ({
          text: { text: "", options: { shape: shape.shape ?? "rect", ...shapeOptions(shape) } },
        })),
        ...placeholders.map(({ name, text, style: { anchor, heading } }) => ({
          placeholder: {
            text,
            options: {
              name,
              objectName: name,
              type: name === "Title" ? "title" : "body",
              fontFace: heading ? "+mj-lt" : "+mn-lt",
              bold: heading,
              color,
              margin: 0,
              valign: anchor === "t" ? "top" : anchor === "b" ? "bottom" : "middle",
              fit: "shrink",
            },
          },
        })),
      ] as MasterObjects,
      slideNumber: {
        ...position(footer.number),
        fontFace: "+mn-lt",
        fontSize: footer.pointSize,
        color,
        align: "right",
        valign: "middle",
        margin: 0,
      },
    });
  }
  return styles;
}

/** One text box with real paragraphs. Only line breaks the author typed are kept. */
function textRuns({ paragraphs, pointSize }: SlideTextArea): TextRun[] {
  return paragraphs.flatMap(({ inlines, heading, list, indent, gapAfter }, index) => {
    const bullet = !list
      ? undefined
      : list.type === "unorderedList"
        ? { indent }
        : { indent, type: "number" as const, numberStartAt: list.start };
    const runs = inlines.flatMap(({ text, marks }) =>
      text.split("\n").map((part, line) => ({
        text: xmlText(part),
        options: {
          fontSize: pointSize,
          bold: heading || marks?.includes("bold"),
          italic: marks?.includes("italic"),
          softBreakBefore: line > 0,
        },
      })),
    );
    // PowerPoint joins numbered lists that touch. A tiny blank line, taken out of the gap, separates them.
    const next = paragraphs[index + 1]?.list;
    const touching =
      list?.type === "orderedList" && next?.type === "orderedList" && next.key !== list.key;
    const [first, ...rest] = runs.length ? runs : [{ text: "", options: { fontSize: pointSize } }];
    const paraSpaceAfter = touching ? gapAfter - 1 : gapAfter;
    const paragraph: TextRun[] = [
      { ...first, options: { ...first!.options, bullet, paraSpaceAfter } },
      ...rest,
    ];
    paragraph.at(-1)!.options!.breakLine = true;
    const spacer = { fontSize: 1, paraSpaceAfter: 0.01, breakLine: true };
    return touching ? [...paragraph, { text: " ", options: spacer }] : paragraph;
  });
}

export class VisualExportError extends Error {}
export async function exportSlideDeck(
  deck: SlideDeck,
  sources?: Pick<SlideDeckRepository, "readFigure" | "readSource">,
): Promise<ArrayBuffer> {
  const theme = slidePresentation.themes[deck.theme];
  const presentation = new PowerPoint();
  presentation.layout = "LAYOUT_WIDE";
  presentation.title = xmlText(deck.title);
  presentation.author = "PaperForge";
  presentation.theme = { headFontFace: theme.heading.label, bodyFontFace: theme.body.label };
  const layouts = defineLayouts(presentation, deck);
  const footer = slidePresentation.footer(deck.theme, deck.footer);

  const anchors = new Map<number, Record<string, string>>();
  const visuals = new Map<number, ReturnType<typeof addSlideVisual>>();
  const documents = new Map<string, SourceDocument>();
  for (const { slide: source, pages, number } of slidePresentation.layoutDeck(deck, equationTree)) {
    const { text: color } = schemeColors(source.layout);
    for (const [index, page] of pages.entries()) {
      const slide = presentation.addSlide({ masterName: layoutNames[source.layout] });
      for (const rule of page.rules) slide.addShape("rect", shapeOptions(rule));
      function addTextAreas() {
        for (const area of page.areas) {
          const name = areaNames[area.role];
          // Content layouts have no subtitle placeholder, so a subtitle there is a plain text box.
          const style = layouts[layoutNames[source.layout]]![name];
          const placeholder = style && name;
          // PptxGenJS overwrites slide valign with the master placeholder's default.
          const anchor = area.anchor === "top" ? "t" : "b";
          if (style && style.anchor !== anchor) {
            const pageNumber = number + index;
            anchors.set(pageNumber, { ...anchors.get(pageNumber), [name]: anchor });
          }
          slide.addText(textRuns(area), {
            ...position(area),
            ...(placeholder
              ? { placeholder }
              : {
                  objectName: name,
                  fontFace: "+mn-lt",
                  color,
                  margin: 0,
                  valign: "top",
                  fit: "shrink",
                }),
          });
        }
      }
      const textOnTop = source.boxes && page.visual;
      if (!textOnTop) addTextAreas();
      if (deck.footer) {
        slide.addText([{ text: xmlText(deck.footer), options: { fontSize: footer.pointSize } }], {
          ...position(footer.text),
          placeholder: "Footer",
        });
      }
      if (index === 0 && source.speakerNotes) slide.addNotes(xmlText(source.speakerNotes));
      if (page.visual) {
        const { visual, citation, error, size } = page.visual;
        const fail = (reason: string): never => {
          throw new VisualExportError(`Slide “${source.title}”. ${reason}`);
        };
        if (error) fail(error);
        const image = visual.kind === "figure" ? sources?.readFigure(visual) : undefined;
        if (visual.kind === "figure" && !image)
          fail("The figure is unavailable. Replace or remove it before exporting.");
        if (citation) {
          for (const { documentId } of source.sourceReferences) {
            if (documents.has(documentId)) continue;
            const document = sources?.readSource(documentId);
            if (document) documents.set(documentId, document);
          }
          const lines =
            slidePresentation.citationLines(
              source.sourceReferences,
              [...documents.values()],
              citation.width,
              theme.body.label,
            ) ?? fail("A cited source is unavailable.");
          if (lines.length > 2)
            fail("The citations need more space. Reduce the number of sources.");
          slide.addText(xmlText(lines.join("\n")), {
            ...position(citation),
            objectName: "Sources",
            fontFace: theme.body.label,
            fontSize: 12,
            color: rgb(theme.foreground),
            margin: 0,
            align: "center",
            valign: "top",
            paraSpaceAfter: 0,
            wrap: false,
          });
        }
        visuals.set(
          number + index,
          addSlideVisual(slide, visual, page.visual, image, deck.theme, size),
        );
      }
      if (textOnTop) addTextAreas();
    }
  }

  const hasChart = deck.sections.some(({ slides }) =>
    slides.some((slide) => slideVisual(slide)?.kind === "chart"),
  );
  const file = await presentation.write({ outputType: "arraybuffer" });
  if (!(file instanceof ArrayBuffer)) throw new TypeError("Expected PPTX bytes");
  return finishPackage(file, {
    anchors,
    visuals,
    colors: {
      dk1: rgb(theme.foreground),
      lt1: rgb(theme.background),
      dk2: rgb(theme.divider),
      lt2: rgb(theme.dividerText),
      accent1: rgb(theme.accent),
      ...(hasChart
        ? Object.fromEntries(theme.series.map((color, i) => ["accent" + (i + 2), rgb(color)]))
        : {}),
    },
    layouts,
  });
}
