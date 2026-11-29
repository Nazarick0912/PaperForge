import type { ParagraphBlock, PortableContent } from "../../../src/index.js";

/**
 * Fixture A — Plain question text.
 */
export const plainTextContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        {
          type: "text",
          text: "Explain the difference between breadth-first search and depth-first search on a finite directed graph.",
        },
      ],
    },
  ],
};

/**
 * Fixture B — Multiple paragraphs.
 */
export const multiParagraphContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        {
          type: "text",
          text: "Consider a relational database schema R(A, B, C, D) with functional dependencies A -> B and B -> C.",
        },
      ],
    },
    {
      type: "paragraph",
      inlines: [
        {
          type: "text",
          text: "Determine all candidate keys of R and justify whether R satisfies Third Normal Form (3NF).",
        },
      ],
    },
  ],
};

/**
 * Fixture C — Bold, italic, and combined formatting (including both valid mark array orderings).
 */
export const formattedTextContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        { type: "text", text: "State " },
        { type: "text", text: "all necessary assumptions", marks: ["bold"] },
        { type: "text", text: ", provide an " },
        { type: "text", text: "explicit counterexample", marks: ["italic"] },
        { type: "text", text: ", and highlight the " },
        { type: "text", text: "critical invariant", marks: ["bold", "italic"] },
        { type: "text", text: " (" },
        { type: "text", text: "exact form required", marks: ["italic", "bold"] },
        { type: "text", text: ")." },
      ],
    },
  ],
};

/**
 * Section 7 required preservation example — single-space text run separating formatted spans.
 */
export const whitespaceSeparatedParagraphFixture: ParagraphBlock = {
  type: "paragraph",
  inlines: [
    {
      type: "text",
      text: "Show all steps",
      marks: ["bold"],
    },
    {
      type: "text",
      text: " ",
    },
    {
      type: "text",
      text: "clearly.",
      marks: ["italic"],
    },
  ],
};

/**
 * Fixture D — PortableContent wrapping single-space separators between differently formatted text nodes.
 */
export const whitespaceSeparatedContentFixture: PortableContent = {
  blocks: [whitespaceSeparatedParagraphFixture],
};

/**
 * Fixture E — Ordered list (exact Section 7 normalized preservation example with bold prompt, blockMath, and orderedList).
 */
export const orderedListContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        {
          type: "text",
          text: "Given the following function:",
          marks: ["bold"],
        },
      ],
    },
    {
      type: "blockMath",
      latex: "f(x)=2x^2+3x-5",
    },
    {
      type: "orderedList",
      items: [
        {
          inlines: [
            {
              type: "text",
              text: "Determine the first derivative.",
            },
          ],
        },
        {
          inlines: [
            {
              type: "text",
              text: "Explain the stationary point.",
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Fixture F — Unordered list.
 */
export const unorderedListContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [{ type: "text", text: "Include the following properties in your comparison:" }],
    },
    {
      type: "unorderedList",
      items: [
        { inlines: [{ type: "text", text: "Worst-case time complexity." }] },
        { inlines: [{ type: "text", text: "Auxiliary space complexity.", marks: ["italic"] }] },
        { inlines: [{ type: "text", text: "Stability on equal keys.", marks: ["bold"] }] },
      ],
    },
  ],
};

/**
 * Fixture G — Inline mathematics.
 */
export const inlineMathContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        { type: "text", text: "Using the quadratic formula " },
        { type: "inlineMath", latex: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" },
        { type: "text", text: ", solve the equation when " },
        { type: "inlineMath", latex: "\\Delta = b^2 - 4ac > 0" },
        { type: "text", text: "." },
      ],
    },
  ],
};

/**
 * Fixture H — Block mathematics.
 */
export const blockMathContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [{ type: "text", text: "Evaluate the following definite integral:" }],
    },
    {
      type: "blockMath",
      latex: "\\int_0^1 x^2 e^{-x}\\,dx",
    },
  ],
};

/**
 * Fixture I — Math-only meaningful content (no surrounding prose).
 */
export const mathOnlyContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        {
          type: "inlineMath",
          latex: "\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e",
        },
      ],
    },
    {
      type: "blockMath",
      latex: "\\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}",
    },
  ],
};

/**
 * Fixture J — Mixed educational content with paragraphs, lists, Unicode, literal HTML-like plain text, and LaTeX.
 */
export const mixedEducationalContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        {
          type: "text",
          text: "  Theorem 2.1 (Continuity — 中文 / café):\n\tVerify ∀ε > 0, ∃δ > 0 such that |x − a| < δ ⇒ |f(x) − f(a)| < ε when generic type Array<T> satisfies a < b && c > 0.  ",
        },
      ],
    },
    {
      type: "blockMath",
      latex: "T(n) = 2T(n/2) + \\Theta(n)",
    },
    {
      type: "orderedList",
      items: [
        {
          inlines: [
            { type: "text", text: "Prove ", marks: ["bold"] },
            { type: "inlineMath", latex: "T(n) \\in \\Theta(n \\log n)" },
            { type: "text", text: " by induction." },
          ],
        },
        {
          inlines: [
            { type: "text", text: "Note literal tag text " },
            { type: "text", text: "<script>notExecutable()</script>", marks: ["italic"] },
            { type: "text", text: " remains plain text." },
          ],
        },
      ],
    },
    {
      type: "unorderedList",
      items: [
        {
          inlines: [
            { type: "text", text: "Base case: " },
            { type: "inlineMath", latex: "T(1) = c_0" },
          ],
        },
      ],
    },
  ],
};

/**
 * Fixture K — Nonblank malformed LaTeX preserved structurally as educator-correctable content.
 */
export const malformedLatexContentFixture: PortableContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        { type: "text", text: "Draft equation awaiting educator correction: " },
        { type: "inlineMath", latex: "\\frac{1}{2 + \\unclosedBrace" },
      ],
    },
    {
      type: "blockMath",
      latex: "\\begin{pmatrix} a & b \\\\ c & d",
    },
  ],
};

export const validPortableContentFixtures: ReadonlyArray<readonly [string, PortableContent]> = [
  ["A-plain-text", plainTextContentFixture],
  ["B-multi-paragraph", multiParagraphContentFixture],
  ["C-formatted-text", formattedTextContentFixture],
  ["D-whitespace-separated-spans", whitespaceSeparatedContentFixture],
  ["E-ordered-list", orderedListContentFixture],
  ["F-unordered-list", unorderedListContentFixture],
  ["G-inline-math", inlineMathContentFixture],
  ["H-block-math", blockMathContentFixture],
  ["I-math-only", mathOnlyContentFixture],
  ["J-mixed-educational", mixedEducationalContentFixture],
  ["K-malformed-nonblank-latex", malformedLatexContentFixture],
];
