import JSZip from "jszip";

export type PlaceholderStyle = {
  x: number;
  y: number;
  width: number;
  height: number;
  anchor: "t" | "ctr" | "b";
  pointSize: number;
  color: string;
  heading?: boolean;
  bullet?: boolean;
};
export type PackageStyle = {
  anchors: Map<number, Record<string, string>>;
  visuals?: Map<number, (xml: string) => string>;
  /** Theme colour slots, such as `dk1` or `accent1`, to six-digit RGB. */
  colors: Record<string, string>;
  /** Placeholder styles by layout name, then by shape name. */
  layouts: Record<string, Record<string, PlaceholderStyle>>;
};

const emu = (points: number) => Math.round(points * 12700);
const shapes = /<p:sp>.*?<\/p:sp>/gs;

/** Gives a layout placeholder its position and defaults, so slides added in PowerPoint match. */
function stylePlaceholder(shape: string, style: PlaceholderStyle) {
  const { x, y, width, height, anchor, pointSize, color, heading, bullet } = style;
  const indent = bullet ? emu(pointSize * 1.25) : 0;
  const marker = bullet ? '<a:buFont typeface="Arial"/><a:buChar char="&#x2022;"/>' : "<a:buNone/>";
  const gap = Math.round(pointSize * 30);
  return shape
    .replace(
      /<a:xfrm>.*?<\/a:xfrm>/s,
      `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm>`,
    )
    .replace(
      /<a:bodyPr.*?<\/a:bodyPr>/s,
      `<a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr>`,
    )
    .replace(
      /<a:lstStyle>.*?<\/a:lstStyle>/s,
      `<a:lstStyle><a:lvl1pPr marL="${indent}" indent="${-indent}" algn="l">` +
        '<a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef>' +
        `<a:spcAft><a:spcPts val="${gap}"/></a:spcAft>${marker}` +
        `<a:defRPr sz="${pointSize * 100}" b="${heading ? 1 : 0}">` +
        `<a:solidFill><a:schemeClr val="${color}"/></a:solidFill>` +
        `<a:latin typeface="${heading ? "+mj-lt" : "+mn-lt"}"/></a:defRPr></a:lvl1pPr></a:lstStyle>`,
    );
}

/** PptxGenJS has no footer placeholder and leaves slide numbers unlinked from their layout. */
function linkFooters(xml: string) {
  return xml
    .replace('type="sldNum" sz="quarter" idx="4294967295"', 'type="sldNum" sz="quarter" idx="12"')
    .replace(shapes, (shape) =>
      shape.includes('name="Footer"')
        ? shape.replace(/<p:ph\b.*?\/>/s, '<p:ph type="ftr" sz="quarter" idx="11"/>')
        : shape,
    );
}

function finishParagraph(paragraph: string) {
  // PptxGenJS repeats the paragraph properties for every run. DrawingML allows only the first set,
  // which holds the list marker and spacing.
  let seen = false;
  const size = /<a:rPr[^>]* sz="(\d+)"/.exec(paragraph)?.[1];
  return paragraph
    .replace(/<a:pPr\b.*?<\/a:pPr>/gs, (properties) => {
      if (seen) return "";
      seen = true;
      return properties;
    })
    .replaceAll("<a:br/>", `<a:br><a:rPr lang="en-US"${size ? ` sz="${size}"` : ""}/></a:br>`);
}

function finishSlide(xml: string, anchors?: Record<string, string>) {
  return linkFooters(xml)
    .replace(shapes, (shape) => {
      // PptxGenJS adds every unused layout placeholder to the slide as an empty prompt.
      if (shape.includes("<p:ph") && !shape.includes("<a:t>")) return "";
      const anchor = anchors?.[/<p:cNvPr [^>]*name="([^"]*)"/.exec(shape)?.[1] ?? ""];
      return anchor ? shape.replace(/(<a:bodyPr[^>]* anchor=")[^"]+"/, `$1${anchor}"`) : shape;
    })
    .replace(/<a:p>.*?<\/a:p>/gs, finishParagraph);
}

function finishLayout(xml: string, layouts: PackageStyle["layouts"]) {
  const name = /<p:cSld name="([^"]*)">/.exec(xml)?.[1] ?? "";
  return linkFooters(xml).replace(shapes, (shape) => {
    const style = layouts[name]?.[/<p:cNvPr [^>]*name="([^"]*)"/.exec(shape)?.[1] ?? ""];
    return style ? stylePlaceholder(shape, style) : shape;
  });
}

function finishTheme(xml: string, colors: PackageStyle["colors"]) {
  return Object.entries(colors).reduce(
    (theme, [slot, rgb]) =>
      theme.replace(
        new RegExp(`<a:${slot}>.*?</a:${slot}>`, "s"),
        `<a:${slot}><a:srgbClr val="${rgb}"/></a:${slot}>`,
      ),
    xml,
  );
}

/** Notes pages share the slide theme. Fixed colours keep them printable for dark decks. */
function finishNotesMaster(xml: string) {
  return xml
    .replaceAll('<a:schemeClr val="bg1"/>', '<a:srgbClr val="FFFFFF"/>')
    .replaceAll('<a:schemeClr val="tx1"/>', '<a:srgbClr val="000000"/>');
}

/**
 * PptxGenJS declares one slide master per slide but writes only the first (gitbrent/PptxGenJS#1444).
 * Drops the overrides that name a missing part. Part names ignore case.
 */
function finishContentTypes(xml: string, parts: ReadonlySet<string>) {
  return xml.replace(
    /<Override\b(?:[^<>"']|"[^"]*"|'[^']*')*(?:\/>|>\s*<\/Override\s*>)/g,
    (override) => {
      const name = /\sPartName\s*=\s*(["'])(.*?)\1/s.exec(override)?.[2];
      if (name === undefined) return override;
      return parts.has(name.trim().replace(/^\//, "").toLowerCase()) ? override : "";
    },
  );
}

/** Completes the parts of a PptxGenJS 4.0.1 file that its options cannot express. */
export async function finishPackage(
  file: ArrayBuffer,
  { colors, layouts, visuals, anchors }: PackageStyle,
): Promise<ArrayBuffer> {
  const archive = await JSZip.loadAsync(file);
  const edit = async (path: RegExp, finish: (xml: string, path: string) => string) => {
    for (const entry of archive.file(path)) {
      archive.file(entry.name, finish(await entry.async("string"), entry.name));
    }
  };
  await edit(/^ppt\/slides\/slide\d+\.xml$/, (xml, path) =>
    finishSlide(xml, anchors.get(Number(/slide(\d+)\.xml$/.exec(path)![1]))),
  );
  for (const [number, finish] of visuals ?? []) {
    const path = `ppt/slides/slide${number}.xml`;
    archive.file(path, finish(await archive.file(path)!.async("string")));
  }
  await edit(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/, (xml) => finishLayout(xml, layouts));
  await edit(/^ppt\/slideMasters\/slideMaster\d+\.xml$/, linkFooters);
  await edit(/^ppt\/theme\/theme\d+\.xml$/, (xml) => finishTheme(xml, colors));
  await edit(/^ppt\/notesMasters\/notesMaster\d+\.xml$/, finishNotesMaster);
  // A pattern lookup returns files only, so a folder entry never counts as a part.
  const parts = new Set(archive.file(/./).map(({ name }) => name.toLowerCase()));
  await edit(/^\[Content_Types\]\.xml$/, (xml) => finishContentTypes(xml, parts));
  return archive.generateAsync({ type: "arraybuffer" });
}
