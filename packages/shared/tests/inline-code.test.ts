import { expect, it } from "vitest";
import { inlineSegments, type InlineNode } from "../src/index.js";

// Code reads as <code>, and the markers a reader never sees read as {…}.
function show(...runs: (string | InlineNode)[]) {
  return inlineSegments(runs, (run) =>
    typeof run === "string" ? run : run.type === "text" ? run.text : undefined,
  )
    .map(({ code, pieces }) => {
      const text = pieces
        .map(({ run, text, marker }) =>
          typeof run !== "string" && run.type === "inlineMath"
            ? "[" + run.latex + "]"
            : marker
              ? "{" + text + "}"
              : text,
        )
        .join("");
      return code ? "<" + text + ">" : text;
    })
    .join("");
}

it.each([
  ["a pair", "The `ab` prefix", "The <{`}ab{`}> prefix"],
  ["several pairs", "`id` or `class`", "<{`}id{`}> or <{`}class{`}>"],
  ["a single backtick", "Press the ` key", "Press the ` key"],
  ["a third backtick", "`a` and ` alone", "<{`}a{`}> and ` alone"],
  ["empty double backticks", "An empty `` pair", "An empty `` pair"],
  ["double backticks", "``git log``", "<{``}git log{``}>"],
  ["nested backticks", "Run ``echo `date` ``", "Run <{``}echo `date` {``}>"],
  ["a quoted backtick", "`` `a` `` is code", "<{`` }`a`{ ``}> is code"],
  ["runs of different lengths", "``a` b", "``a` b"],
  ["code that is only a space", "` `", "<{`} {`}>"],
  ["a pair split by a line break", "`a\nb`", "`a\nb`"],
  ["pairs on separate lines", "`a`\r\n`b`", "<{`}a{`}>\r\n<{`}b{`}>"],
  ["markup and maths signs", '`<a href="x">$1</a>`', '<{`}<a href="x">$1</a>{`}>'],
])("reads %s", (_, text, expected) => {
  expect(show(text)).toBe(expected);
  const segments = inlineSegments([text], (run) => run);
  expect(segments.flatMap(({ pieces }) => pieces.map((piece) => piece.text)).join("")).toBe(text);
});

it("carries code across formatting and never across an equation", () => {
  const bold: InlineNode = { type: "text", text: "ref", marks: ["bold"] };
  expect(show("`h", bold, "=` ok")).toBe("<{`}href={`}> ok");
  const math: InlineNode = { type: "inlineMath", latex: "`x`" };
  expect(show("`a", math, "b` `c`")).toBe("`a[`x`]b<{`} {`}>c`");
  expect(show(math)).toBe("[`x`]");
});

it("reads long unmatched text quickly", () => {
  const text = Array.from({ length: 600 }, (_, i) => "`".repeat(i + 1)).join(" ");
  expect(show(text)).toBe(text);
});
