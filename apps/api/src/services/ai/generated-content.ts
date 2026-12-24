import type { CodeBlock, ParagraphBlock } from "@paperforge/shared";
import { textParagraphs } from "./operation.js";

export const codeInstruction =
  "For multiline code or markup in a question, context, explanation, model answer or marking guidance, put three backticks on a line before and after the code inside the JSON string. Preserve indentation. Keep blank sentences and exact accepted answers plain.";

// Only new model output uses fences. Unmatched fences and inline backticks stay literal.
export function generatedContent(text: string) {
  const lines = text.split(/\r\n?|\n/);
  const blocks: (ParagraphBlock | CodeBlock)[] = [];
  let start = 0;
  function prose(end: number) {
    const value = lines.slice(start, end).join("\n");
    if (value.trim()) blocks.push(...textParagraphs(value).blocks);
  }
  for (let i = 0; i < lines.length; i++) {
    if (!/^[ \t]*```[\w+.#-]*[ \t]*$/.test(lines[i]!)) continue;
    let end = i + 1;
    while (end < lines.length && !/^[ \t]*```[ \t]*$/.test(lines[end]!)) end++;
    if (end === lines.length) break;
    prose(i);
    blocks.push({ type: "codeBlock", text: lines.slice(i + 1, end).join("\n") });
    start = end + 1;
    i = end;
  }
  if (!blocks.length) return textParagraphs(text);
  prose(lines.length);
  return { blocks };
}
