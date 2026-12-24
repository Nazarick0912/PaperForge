import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const style = (name: string) =>
  readFileSync(new URL("../src/styles/" + name, import.meta.url), "utf8");
const faces = style("paper-font.css");
const theme = style("theme.css");

it("leaves straight quotes to the next font in every face of the paper font", () => {
  expect(theme).toContain('--font-ed-paper: "PaperForge Paper", ');
  const ranges = Array.from(faces.matchAll(/unicode-range: ([^;]+);/g), ([, list]) =>
    list!.split(", ").map((range) => {
      const [from, to = from] = range.slice(2).split("-");
      return [parseInt(from!, 16), parseInt(to!, 16)] as const;
    }),
  );
  expect(ranges).toHaveLength(4);
  expect(faces.match(/font-family: "PaperForge Paper"/g)).toHaveLength(4);
  for (const range of ranges) {
    const covers = (text: string) =>
      Array.from(text, (c) => range.some(([a, b]) => c.charCodeAt(0) >= a && c.charCodeAt(0) <= b));
    expect(covers(`"'`)).toEqual([false, false]);
    expect(covers("Az09 !#&(~é”")).not.toContain(false);
  }
});
