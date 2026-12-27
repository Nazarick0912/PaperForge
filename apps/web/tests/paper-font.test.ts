import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const style = (name: string) =>
  readFileSync(new URL("../src/styles/" + name, import.meta.url), "utf8");
const faces = style("paper-font.css");
const theme = style("theme.css");

it("leaves straight quotes to the next font in every face of the paper font", () => {
  const families = /--font-ed-paper:\s*([^;]+);/.exec(theme)?.[1]?.split(/\s*,\s*/);
  expect(families?.[0]).toBe('"PaperForge Paper"');
  expect(families?.slice(1).some(Boolean)).toBe(true);

  const paperFaces = Array.from(
    faces.matchAll(/@font-face\s*\{([^}]+)\}/g),
    ([, face]) => face!,
  ).filter((face) => /font-family:\s*"PaperForge Paper"\s*;/.test(face));
  expect(paperFaces.length).toBeGreaterThan(0);
  for (const face of paperFaces) {
    const rangeList = /unicode-range:\s*([^;]+);/.exec(face)?.[1];
    expect(rangeList).toBeDefined();
    const ranges = rangeList!.split(/\s*,\s*/).map((range) => {
      const [from, to = from] = range.slice(2).split("-");
      return [parseInt(from!, 16), parseInt(to!, 16)] as const;
    });
    const covers = (text: string) =>
      Array.from(text, (c) =>
        ranges.some(([a, b]) => c.charCodeAt(0) >= a && c.charCodeAt(0) <= b),
      );
    expect(covers(`"'`)).toEqual([false, false]);
    expect(covers("Az09 !#&(~é”")).not.toContain(false);
  }
});
