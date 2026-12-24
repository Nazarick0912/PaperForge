import {
  diagramLayout,
  slidePresentation,
  type SlideThemeId,
  tableLayout,
  type SlideDiagram,
  type SlideVisual,
  type VisualRect,
} from "@paperforge/shared";
import type PptxGenJS from "pptxgenjs";
import { readJpegDimensions } from "../../services/documents/jpeg-validation.js";
import { slideEquation } from "./slide-equation.js";
import type { SlideDeckRepository } from "./persistence-routes.js";

type Page = ReturnType<InstanceType<typeof PptxGenJS.default>["addSlide"]>;
type Finish = (xml: string) => string;

function position({ x, y, width, height }: VisualRect) {
  return { x: x / 72, y: y / 72, w: width / 72, h: height / 72 };
}

function connect(xml: string, diagram: SlideDiagram, boxes: VisualRect[], accent: string) {
  const ids = new Map<string, number>();
  let last = 0;
  for (const match of xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]*)"/g)) {
    const id = Number(match[1]);
    ids.set(match[2]!, id);
    last = Math.max(last, id);
  }
  const emu = (n: number) => Math.round(n * 12700);
  const connectors = diagram.links
    .map(({ from, to }, index) => {
      const both = diagram.structure === "cycle" && boxes.length === 2;
      if (both && index) return "";
      const start = ids.get("Node " + from),
        end = ids.get("Node " + to);
      if (!start || !end) throw new Error("Missing PowerPoint diagram node.");
      const { site, x1, x2, y1, y2 } = slidePresentation.connection(boxes[from]!, boxes[to]!);
      return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${++last}" name="Link ${index}"/><p:cNvCxnSpPr><a:stCxn id="${start}" idx="${site}"/><a:endCxn id="${end}" idx="${(site + 2) % 4}"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm flipH="${Number(x1 > x2)}" flipV="${Number(y1 > y2)}"><a:off x="${emu(Math.min(x1, x2))}" y="${emu(Math.min(y1, y2))}"/><a:ext cx="${emu(Math.abs(x2 - x1))}" cy="${emu(Math.abs(y2 - y1))}"/></a:xfrm><a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln w="38100"><a:solidFill><a:srgbClr val="${accent}"/></a:solidFill>${both ? '<a:headEnd type="triangle" w="lg" len="lg"/>' : ""}<a:tailEnd type="triangle" w="lg" len="lg"/></a:ln></p:spPr></p:cxnSp>`;
    })
    .join("");
  return xml.replace("</p:spTree>", connectors + "</p:spTree>");
}

function replaceParagraphs(name: string, paragraphs: string): Finish {
  return (xml) => {
    const edited = xml.replace(/<p:sp>.*?<\/p:sp>/gs, (shape) =>
      shape.includes('name="' + name + '"')
        ? shape.replace(/<a:p>.*?<\/a:p>/s, () => paragraphs)
        : shape,
    );
    if (edited === xml) throw new Error("PowerPoint could not insert " + name);
    return edited;
  };
}

/** Apply the returned function to this page's XML after PptxGenJS writes its shapes. */
export function addSlideVisual(
  page: Page,
  visual: SlideVisual,
  rect: VisualRect,
  image?: ReturnType<SlideDeckRepository["readFigure"]>,
  themeId: SlideThemeId = "academic-clean",
  size = 28,
): Finish {
  const theme = slidePresentation.themes[themeId];
  const accent = theme.accent.slice(1),
    fg = theme.foreground.slice(1),
    bg = theme.background.slice(1),
    tint = theme.tint.slice(1);
  switch (visual.kind) {
    case "figure": {
      if (!image) throw new Error("The source figure is unavailable.");
      const bytes = Buffer.from(image.bytes);
      const dimensions =
        image.mimeType === "image/png"
          ? { widthPx: bytes.readUInt32BE(16), heightPx: bytes.readUInt32BE(20) }
          : readJpegDimensions(bytes);
      if (!dimensions) throw new Error("The source image has no dimensions.");
      page.addImage({
        ...position(slidePresentation.contain(rect, dimensions.widthPx, dimensions.heightPx)),
        objectName: "Source figure",
        altText: visual.altText,
        data: `data:${image.mimeType};base64,${bytes.toString("base64")}`,
      });
      return (xml) => xml;
    }
    case "table": {
      const layout = tableLayout(visual, rect, theme.body.label);
      if (!layout) throw new Error("The table does not fit at 12 pt.");
      const rows = [visual.header, ...visual.rows].map((row, i) =>
        row.map((text) => ({
          text,
          options: {
            bold: i === 0,
            fill: { color: i === 0 ? accent : tint },
            color: i === 0 ? bg : fg,
          },
        })),
      );
      page.addTable(rows, {
        ...position({ ...rect, y: layout.y, height: layout.height }),
        objectName: "Teaching table",
        autoPage: false,
        rowH: layout.heights.map((h) => h / 72),
        fontFace: theme.body.label,
        fontSize: layout.size,
        margin: [layout.padY / 72, layout.padX / 72, layout.padY / 72, layout.padX / 72],
        border: { type: "solid", pt: 1, color: bg },
        valign: "middle",
      });
      // PptxGenJS assigns table IDs separately and can collide with the title.
      return (xml) => {
        const last = Math.max(
          ...Array.from(xml.matchAll(/<p:cNvPr id="(\d+)"/g), (m) => Number(m[1])),
        );
        return xml.replace(
          /<p:cNvPr id="\d+" name="Teaching table"/,
          `<p:cNvPr id="${last + 1}" name="Teaching table"`,
        );
      };
    }
    case "diagram": {
      const layout = diagramLayout(visual, rect, theme.body.label);
      if (!layout) throw new Error("The diagram does not fit at 12 pt.");
      layout.boxes.forEach((box, i) =>
        page.addText(visual.labels[i]!, {
          ...position(box),
          objectName: "Node " + i,
          shape: "rect",
          isTextBox: false,
          fontFace: theme.body.label,
          margin: [4, 7, 4, 7],
          fontSize: layout.size,
          align: "center",
          valign: "middle",
          color: bg,
          fill: { color: accent },
        }),
      );
      return (xml) => connect(xml, visual, layout.boxes, accent);
    }
    case "code": {
      const layout = slidePresentation.codeLayout(visual.block.text, rect);
      if (!layout) throw new Error("The code does not fit at 12 pt.");
      const y = rect.y + (rect.height - layout.height) / 2;
      page.addText("", {
        ...position({ ...rect, y, height: layout.height }),
        objectName: "Code",
        fontFace: "Consolas",
        fontSize: layout.size,
        margin: [14, 16, 14, 16],
        align: "left",
        valign: "top",
        wrap: false,
        paraSpaceAfter: 0,
        lineSpacing: layout.lineHeight,
        color: fg,
        fill: { color: tint },
      });
      // A soft line break keeps the wrapped line in its original paragraph.
      // A hanging indent and tab stops preserve the actual code characters.
      const indent = Math.round(12700 * layout.size * 4 * 0.55);
      const run = `<a:rPr sz="${layout.size * 100}"><a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="Consolas"/></a:rPr>`;
      const paragraphs = layout.original
        .map((parts) => {
          const text = parts
            .map((part) => {
              const escaped = part
                .replaceAll("&", "&amp;")
                .replaceAll("<", "&lt;")
                .replaceAll(">", "&gt;");
              return `<a:r>${run}<a:t>${escaped}</a:t></a:r>`;
            })
            .join(`<a:br>${run}</a:br>`);
          return `<a:p><a:pPr marL="${indent}" indent="-${indent}" defTabSz="${indent}"><a:lnSpc><a:spcPts val="${layout.lineHeight * 100}"/></a:lnSpc><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/></a:pPr>${text}<a:endParaRPr sz="${layout.size * 100}"/></a:p>`;
        })
        .join("");
      return replaceParagraphs("Code", paragraphs);
    }
    case "maths": {
      const equation = slideEquation(visual, size, fg);
      page.addText("", {
        ...position(rect),
        objectName: "Equation",
        fontSize: size,
        color: fg,
        align: "center",
        valign: "middle",
        margin: 0,
      });
      return replaceParagraphs(
        "Equation",
        `<a:p><a:pPr algn="ctr"/>${equation}<a:endParaRPr sz="${size * 100}"/></a:p>`,
      );
    }
  }
}
