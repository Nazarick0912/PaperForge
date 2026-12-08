import type { SlideColumn, SlideContent, SlideDeck, SlideThemeId } from "@paperforge/shared";
import PptxGenJS from "pptxgenjs";

// NodeNext types the default as a CommonJS namespace, although the ESM entry exports the constructor.
const PowerPoint = PptxGenJS as unknown as typeof PptxGenJS.default;
type PptxSlide = ReturnType<InstanceType<typeof PowerPoint>["addSlide"]>;
type TextOptions = NonNullable<Parameters<PptxSlide["addText"]>[1]>;
type TextRun = Exclude<Parameters<PptxSlide["addText"]>[0], string>[number];

type Palette = {
  background: string;
  foreground: string;
  accent: string;
  divider: string;
  dividerText: string;
  heading: string;
  body: string;
};

// PowerPoint uses installed font names and RGB values instead of the browser's CSS font stacks.
const palettes = {
  "academic-clean": {
    background: "FFFFFF",
    foreground: "152346",
    accent: "4338CA",
    divider: "1D2B53",
    dividerText: "FFFFFF",
    heading: "Georgia",
    body: "Arial",
  },
  "slate-minimal": {
    background: "EDF3F4",
    foreground: "253438",
    accent: "2D746D",
    divider: "294640",
    dividerText: "EFFAF7",
    heading: "Arial",
    body: "Arial",
  },
  "warm-editorial": {
    background: "FFF2E1",
    foreground: "492719",
    accent: "B75035",
    divider: "67352A",
    dividerText: "FFF4E3",
    heading: "Georgia",
    body: "Trebuchet MS",
  },
  "deep-navy": {
    background: "0B1832",
    foreground: "EDF5FF",
    accent: "86D7FA",
    divider: "142B52",
    dividerText: "EDF5FF",
    heading: "Trebuchet MS",
    body: "Segoe UI",
  },
} satisfies Record<SlideThemeId, Palette>;

const SLIDE_HEIGHT = 7.5;
const LEFT = 0.85;
const CONTENT_WIDTH = 11.7;
const COLUMN_WIDTH = 5.65;
const CONTENT_BOTTOM = 6.85;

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

export function pptxFilename(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .slice(0, 80)
    .replace(/^-|-$/g, "");
  return `PaperForge${slug ? `-${slug}` : "-Slides"}.pptx`;
}

function contentRuns(content: SlideContent): TextRun[] {
  return content.blocks.flatMap((block) => {
    const paragraphs = block.type === "paragraph" ? [block] : block.items;

    return paragraphs.flatMap(({ inlines }, index) => {
      const bullet =
        block.type === "orderedList"
          ? { type: "number" as const, numberStartAt: index + 1 }
          : block.type === "unorderedList";

      return inlines.map(({ text, marks }, runIndex) => ({
        text: xmlText(text),
        options: {
          bold: marks?.includes("bold"),
          italic: marks?.includes("italic"),
          bullet: runIndex === 0 ? bullet : undefined,
          breakLine: runIndex === inlines.length - 1,
        },
      }));
    });
  });
}

function addColumn(
  slide: PptxSlide,
  column: SlideColumn,
  x: number,
  y: number,
  body: TextOptions,
  accent: string,
) {
  slide.addShape("rect", {
    x,
    y,
    w: COLUMN_WIDTH,
    h: 0.035,
    fill: { color: accent },
    line: { type: "none" },
  });
  const top = y + 0.18;
  if (column.heading) {
    slide.addText(xmlText(column.heading), {
      ...body,
      x: x + 0.13,
      y: top,
      w: COLUMN_WIDTH - 0.26,
      h: 0.58,
      bold: true,
    });
  }
  const bodyTop = column.heading ? top + 0.69 : top;
  slide.addText(contentRuns(column.content), {
    ...body,
    x: x + 0.13,
    y: bodyTop,
    w: COLUMN_WIDTH - 0.26,
    h: CONTENT_BOTTOM - bodyTop,
  });
}

export async function exportSlideDeck(deck: SlideDeck): Promise<ArrayBuffer> {
  const presentation = new PowerPoint();
  presentation.layout = "LAYOUT_WIDE";
  presentation.title = xmlText(deck.title);
  presentation.author = "PaperForge";

  const palette = palettes[deck.theme];
  for (const section of deck.sections) {
    for (const source of section.slides) {
      const slide = presentation.addSlide();
      const divider = source.layout === "sectionDivider";
      const intro = source.layout === "title" || divider;
      slide.background = { color: divider ? palette.divider : palette.background };
      slide.addShape("rect", {
        x: 0,
        y: 0,
        w: 0.12,
        h: SLIDE_HEIGHT,
        fill: { color: palette.accent },
        line: { type: "none" },
      });
      if (intro) {
        slide.addShape("rect", {
          x: 9.5,
          y: 0,
          w: 3.83,
          h: SLIDE_HEIGHT,
          fill: { color: palette.accent, transparency: 85 },
          line: { type: "none" },
        });
      }

      const textStyle: TextOptions = {
        color: divider ? palette.dividerText : palette.foreground,
        fontFace: palette.body,
        fontSize: 24,
        fit: "shrink",
        margin: 0,
        valign: "top",
      };
      const headingWidth = intro ? 8.45 : CONTENT_WIDTH;
      slide.addText(xmlText(source.title), {
        ...textStyle,
        x: LEFT,
        y: intro ? 1.9 : 0.55,
        w: headingWidth,
        h: intro ? 2.45 : 1.05,
        fontFace: palette.heading,
        fontSize: 40,
        bold: true,
        valign: intro ? "bottom" : "middle",
      });
      if (source.subtitle) {
        slide.addText(xmlText(source.subtitle), {
          ...textStyle,
          x: LEFT,
          y: intro ? 4.56 : 1.68,
          w: headingWidth,
          h: intro ? 1.6 : 0.64,
        });
      }

      const bodyTop = source.subtitle ? 2.59 : 1.9;
      const body = { ...textStyle, paraSpaceAfter: 9 };
      if (source.layout === "titleAndContent") {
        slide.addText(contentRuns(source.body), {
          ...body,
          x: LEFT,
          y: bodyTop,
          w: CONTENT_WIDTH,
          h: CONTENT_BOTTOM - bodyTop,
        });
      } else if (source.layout === "twoColumn") {
        addColumn(slide, source.leftColumn, LEFT, bodyTop, body, palette.accent);
        addColumn(
          slide,
          source.rightColumn,
          LEFT + CONTENT_WIDTH - COLUMN_WIDTH,
          bodyTop,
          body,
          palette.accent,
        );
      }
      if (source.speakerNotes) slide.addNotes(xmlText(source.speakerNotes));
    }
  }

  const file = await presentation.write({ outputType: "arraybuffer" });
  if (!(file instanceof ArrayBuffer)) throw new TypeError("Expected PPTX bytes");
  return file;
}
