import {
  chartLayout,
  chartSeriesLabel,
  diagramLayout,
  slidePresentation,
  type SlideThemeId,
  tableLayout,
  type DiagramLayout,
  type SlideChart,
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

function connect(xml: string, layout: DiagramLayout, cycle: boolean, accent: string) {
  const ids = new Map<string, number>();
  let last = 0;
  for (const match of xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]*)"/g)) {
    const id = Number(match[1]);
    ids.set(match[2]!, id);
    last = Math.max(last, id);
  }
  const count = layout.boxes.length;
  const shapeId = (index: number) => {
    const id = ids.get(index < count ? "Node " + index : "Dot " + (index - count));
    if (!id) throw new Error("Missing PowerPoint diagram node.");
    return id;
  };
  const emu = (n: number) => Math.round(n * 12700);
  function line(
    { x1, y1, x2, y2, from, to, sites }: DiagramLayout["stems"][number],
    name: string,
    width: number,
    ends: string,
  ) {
    const glue = sites
      ? `<a:stCxn id="${shapeId(from)}" idx="${sites[0]}"/><a:endCxn id="${shapeId(to)}" idx="${sites[1]}"/>`
      : "";
    return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${++last}" name="${name}"/><p:cNvCxnSpPr>${glue}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm flipH="${Number(x1 > x2)}" flipV="${Number(y1 > y2)}"><a:off x="${emu(Math.min(x1, x2))}" y="${emu(Math.min(y1, y2))}"/><a:ext cx="${emu(Math.abs(x2 - x1))}" cy="${emu(Math.abs(y2 - y1))}"/></a:xfrm><a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln w="${width}"><a:solidFill><a:srgbClr val="${accent}"/></a:solidFill>${ends}</a:ln></p:spPr></p:cxnSp>`;
  }
  const both = cycle && count === 2;
  const head = (end: "headEnd" | "tailEnd") => `<a:${end} type="triangle" w="lg" len="lg"/>`;
  const connectors = [
    ...layout.stems.map((stem, index) => line(stem, "Stem " + index, 12700, "")),
    ...layout.edges.map((edge, index) =>
      both && index
        ? ""
        : line(
            edge,
            "Link " + index,
            layout.edges.length > 8 ? 25400 : 38100,
            edge.arrow ? (both ? head("headEnd") : "") + head("tailEnd") : "",
          ),
    ),
  ].join("");
  // Link labels cover part of their line, so the lines go underneath them.
  const label = xml.indexOf('name="Link label ');
  const at = label < 0 ? xml.indexOf("</p:spTree>") : xml.lastIndexOf("<p:sp>", label);
  return xml.slice(0, at) + connectors + xml.slice(at);
}

/** Describes the chart for a screen reader, including every value. */
function chartAltText(chart: SlideChart) {
  const values = chart.series.map(
    (series) =>
      chartSeriesLabel(series) +
      ": " +
      series.values.map((value, i) => `${chart.categories[i]} ${value}`).join(", "),
  );
  return [chart.title ?? `${chart.chartType} chart`, ...values].join(". ");
}

/** A native chart. Its numbers stay in an embedded worksheet that PowerPoint can edit. */
function addChart(page: Page, chart: SlideChart, rect: VisualRect, themeId: SlideThemeId) {
  const layout = chartLayout(chart, rect, slidePresentation.themes[themeId].body.label);
  if (!layout) throw new Error("The chart does not fit at 12 pt.");
  const { size, ticks, labelValues, fixedAxis } = layout;
  const text = { color: "tx1", fontFace: "+mn-lt" };
  const values = chart.series.flatMap((series) => series.values);
  const bars = chart.chartType === "bar";
  const step = Math.abs(ticks[1]!.value - ticks[0]!.value);
  page.addChart(
    bars ? "bar" : "line",
    chart.series.map((series) => ({
      name: chartSeriesLabel(series),
      labels: chart.categories,
      values: series.values,
    })),
    {
      ...position(rect),
      objectName: "Teaching chart",
      altText: chartAltText(chart),
      // PowerPoint places the plot area. A fixed one makes the axis titles cover the numbers.
      chartArea: { roundedCorners: false },
      chartColors: chart.series.map((_, i) => "accent" + (i + 2)),
      ...(bars
        ? { barDir: "col", barGapWidthPct: Math.min(500, layout.gapWidth), barOverlapPct: -6 }
        : {
            lineSmooth: chart.chartType === "curve",
            lineSize: 2,
            lineDataSymbol: "circle",
            lineDataSymbolSize: 8,
          }),
      showTitle: !!chart.title,
      title: chart.title,
      titleBold: true,
      titleFontSize: size,
      titleColor: text.color,
      titleFontFace: text.fontFace,
      showLegend: layout.legend.length > 0,
      legendPos: "t",
      legendFontSize: size,
      legendColor: text.color,
      legendFontFace: text.fontFace,
      showCatAxisTitle: !!chart.xLabel,
      catAxisTitle: chart.xLabel,
      catAxisTitleFontSize: size,
      catAxisTitleColor: text.color,
      catAxisTitleFontFace: text.fontFace,
      catAxisLabelFontSize: size,
      catAxisLabelColor: text.color,
      catAxisLabelFontFace: text.fontFace,
      catAxisMajorTickMark: "none",
      showValAxisTitle: !!chart.yLabel,
      valAxisTitle: chart.yLabel,
      valAxisTitleRotate: 270,
      valAxisTitleFontSize: size,
      valAxisTitleColor: text.color,
      valAxisTitleFontFace: text.fontFace,
      valAxisLabelFontSize: size,
      valAxisLabelColor: text.color,
      valAxisLabelFontFace: text.fontFace,
      valAxisMajorUnit: step,
      // A format without decimals would round the steps an edited chart may need.
      valAxisLabelFormatCode: step >= 1000 ? "#,##0" : "General",
      valAxisLineShow: false,
      valAxisMajorTickMark: "none",
      valGridLine: { color: "808080", size: 0.5 },
      // PowerPoint picks the far end itself, so a value edited later is never cut off.
      ...(fixedAxis
        ? { valAxisMinVal: ticks[0]!.value, valAxisMaxVal: ticks.at(-1)!.value }
        : bars && values.every((value) => value >= 0)
          ? { valAxisMinVal: 0 }
          : bars && values.every((value) => value <= 0)
            ? { valAxisMaxVal: 0 }
            : {}),
      showValue: labelValues,
      dataLabelFontSize: size,
      dataLabelColor: text.color,
      dataLabelFontFace: text.fontFace,
      dataLabelFormatCode: chart.series[0]!.approximate ? '"≈"General' : "General",
    } as Parameters<Page["addChart"]>[2],
  );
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
      for (const [i, group] of layout.groups.entries())
        page.addShape("rect", {
          ...position(group),
          objectName: "Side " + i,
          fill: { color: accent, transparency: 90 },
        });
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
      for (const [i, dot] of layout.dots.entries())
        page.addShape("ellipse", {
          ...position(dot),
          objectName: "Dot " + i,
          fill: { color: accent },
        });
      for (const [i, { label }] of layout.edges.entries())
        if (label)
          page.addText(visual.links[i]!.label!, {
            ...position(label),
            objectName: "Link label " + i,
            fontFace: theme.body.label,
            fontSize: label.size,
            margin: 0,
            align: "center",
            valign: "middle",
            wrap: label.lines.length > 1,
            color: fg,
            fill: { color: bg },
          });
      return (xml) => connect(xml, layout, visual.structure === "cycle", accent);
    }
    case "chart":
      addChart(page, visual, rect, themeId);
      return (xml) => xml;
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
