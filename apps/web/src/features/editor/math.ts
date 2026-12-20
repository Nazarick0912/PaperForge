import { letters, type InlineNode, type PortableContent } from "@paperforge/shared";
import katex from "katex";
import type { Row } from "./model";

// KaTeX's color syntax excludes hyphens from authored colors.
const unsupportedCommandColor = "paperforge-unsupported-command";
const unsupportedCommand = new RegExp(
  `<mstyle mathcolor="${unsupportedCommandColor}">| style="(?:[^";]*;)*color:${unsupportedCommandColor};`,
);

export function renderMath(latex: string, displayMode: boolean) {
  try {
    const html = katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      trust: false,
      maxExpand: 500,
      maxSize: 10,
      strict: "ignore",
      errorColor: unsupportedCommandColor,
    });
    return unsupportedCommand.test(html) ? null : html;
  } catch {
    return null;
  }
}

export function mathIssues(rows: Row[]) {
  const locations = new Map<string, string>();
  const checked = new Map<string, boolean>();
  const issues: { id: string; label: string; field: string; answers: boolean }[] = [];

  function invalid(latex: string, display: boolean) {
    const key = (display ? "block:" : "inline:") + latex;
    const cached = checked.get(key);
    if (cached !== undefined) return cached;
    const failed = renderMath(latex, display) === null;
    checked.set(key, failed);
    return failed;
  }
  const invalidInline = (nodes: InlineNode[]) =>
    nodes.some((node) => node.type === "inlineMath" && invalid(node.latex, false));

  for (const { node, label, level, parentId } of rows) {
    const location = parentId
      ? locations.get(parentId) + (level === 1 ? ", question " : "") + label
      : label;
    locations.set(node.id, location);

    function warn(field: string, answers: boolean) {
      issues.push({ id: node.id, label: location, field, answers });
    }
    function inspect(field: string, content?: PortableContent, answers = false) {
      const failed = content?.blocks.some((block) => {
        if (block.type === "blockMath") return invalid(block.latex, true);
        if (block.type === "paragraph") return invalidInline(block.inlines);
        return block.items.some((item) => invalidInline(item.inlines));
      });
      if (failed) warn(field, answers);
    }

    if ("items" in node) {
      inspect("Instructions", node.instructions);
      continue;
    }
    if (node.kind === "fillInBlank") {
      inspect("Context", node.context);
      if (invalidInline(node.blankSentence.before)) warn("Before blank", false);
      if (invalidInline(node.blankSentence.after)) warn("After blank", false);
    } else {
      inspect("Prompt", node.prompt);
    }
    if (node.kind === "question") {
      const marking = node.marking;
      inspect("Model answer", marking.modelAnswer, true);
      if (marking.mode === "descriptive") inspect("Marking guidance", marking.guidance, true);
      else {
        marking.criteria.forEach((criterion, i) =>
          inspect(`Criterion ${i + 1}`, criterion.description, true),
        );
        inspect("Notes", marking.notes, true);
      }
    } else if (node.kind !== "group") {
      inspect("Explanation", node.explanation, true);
      if (node.kind === "mcq")
        node.options.forEach((option, i) => inspect(`Option ${letters(i)}`, option.content));
      if (node.kind === "shortAnswer" && node.answer.mode === "modelAnswer") {
        inspect("Model answer", node.answer.modelAnswer, true);
        inspect("Guidance", node.answer.guidance, true);
      }
    }
  }
  return issues;
}
