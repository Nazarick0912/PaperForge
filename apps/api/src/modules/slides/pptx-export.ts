import { slidePresentation, type PlacedSlideText, type SlideDeck } from "@paperforge/shared";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";

// NodeNext types the default as a CommonJS namespace, although the ESM entry exports the constructor.
const PowerPoint = PptxGenJS as unknown as typeof PptxGenJS.default;
type PptxSlide = ReturnType<InstanceType<typeof PowerPoint>["addSlide"]>;
type TextOptions = NonNullable<Parameters<PptxSlide["addText"]>[1]>;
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

export function pptxFilename(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .slice(0, 80)
    .replace(/^-|-$/g, "");
  return `PaperForge${slug ? `-${slug}` : "-Slides"}.pptx`;
}

const inches = (points: number) => points / 72;
const rgb = (color: string) => color.slice(1).toUpperCase();

function listBullet(box: PlacedSlideText): TextOptions["bullet"] {
  if (box.marker === "bullet") return { indent: box.indent };
  if (box.marker !== undefined) {
    return { indent: box.indent, type: "number", numberStartAt: box.marker };
  }
}

function addTextBox(slide: PptxSlide, box: PlacedSlideText, fontFace: string, color: string) {
  const bullet = listBullet(box);
  const indent = bullet ? 0 : box.indent;
  const runs: TextRun[] = box.lines.flatMap((line, lineIndex) =>
    (line.length > 0 ? line : [{ text: " ", marks: undefined }]).map(
      ({ text, marks }, runIndex) => ({
        text: xmlText(text),
        options: {
          bold: marks?.includes("bold"),
          italic: marks?.includes("italic"),
          softBreakBefore: lineIndex > 0 && runIndex === 0,
          bullet: lineIndex === 0 && runIndex === 0 ? bullet : undefined,
        },
      }),
    ),
  );
  slide.addText(runs, {
    x: inches(box.x + indent),
    y: inches(box.y),
    w: inches(box.width - indent),
    h: inches(box.lineHeight * box.lines.length),
    fontFace,
    fontSize: box.pointSize,
    lineSpacing: box.lineHeight,
    color: rgb(color),
    fit: "none",
    wrap: false,
    margin: 0,
    valign: "top",
  });
}

async function normalizeSlideParagraphs(file: ArrayBuffer): Promise<ArrayBuffer> {
  const archive = await JSZip.loadAsync(file);
  const slideFiles = archive.file(/^ppt\/slides\/slide\d+\.xml$/);
  for (const entry of slideFiles) {
    const xml = await entry.async("string");
    // PptxGenJS 4.0.1 emits paragraph properties again for secondary runs. DrawingML allows
    // only the first set, which includes the list marker and spacing for the whole paragraph.
    const normalized = xml.replace(/<a:p>[\s\S]*?<\/a:p>/g, (paragraph) => {
      let seenProperties = false;
      return paragraph.replace(/<a:pPr(?:\s[^>]*)?>[\s\S]*?<\/a:pPr>/g, (properties) => {
        if (seenProperties) return "";
        seenProperties = true;
        return properties;
      });
    });
    if (normalized !== xml) archive.file(entry.name, normalized);
  }
  return archive.generateAsync({ type: "arraybuffer" });
}

export async function exportSlideDeck(deck: SlideDeck): Promise<ArrayBuffer> {
  const presentation = new PowerPoint();
  presentation.layout = "LAYOUT_WIDE";
  presentation.title = xmlText(deck.title);
  presentation.author = "PaperForge";

  for (const section of deck.sections) {
    for (const source of section.slides) {
      const pages = slidePresentation.layout(source, deck.theme);
      for (const [index, page] of pages.entries()) {
        const slide = presentation.addSlide();
        slide.background = { color: rgb(page.background) };

        for (const shape of page.decorations) {
          const transparency = Math.round(100 * (1 - (shape.opacity ?? 1)));
          slide.addShape(shape.shape ?? "rect", {
            x: inches(shape.x),
            y: inches(shape.y),
            w: inches(shape.width),
            h: inches(shape.height),
            fill: shape.fill ? { color: rgb(shape.fill), transparency } : undefined,
            line: shape.stroke
              ? { color: rgb(shape.stroke), transparency, width: shape.strokeWidth }
              : { type: "none" },
          });
        }
        for (const box of page.text) {
          addTextBox(
            slide,
            box,
            box.role === "title" ? page.heading.label : page.body.label,
            page.foreground,
          );
        }
        if (index === 0 && source.speakerNotes) slide.addNotes(xmlText(source.speakerNotes));
      }
    }
  }

  const file = await presentation.write({ outputType: "arraybuffer" });
  if (!(file instanceof ArrayBuffer)) throw new TypeError("Expected PPTX bytes");
  return normalizeSlideParagraphs(file);
}
