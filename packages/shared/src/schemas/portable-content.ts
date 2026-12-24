import { z } from "zod";

function nonWhitespaceString(message: string) {
  return z
    .string()
    .min(1, message)
    .refine((value) => value.trim().length > 0, message);
}

export const TextMarkSchema = z.enum(["bold", "italic"]);

export type TextMark = z.infer<typeof TextMarkSchema>;

export const TextInlineNodeSchema = z
  .strictObject({
    type: z.literal("text"),
    text: z.string().min(1, "Text inline node must not be empty"),
    marks: z
      .array(TextMarkSchema)
      .min(1, "Text node marks must contain at least one mark when supplied")
      .optional(),
  })
  .superRefine((node, ctx) => {
    if (!node.marks) {
      return;
    }

    const seenMarks = new Set<TextMark>();
    for (let index = 0; index < node.marks.length; index += 1) {
      const mark = node.marks[index];
      if (!mark) {
        continue;
      }

      if (seenMarks.has(mark)) {
        ctx.addIssue({
          code: "custom",
          path: ["marks", index],
          message: `Duplicate text mark "${mark}" is not allowed`,
        });
      } else {
        seenMarks.add(mark);
      }
    }
  });

export type TextInlineNode = z.infer<typeof TextInlineNodeSchema>;

export const InlineMathNodeSchema = z.strictObject({
  type: z.literal("inlineMath"),
  latex: nonWhitespaceString("Inline math LaTeX must contain non-whitespace content"),
});

export type InlineMathNode = z.infer<typeof InlineMathNodeSchema>;

export const InlineNodeSchema = z.discriminatedUnion("type", [
  TextInlineNodeSchema,
  InlineMathNodeSchema,
]);

export type InlineNode = z.infer<typeof InlineNodeSchema>;

function hasMeaningfulInlines(inlines: readonly InlineNode[]): boolean {
  return inlines.some(
    (node) => node.type === "inlineMath" || (node.type === "text" && node.text.trim().length > 0),
  );
}

export const ParagraphBlockSchema = z
  .strictObject({
    type: z.literal("paragraph"),
    inlines: z.array(InlineNodeSchema).min(1, "Paragraph must contain at least one inline node"),
  })
  .refine((block) => hasMeaningfulInlines(block.inlines), {
    path: ["inlines"],
    message: "Paragraph must contain non-whitespace text or inline math",
  });

export type ParagraphBlock = z.infer<typeof ParagraphBlockSchema>;

export const BlockMathSchema = z.strictObject({
  type: z.literal("blockMath"),
  latex: nonWhitespaceString("Block math LaTeX must contain non-whitespace content"),
});

export type BlockMath = z.infer<typeof BlockMathSchema>;

export const CodeBlockSchema = z.strictObject({
  type: z.literal("codeBlock"),
  text: z
    .string()
    .overwrite((text) => text.replace(/\r\n?/g, "\n"))
    .min(1)
    .max(8_192)
    .refine((text) => text.trim().length > 0, "Code must contain non-whitespace text"),
});

export type CodeBlock = z.infer<typeof CodeBlockSchema>;

export const ListItemSchema = z
  .strictObject({
    inlines: z.array(InlineNodeSchema).min(1, "List item must contain at least one inline node"),
  })
  .refine((item) => hasMeaningfulInlines(item.inlines), {
    path: ["inlines"],
    message: "List item must contain non-whitespace text or inline math",
  });

export type ListItem = z.infer<typeof ListItemSchema>;

export const OrderedListBlockSchema = z.strictObject({
  type: z.literal("orderedList"),
  items: z.array(ListItemSchema).min(1, "Ordered list must contain at least one item"),
});

export type OrderedListBlock = z.infer<typeof OrderedListBlockSchema>;

export const UnorderedListBlockSchema = z.strictObject({
  type: z.literal("unorderedList"),
  items: z.array(ListItemSchema).min(1, "Unordered list must contain at least one item"),
});

export type UnorderedListBlock = z.infer<typeof UnorderedListBlockSchema>;

export const ContentBlockSchema = z.discriminatedUnion("type", [
  ParagraphBlockSchema,
  BlockMathSchema,
  CodeBlockSchema,
  OrderedListBlockSchema,
  UnorderedListBlockSchema,
]);

export type ContentBlock = z.infer<typeof ContentBlockSchema>;

export const PortableContentSchema = z.strictObject({
  blocks: z
    .array(ContentBlockSchema)
    .min(1, "PortableContent must contain at least one content block"),
});

export type PortableContent = z.infer<typeof PortableContentSchema>;
