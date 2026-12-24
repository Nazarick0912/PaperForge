import {
  letters,
  questionLabel,
  sectionStarts,
  type Assessment,
  type ExamQuestionItem,
  type InlineNode,
  type PortableContent,
} from "@paperforge/shared";
import katex from "katex";
import { escapeText } from "./content.js";

// KaTeX's color syntax excludes hyphens from authored colors.
const unsupportedCommandColor = "paperforge-unsupported-command";
const unsupportedCommand = new RegExp(
  `<mstyle mathcolor="${unsupportedCommandColor}">| style="(?:[^";]*;)*color:${unsupportedCommandColor};`,
);

export function inspectAssessmentMath(assessment: Assessment) {
  const warnings: { questionId: string; message: string }[] = [];
  const rendered = new Map<string, string | null>();

  function render(latex: string, displayMode: boolean) {
    const key = (displayMode ? "block:" : "inline:") + latex;
    const cached = rendered.get(key);
    if (cached !== undefined) return cached;
    let html: string | null;
    try {
      html = katex.renderToString(latex, {
        displayMode,
        trust: false,
        throwOnError: true,
        maxSize: 10,
        maxExpand: 500,
        strict: "ignore",
        errorColor: unsupportedCommandColor,
      });
      if (unsupportedCommand.test(html)) html = null;
    } catch {
      html = null;
    }
    rendered.set(key, html);
    return html;
  }

  function check(questionId: string, location: string, latex: string, displayMode: boolean) {
    if (render(latex, displayMode) === null)
      warnings.push({ questionId, message: `Invalid LaTeX in ${location}.` });
  }

  function field(questionId: string, location: string, content?: PortableContent) {
    content?.blocks.forEach((block, index) => {
      if (block.type === "codeBlock") return;
      const position = `${location}, block ${index + 1}`;
      if (block.type === "blockMath") check(questionId, position, block.latex, true);
      else if (block.type === "paragraph") inlines(questionId, position, block.inlines);
      else
        block.items.forEach((item, i) =>
          inlines(questionId, `${position}, list item ${i + 1}`, item.inlines),
        );
    });
  }

  function inlines(questionId: string, position: string, nodes: InlineNode[]) {
    let index = 0;
    for (const node of nodes) {
      if (node.type !== "inlineMath") continue;
      index += 1;
      check(questionId, `${position}, inline math ${index}`, node.latex, false);
    }
  }

  if (assessment.kind === "exam") {
    function item(node: ExamQuestionItem, index: number, depth: number, parent: string) {
      const label = questionLabel(index, depth);
      const location = depth === 0 ? `${parent}, question ${label}` : parent + label;
      const inspect = (name: string, content?: PortableContent) =>
        field(node.id, `${location}, ${name}`, content);
      inspect("prompt", node.prompt);
      if (node.kind === "group") {
        node.children.forEach((child, i) => item(child, i, depth + 1, location));
      } else {
        const marking = node.marking;
        inspect("model answer", marking.modelAnswer);
        if (marking.mode === "descriptive") inspect("marking guidance", marking.guidance);
        else {
          marking.criteria.forEach((criterion, i) =>
            inspect(`criterion ${i + 1}`, criterion.description),
          );
          inspect("notes", marking.notes);
        }
      }
    }
    const starts = sectionStarts(assessment);
    assessment.sections.forEach((section, index) => {
      const location = `Section ${letters(index)}`;
      field(section.id, `${location}, instructions`, section.instructions);
      section.items.forEach((node, i) => item(node, starts[index]! + i, 0, location));
    });
  } else {
    assessment.questions.forEach((question, index) => {
      const inspect = (name: string, content?: PortableContent) =>
        field(question.id, `Q${index + 1}, ${name}`, content);
      if (question.kind === "fillInBlank") {
        inspect("context", question.context);
        for (const part of ["before", "after"] as const)
          inlines(question.id, `Q${index + 1}, ${part} blank`, question.blankSentence[part]);
      } else {
        inspect("prompt", question.prompt);
      }
      if (question.kind === "mcq")
        question.options.forEach((option, i) => inspect(`option ${letters(i)}`, option.content));
      if (question.kind === "shortAnswer" && question.answer.mode === "modelAnswer") {
        inspect("model answer", question.answer.modelAnswer);
        inspect("guidance", question.answer.guidance);
      }
      inspect("explanation", question.explanation);
    });
  }

  return {
    warnings,
    html: (latex: string, displayMode: boolean) =>
      render(latex, displayMode) ??
      '<strong class="error">Invalid LaTeX — ' + escapeText(latex) + "</strong>",
  };
}
