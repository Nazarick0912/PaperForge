import { expect, it } from "vitest";
import { SlideSchema, slidePresentation, type SlideBoxRole } from "@paperforge/shared";
import { adjustBox, withBox, type Handle } from "./boxes";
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
