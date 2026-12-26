import { createHash } from "node:crypto";
import type { SlideDeck, SlideThemeId } from "@paperforge/shared";
import JSZip from "jszip";
import { exportSlideDeck } from "../../src/modules/slides/pptx-export.js";

const points = (...lines: string[]) => ({
  blocks: [
    { type: "unorderedList", items: lines.map((text) => ({ inlines: [{ type: "text", text }] })) },
  ],
});
const diagram = (structure: string, labels: string[], links: [number, number][]) => ({
  kind: "diagram",
  structure,
  labels,
  links: links.map(([from, to]) => ({ from, to })),
});

/** A deck as saved before ADR-0017, with every layout and drawn visual that existed then. */
export function savedDeck(theme: SlideThemeId): SlideDeck {
  let next = 1;
  const id = () => "00000000-0000-4000-8000-" + String(next++).padStart(12, "0");
  const slide = (title: string, rest: object) => ({
    id: id(),
    title,
    sourceReferences: [],
    speakerNotes: "Note",
    ...rest,
  });
  const content = (title: string, visual?: object, extra?: object) =>
    slide(title, {
      layout: "titleAndContent",
      body: points("First point", "Second point"),
      ...(visual && { visual }),
      ...extra,
    });
  const long = Array.from(
    { length: 24 },
    (_, i) =>
      `Teaching point ${i} that wraps over more than one line of the slide body in any theme`,
  );
  const slides = [
    slide("Title", { layout: "title", subtitle: "Subtitle" }),
    slide("Part", { layout: "sectionDivider", subtitle: "Subtitle" }),
    content("Text"),
    content("Long text", undefined, { body: points(...long) }),
    slide("Two columns", {
      layout: "twoColumn",
      leftColumn: { heading: "Left", content: points("One", "Two") },
      rightColumn: { heading: "Right", content: points("Three") },
    }),
    content("Table", { kind: "table", header: ["Name", "Value"], rows: [["A", "1"]] }),
    content(
      "Process",
      diagram(
        "process",
        ["A", "B", "C", "D"],
        [
          [0, 1],
          [1, 2],
          [2, 3],
        ],
      ),
    ),
    content(
      "Cycle",
      diagram(
        "cycle",
        ["A", "B", "C"],
        [
          [0, 1],
          [1, 2],
          [2, 0],
        ],
      ),
    ),
    content(
      "Hierarchy",
      diagram(
        "hierarchy",
        ["A", "B", "C", "D"],
        [
          [0, 1],
          [0, 2],
          [2, 3],
        ],
      ),
    ),
    content("Moved", diagram("process", ["A", "B"], [[0, 1]]), {
      boxes: { visual: { x: 135, y: 220, width: 640, height: 200 } },
    }),
    content("Formula", { kind: "maths", block: { type: "blockMath", latex: "x+y" } }),
    content("Code", { kind: "code", block: { type: "codeBlock", text: "loop {\n  a()\n}" } }),
  ];
  return {
    id: id(),
    title: "Saved deck",
    theme,
    aspectRatio: "16:9",
    sourceReferences: [],
    sections: [{ id: id(), title: "All", sourceReferences: [], slides }],
  } as unknown as SlideDeck;
}

/** One hash over every part of the exported file, without its timestamps and generated ids. */
export async function exportDigest(deck: SlideDeck) {
  const zip = await JSZip.loadAsync(await exportSlideDeck(deck));
  const hash = createHash("sha256");
  for (const name of Object.keys(zip.files).sort()) {
    if (zip.files[name]!.dir) continue;
    const text = await zip.file(name)!.async("string");
    hash
      .update(name)
      .update(
        text
          .replace(/<dcterms:\w+[^>]*>[^<]*<\/dcterms:\w+>/gu, "")
          .replace(/\{[0-9A-F-]{36}\}/giu, "{}"),
      );
  }
  return hash.digest("hex");
}
