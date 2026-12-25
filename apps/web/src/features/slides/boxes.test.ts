import { expect, it } from "vitest";
import { SlideSchema, slidePresentation, type SlideBoxRole } from "@paperforge/shared";
import { adjustBox, withBox, type Handle } from "./boxes";
import { fitVisualBox } from "./visualBoxes";
import { previewSlide } from "./deck";
import type { SlideDoc } from "../../lib/workspace";

const rect = { x: 100, y: 100, width: 240, height: 100 };
const boxes = { body: rect, title: { x: 80, y: 20, width: 530, height: 65 } };

it("snaps edges and centres to margins, the page and neighbours unless disabled", () => {
  expect(adjustBox(boxes, "body", "move", -39, -62, 4)).toMatchObject({
    vertical: 60,
    horizontal: 37,
    box: { x: 60, y: 37 },
  });
  expect(adjustBox(boxes, "body", "move", 257, 121, 4)).toMatchObject({
    vertical: 480,
    horizontal: 270,
    box: { x: 360, y: 220 },
  });
  expect(adjustBox(boxes, "body", "ne", 268, -13, 4)).toMatchObject({
    vertical: 610,
    horizontal: 85,
    box: { x: 100, y: 85, width: 510, height: 115 },
  });
  expect(adjustBox(boxes, "body", "move", 257, 121).box).toEqual({ ...rect, x: 357, y: 221 });
});

it("keeps every handle on the page, including the column rule", () => {
  const roles = Object.keys(slidePresentation.boxLimits) as SlideBoxRole[];
  const handles: Handle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw", "move"];
  for (const role of roles)
    for (const handle of handles)
      for (const d of [-2000, 2000]) {
        const { box } = adjustBox({ [role]: rect }, role, handle, d, d);
        const min = slidePresentation.boxLimits[role];
        const column = role.endsWith("Column");
        expect(box.x).toBeGreaterThanOrEqual(column ? 10 : 0);
        expect(box.y).toBeGreaterThanOrEqual(column ? 12 : 0);
        expect(box.x + box.width).toBeLessThanOrEqual(column ? 950 : 960);
        expect(box.y + box.height).toBeLessThanOrEqual(494);
        expect(box.width).toBeGreaterThanOrEqual(min.width);
        expect(box.height).toBeGreaterThanOrEqual(min.height);
      }
});

it("drops the map when its last role goes away and keeps unrelated draft edits", () => {
  const slide: SlideDoc = {
    layout: "titleAndContent",
    id: crypto.randomUUID(),
    title: "Trial",
    body: "Fresh text",
    sourceReferences: [],
  };
  const moved = withBox(slide, "body", rect);
  expect(SlideSchema.parse(previewSlide(moved)).boxes).toEqual({ body: rect });
  expect(withBox(moved, "body")).toStrictEqual(slide);
});

it("never leaves a fractional edge outside the schema after moving, resizing or snapping", () => {
  const base = {
    id: crypto.randomUUID(),
    title: "Trial",
    subtitle: "Day one",
    sourceReferences: [],
  };
  const body = { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Day one" }] }] };
  const handles: Handle[] = ["move", "n", "s", "e", "w", "ne", "se", "sw", "nw"];
  const roles = Object.keys(slidePresentation.boxLimits) as SlideBoxRole[];
  for (const role of roles) {
    const slide = role.endsWith("Column")
      ? {
          ...base,
          layout: "twoColumn",
          leftColumn: { content: body },
          rightColumn: { content: body },
        }
      : {
          ...base,
          ...(["statement", "explanation"].includes(role)
            ? { layout: "callout", statement: "Day one", explanation: body }
            : { layout: "titleAndContent", body }),
          visual: { kind: "table", header: ["A", "B"], rows: [["C", "D"]] },
        };
    for (const handle of handles)
      for (const dx of [-1000, 3.2, 1000])
        for (const dy of [1000, -3.1, -1000])
          for (const snap of [-1, 6]) {
            const initial = {
              x: 71.66666666666667,
              y: 115.2594,
              width: 234.86666666666667,
              height: role === "visual" ? 113.893 : 56.4014,
            };
            const { box } = adjustBox({ title: rect, [role]: initial }, role, handle, dx, dy, snap);
            expect(
              SlideSchema.safeParse({ ...slide, boxes: { [role]: box } }).success,
              JSON.stringify({ role, handle, box }),
            ).toBe(true);
          }
  }
});

it("widens a cited visual just enough to fit the new source line", () => {
  const slide: SlideDoc = {
    id: crypto.randomUUID(),
    title: "Growth",
    layout: "titleAndContent",
    body: "Compare days",
    sourceReferences: [{ documentId: crypto.randomUUID() }],
    visual: { kind: "table", header: ["A", "B"], rows: [["C", "D"]] },
    boxes: { visual: { x: 100, y: 120, width: 144, height: 112 } },
  };
  const line = "Source: Seed germination in acidic soil and neutral soil.pdf, p. 42";
  const fitted = fitVisualBox(slide, "academic-clean", line);
  const rect = fitted.boxes!.visual!;
  expect(rect).toMatchObject({ x: 100, y: 120, height: 112 });
  expect(rect.width).toBeGreaterThan(144);
  expect(slidePresentation.wrapCitation(line, rect.width, "Arial")).toHaveLength(2);
  expect(slidePresentation.wrapCitation(line, rect.width - 1, "Arial").length).toBeGreaterThan(2);
  expect(fitVisualBox(fitted, "academic-clean", line)).toBe(fitted);
});

it.each([false, true])("keeps a process that fits before a row change (cited %s)", (cited) => {
  const credit = cited ? 40 : 0;
  const slide: SlideDoc = {
    id: crypto.randomUUID(),
    layout: "titleAndContent",
    title: "Stages",
    body: "Read across",
    sourceReferences: cited ? [{ documentId: crypto.randomUUID() }] : [],
    visual: {
      kind: "diagram",
      structure: "process",
      labels: Array(3).fill("W".repeat(25)),
      links: [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    },
    boxes: { visual: { x: 700, y: 324 - credit, width: 255, height: 60 + credit } },
  };
  const fitted = fitVisualBox(slide, "academic-clean");
  expect(fitted.boxes?.visual).toEqual({
    x: 700,
    y: 324 - credit,
    width: 260,
    height: 147 + credit,
  });
});
