import { describe, expect, it } from "vitest";
import {
  BlockMathSchema,
  CodeBlockSchema,
  SlideContentSchema,
  ContentBlockSchema,
  InlineMathNodeSchema,
  InlineNodeSchema,
  ListItemSchema,
  OrderedListBlockSchema,
  ParagraphBlockSchema,
  PortableContentSchema,
  TextInlineNodeSchema,
  TextMarkSchema,
  UnorderedListBlockSchema,
  type TextMark,
} from "../src/index.js";
import {
  orderedListContentFixture,
  plainTextContentFixture,
  validPortableContentFixtures,
  whitespaceSeparatedParagraphFixture,
} from "./fixtures/assessments/index.js";

const WHITESPACE_ONLY_SAMPLES: ReadonlyArray<readonly [string, string]> = [
  ["single space", " "],
  ["multiple spaces", "    "],
  ["tabs and newlines", " \t\r\n "],
  ["unicode non-breaking and em spaces", "\u00A0\u2003\uFEFF"],
];

it("keeps literal code only in assessment blocks, normalizing line endings before the limit", () => {
  const block = { type: "codeBlock", text: '\r\n\t<div title="&">]]>\r\n\r\n</div>  \r' };
  const content = { blocks: [block] };
  expect(PortableContentSchema.parse(content)).toEqual({
    blocks: [{ ...block, text: '\n\t<div title="&">]]>\n\n</div>  \n' }],
  });
  expect(SlideContentSchema.safeParse(content).success).toBe(false);
  expect(InlineNodeSchema.safeParse(block).success).toBe(false);
  expect(CodeBlockSchema.safeParse({ ...block, language: "html" }).success).toBe(false);
  for (const text of ["", "  \t\n", "x".repeat(8193)])
    expect(CodeBlockSchema.safeParse({ ...block, text }).success).toBe(false);
  expect(CodeBlockSchema.parse({ ...block, text: "x".repeat(8191) + "\r\n" }).text).toHaveLength(
    8192,
  );
});

describe("TextMarkSchema", () => {
  it.each<TextMark>(["bold", "italic"])("accepts approved text mark %s", (mark) => {
    const result = TextMarkSchema.safeParse(mark);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(mark);
    }
  });

  it.each([
    "underline",
    "strike",
    "code",
    "link",
    "subscript",
    "superscript",
    "BOLD",
    "ITALIC",
    "",
    null,
    undefined,
    1,
  ])("rejects unauthorized text mark (%j)", (invalidMark) => {
    expect(TextMarkSchema.safeParse(invalidMark).success).toBe(false);
  });
});

describe("TextInlineNodeSchema", () => {
  it("accepts plain text and preserves exact whitespace, line breaks, Unicode, math symbols, and HTML-like text", () => {
    const rawText =
      '  Lemma 1.1 (中文 / café):\n\t∀x ∈ ℝ, ∑ᵢ₌₁ⁿ xᵢ ≤ ∫₀¹ f(t) dt && <script>alert("literal")</script>  ';

    const result = TextInlineNodeSchema.safeParse({
      type: "text",
      text: rawText,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        type: "text",
        text: rawText,
      });
    }
  });

  it.each(WHITESPACE_ONLY_SAMPLES)(
    "accepts non-empty whitespace-only text run (%s) at inline-node level",
    (_label, text) => {
      const result = TextInlineNodeSchema.safeParse({
        type: "text",
        text,
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.text).toBe(text);
      }
    },
  );

  it.each<readonly [string, TextMark[]]>([
    ["bold only", ["bold"]],
    ["italic only", ["italic"]],
    ["bold then italic", ["bold", "italic"]],
    ["italic then bold", ["italic", "bold"]],
  ])("accepts valid marks (%s) and preserves exact mark array order", (_label, marks) => {
    const result = TextInlineNodeSchema.safeParse({
      type: "text",
      text: "Formatted span",
      marks,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.marks).toEqual(marks);
    }
  });

  it("rejects duplicate formatting marks with exact issue path", () => {
    const duplicateBold = TextInlineNodeSchema.safeParse({
      type: "text",
      text: "Duplicate",
      marks: ["bold", "bold"],
    });
    expect(duplicateBold.success).toBe(false);
    if (!duplicateBold.success) {
      expect(duplicateBold.error.issues.some((issue) => issue.path.join(".") === "marks.1")).toBe(
        true,
      );
    }

    const duplicateAfterOther = TextInlineNodeSchema.safeParse({
      type: "text",
      text: "Duplicate",
      marks: ["bold", "italic", "bold"],
    });
    expect(duplicateAfterOther.success).toBe(false);
    if (!duplicateAfterOther.success) {
      expect(
        duplicateAfterOther.error.issues.some((issue) => issue.path.join(".") === "marks.2"),
      ).toBe(true);
    }
  });

  it.each<[string, unknown]>([
    ["empty text string", { type: "text", text: "" }],
    ["empty marks array", { type: "text", text: "Hello", marks: [] }],
    ["unsupported mark in array", { type: "text", text: "Hello", marks: ["underline"] }],
    ["non-array marks", { type: "text", text: "Hello", marks: "bold" }],
    ["null marks", { type: "text", text: "Hello", marks: null }],
    ["missing text", { type: "text" }],
    ["wrong type discriminator", { type: "span", text: "Hello" }],
    ["unknown style field", { type: "text", text: "Hello", style: "color: red" }],
    ["unknown href field", { type: "text", text: "Hello", href: "https://example.com" }],
    ["null payload", null],
  ])("rejects invalid TextInlineNode (%s)", (_label, payload) => {
    expect(TextInlineNodeSchema.safeParse(payload).success).toBe(false);
  });
});

describe("InlineMathNodeSchema and InlineNodeSchema", () => {
  it("preserves exact LaTeX strings including surrounding spaces and nonblank malformed syntax", () => {
    const spacedLatex = "  x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}  ";
    const validMath = InlineMathNodeSchema.safeParse({
      type: "inlineMath",
      latex: spacedLatex,
    });
    expect(validMath.success).toBe(true);
    if (validMath.success) {
      expect(validMath.data.latex).toBe(spacedLatex);
    }

    const malformedLatex = "\\frac{1}{2 + \\unclosedMacro";
    const malformedResult = InlineNodeSchema.safeParse({
      type: "inlineMath",
      latex: malformedLatex,
    });
    expect(malformedResult.success).toBe(true);
    if (malformedResult.success && malformedResult.data.type === "inlineMath") {
      expect(malformedResult.data.latex).toBe(malformedLatex);
    }
  });

  it.each<readonly [string, string]>([["empty string", ""], ...WHITESPACE_ONLY_SAMPLES])(
    "rejects blank inlineMath LaTeX (%s)",
    (_label, latex) => {
      expect(InlineMathNodeSchema.safeParse({ type: "inlineMath", latex }).success).toBe(false);
    },
  );

  it.each<[string, unknown]>([
    ["image inline node", { type: "image", src: "diagram.png" }],
    ["hardBreak inline node", { type: "hardBreak" }],
    ["link inline node", { type: "link", href: "https://example.com", text: "Link" }],
    ["raw html inline node", { type: "html", html: "<b>bold</b>" }],
    ["embedded video inline node", { type: "video", url: "clip.mp4" }],
    [
      "recursive inline children",
      { type: "text", text: "parent", children: [{ type: "text", text: "child" }] },
    ],
    [
      "unknown renderedHtml field on inlineMath",
      { type: "inlineMath", latex: "x^2", renderedHtml: "<span/>" },
    ],
  ])("rejects unsupported InlineNode variant or unknown field (%s)", (_label, payload) => {
    expect(InlineNodeSchema.safeParse(payload).success).toBe(false);
  });
});

describe("ParagraphBlockSchema, BlockMathSchema, ListItemSchema, and list blocks", () => {
  it("accepts the Section 7 whitespace-separated paragraph example and preserves the space run", () => {
    const result = ParagraphBlockSchema.safeParse(whitespaceSeparatedParagraphFixture);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(whitespaceSeparatedParagraphFixture);
      expect(result.data.inlines[1]).toEqual({ type: "text", text: " " });
    }
  });

  it("accepts a paragraph containing only inlineMath (with or without surrounding space runs)", () => {
    const mathOnly = ParagraphBlockSchema.safeParse({
      type: "paragraph",
      inlines: [{ type: "inlineMath", latex: "a^2 + b^2 = c^2" }],
    });
    expect(mathOnly.success).toBe(true);

    const paddedMath = ParagraphBlockSchema.safeParse({
      type: "paragraph",
      inlines: [
        { type: "text", text: " " },
        { type: "inlineMath", latex: "a^2 + b^2 = c^2" },
        { type: "text", text: " " },
      ],
    });
    expect(paddedMath.success).toBe(true);
  });

  it("rejects empty and whitespace-only paragraphs at path inlines", () => {
    const emptyInlines = ParagraphBlockSchema.safeParse({
      type: "paragraph",
      inlines: [],
    });
    expect(emptyInlines.success).toBe(false);

    for (const [, ws] of WHITESPACE_ONLY_SAMPLES) {
      const wsOnly = ParagraphBlockSchema.safeParse({
        type: "paragraph",
        inlines: [{ type: "text", text: ws }],
      });
      expect(wsOnly.success).toBe(false);
      if (!wsOnly.success) {
        expect(wsOnly.error.issues.some((issue) => issue.path.join(".") === "inlines")).toBe(true);
      }
    }

    const multipleWsRuns = ParagraphBlockSchema.safeParse({
      type: "paragraph",
      inlines: [
        { type: "text", text: "  ", marks: ["bold"] },
        { type: "text", text: "\t\n", marks: ["italic"] },
      ],
    });
    expect(multipleWsRuns.success).toBe(false);
  });

  it("validates BlockMathSchema and rejects blank LaTeX or unknown fields", () => {
    const valid = BlockMathSchema.safeParse({
      type: "blockMath",
      latex: "  \\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}  ",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.latex).toBe("  \\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}  ");
    }

    expect(BlockMathSchema.safeParse({ type: "blockMath", latex: "" }).success).toBe(false);
    expect(BlockMathSchema.safeParse({ type: "blockMath", latex: "   \n " }).success).toBe(false);
    expect(
      BlockMathSchema.safeParse({ type: "blockMath", latex: "x=1", displayMode: true }).success,
    ).toBe(false);
  });

  it("validates flat ListItemSchema, OrderedListBlockSchema, and UnorderedListBlockSchema while rejecting nested/custom structures", () => {
    expect(
      ListItemSchema.safeParse({
        inlines: [{ type: "inlineMath", latex: "x_1 > 0" }],
      }).success,
    ).toBe(true);

    expect(ListItemSchema.safeParse({ inlines: [] }).success).toBe(false);

    const wsListItem = OrderedListBlockSchema.safeParse({
      type: "orderedList",
      items: [{ inlines: [{ type: "text", text: "   " }] }],
    });
    expect(wsListItem.success).toBe(false);
    if (!wsListItem.success) {
      expect(
        wsListItem.error.issues.some((issue) => issue.path.join(".") === "items.0.inlines"),
      ).toBe(true);
    }

    expect(OrderedListBlockSchema.safeParse({ type: "orderedList", items: [] }).success).toBe(
      false,
    );
    expect(UnorderedListBlockSchema.safeParse({ type: "unorderedList", items: [] }).success).toBe(
      false,
    );

    // Reject custom ordered-list start/style attributes and nested list structures
    expect(
      OrderedListBlockSchema.safeParse({
        type: "orderedList",
        start: 3,
        items: [{ inlines: [{ type: "text", text: "Item" }] }],
      }).success,
    ).toBe(false);
    expect(
      OrderedListBlockSchema.safeParse({
        type: "orderedList",
        numberingStyle: "lower-alpha",
        items: [{ inlines: [{ type: "text", text: "Item" }] }],
      }).success,
    ).toBe(false);
    expect(
      ListItemSchema.safeParse({
        inlines: [{ type: "text", text: "Outer" }],
        items: [{ inlines: [{ type: "text", text: "Nested" }] }],
      }).success,
    ).toBe(false);
    expect(
      ListItemSchema.safeParse({
        blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Block inside item" }] }],
      }).success,
    ).toBe(false);
    expect(
      UnorderedListBlockSchema.safeParse({
        type: "unorderedList",
        bulletStyle: "square",
        items: [{ inlines: [{ type: "text", text: "Item" }] }],
      }).success,
    ).toBe(false);
  });

  it.each<[string, unknown]>([
    ["heading block", { type: "heading", level: 2, inlines: [{ type: "text", text: "H2" }] }],
    ["table block", { type: "table", rows: [] }],
    ["image block", { type: "image", src: "fig1.png" }],
    ["codeBlock with an unknown field", { type: "codeBlock", code: "const x = 1;" }],
    ["blockquote", { type: "blockquote", blocks: [] }],
    ["raw html block", { type: "html", content: "<div>hi</div>" }],
    ["Tiptap bulletList name", { type: "bulletList", content: [] }],
  ])("rejects unauthorized ContentBlock variant (%s)", (_label, payload) => {
    expect(ContentBlockSchema.safeParse(payload).success).toBe(false);
  });
});

describe("PortableContentSchema", () => {
  it.each(validPortableContentFixtures)(
    "accepts representative fixture %s and preserves exact structure and content",
    (_name, fixture) => {
      const result = PortableContentSchema.safeParse(fixture);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(fixture);
      }
    },
  );

  it("accepts the Section 7 multi-block function and ordered-list preservation example", () => {
    const result = PortableContentSchema.safeParse(orderedListContentFixture);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(orderedListContentFixture);
    }
  });

  it.each<[string, unknown]>([
    ["null payload", null],
    ["plain string", "Question prompt"],
    ["bare block array", plainTextContentFixture.blocks],
    ["missing blocks", {}],
    ["empty blocks array", { blocks: [] }],
    ["Tiptap doc wrapper", { type: "doc", content: [{ type: "paragraph" }] }],
    ["empty transient paragraph inside blocks", { blocks: [{ type: "paragraph", inlines: [] }] }],
    [
      "whitespace-only paragraph alongside valid block",
      {
        blocks: [
          ...plainTextContentFixture.blocks,
          { type: "paragraph", inlines: [{ type: "text", text: "   " }] },
        ],
      },
    ],
    [
      "unknown transient selection state",
      { ...plainTextContentFixture, selection: { anchor: 0, head: 4 } },
    ],
    ["unknown css field", { ...plainTextContentFixture, css: ".q { font-size: 12pt; }" }],
    ["unknown questionNumber field", { ...plainTextContentFixture, questionNumber: "1(a)" }],
    ["unknown marksHundredths field", { ...plainTextContentFixture, marksHundredths: 100 }],
  ])("rejects invalid or non-portable root content (%s)", (_label, payload) => {
    expect(PortableContentSchema.safeParse(payload).success).toBe(false);
  });
});
