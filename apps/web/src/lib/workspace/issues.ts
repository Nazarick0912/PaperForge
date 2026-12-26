import {
  CodeBlockSchema,
  MarkUnitsSchema,
  PortableContentSchema,
  QuizFillInBlankPromptSchema,
  SlideContentSchema,
  type QuizTextMatchingPolicy,
} from "@paperforge/shared";
import { letter } from "./choice";
import { formatMarks, nodeUnits } from "./marks";
import { numbered, tree, walk } from "../../features/exam/tree";
import {
  parseRichText,
  richTextToBlank,
  richTextToContent,
  richTextToSlideBody,
  richTextToSlideContent,
} from "./rich-text";
import { isStarterText, type StarterField } from "./factories";
import type { Doc, Issue, QuizQuestionDoc } from "./types";

/**
 * Studio focus targets (itemId is the owning section, node, question or slide).
 * Document: documentTitle, deckTitle, add. All items: rewrite, add.
 * Section: title, instructions, answeringPolicy, learningObjectives.
 * Exam node: stem, score, model, guidance, marking-<n> (zero-based), notes.
 * Quiz: prompt, context, score, choices, choice-<index>-code-<index>, correct, accepted, model, guidance, explanation.
 * Slide: title, subtitle, speakerNotes, body, leftHeading, rightHeading, leftColumn, rightColumn.
 */
type Reviews = Record<string, Record<string, { pending?: unknown }>>;
// Messages leave out the final full stop. `outstanding` adds it, so every issue is a sentence.
type Report = (field: string, message: string, starter?: true) => void;
const valid = (value: string) => PortableContentSchema.safeParse(richTextToContent(value)).success;
const score = (value: number | "") => MarkUnitsSchema.safeParse(value).success;

function rich(
  report: Report,
  field: string,
  value: string | undefined,
  name: string,
  starterField?: StarterField,
) {
  if (value === undefined) return;
  if (isStarterText(value, starterField)) {
    const label = field === "stem" || field === "prompt" ? "prompt" : name.replace(/^(an? )/, "");
    return report(field, "still has starter text in the " + label, true);
  }
  if (valid(value)) return;
  const problem = codeProblem(value);
  if (problem) return report(field, "has " + problem.message);
  report(
    field,
    !value.trim()
      ? "needs " + name
      : "has unfinished text or maths. Fill empty lines and put display equations on their own line",
  );
}

function codeProblem(value: string) {
  const limit = CodeBlockSchema.shape.text.maxLength;
  let index = 0;
  for (const part of parseRichText(value)) {
    if (!part.code) continue;
    if (!part.text.trim())
      return { index, message: "an empty code block. Enter code or remove the block" };
    if (limit && part.text.length > limit)
      return {
        index,
        message:
          "a code block longer than " +
          limit.toLocaleString("en-US") +
          " characters. Shorten it or split it into smaller blocks",
      };
    index++;
  }
}

function accepted(answers: string[], policy: QuizTextMatchingPolicy, report: Report) {
  if (!answers.length || answers.some((a) => !a.trim()))
    report("accepted", "needs an answer in each accepted answer field");
  const keys = answers
    .map((a) => (policy.trimWhitespace ? a.trim() : a))
    .map((a) => (policy.caseSensitive ? a : a.toLowerCase()));
  if (new Set(keys).size !== keys.length)
    report("accepted", "repeats an accepted answer under the current matching rules");
}

function checkQuiz(q: QuizQuestionDoc, report: Report) {
  if (!score(q.marksHundredths))
    report("score", "needs a positive mark with at most two decimal places");
  if (q.kind === "fillInBlank") {
    const sentence = richTextToBlank(q.prompt);
    if (!sentence) report("prompt", "needs exactly one ____ for the blank and only inline maths");
    else if (!QuizFillInBlankPromptSchema.safeParse(sentence).success)
      report("prompt", "needs text or inline maths beside the blank");
    rich(report, "context", q.context, "context");
    accepted(q.acceptedAnswers, q.matchingPolicy, report);
  } else rich(report, "prompt", q.prompt, "a prompt", "prompt");
  switch (q.kind) {
    case "mcq": {
      let missing = q.options.length < 2;
      q.options.forEach(({ content }, i) => {
        if (valid(content)) return;
        const problem = codeProblem(content);
        if (problem)
          report(
            "choice-" + i + "-code-" + problem.index,
            "choice " + letter(i) + " has " + problem.message,
          );
        else missing = true;
      });
      if (missing) report("choices", "needs at least two choices and every choice filled in");
      if (!q.options.some((o) => o.id.toLowerCase() === q.correctOptionId.toLowerCase()))
        report("correct", "needs a correct answer");
      break;
    }
    case "trueFalse":
      if (typeof q.correctAnswer !== "boolean") report("correct", "needs a correct answer");
      break;
    case "shortAnswer":
      if (q.answer.mode === "exact")
        accepted(q.answer.acceptedAnswers, q.answer.matchingPolicy, report);
      else {
        rich(report, "model", q.answer.modelAnswer, "a model answer", "modelAnswer");
        rich(report, "guidance", q.answer.guidance, "marking guidance", "guidance");
      }
  }
  rich(report, "explanation", q.explanation, "an explanation", "explanation");
}

export function outstanding(doc: Doc, reviews?: Reviews): Issue[] {
  const issues: Issue[] = [];
  function target(itemId: string, label: string): Report {
    const report: Report = (field, message, starter) => {
      issues.push({
        itemId,
        field,
        text: label + " " + message + ".",
        ...(starter && { starter }),
      });
    };
    if (reviews?.[doc.id]?.[itemId]?.pending) report("rewrite", "has a rewrite waiting");
    return report;
  }
  if (!doc.title.trim())
    issues.push(
      doc.kind === "slides"
        ? { field: "deckTitle", text: "The slide deck needs a title." }
        : { field: "documentTitle", text: "The " + doc.kind + " needs a title." },
    );
  if (doc.kind !== "quiz" && !doc.sections.length)
    issues.push({ field: "add", text: "Add the first section." });
  let offered = 0;
  if (doc.kind === "exam") {
    for (const { section, label, questions } of numbered(doc)) {
      const sectionIssue = target(section.id, "Section " + label);
      if (!section.title.trim()) sectionIssue("title", "needs a title");
      rich(sectionIssue, "instructions", section.instructions, "instructions");
      if (!questions.length) sectionIssue("add", "needs a question");
      const totals = section.items.map(nodeUnits);
      const policy = section.answeringPolicy;
      if (policy.mode === "choose") {
        if (
          !Number.isSafeInteger(policy.requiredCount) ||
          policy.requiredCount < 1 ||
          policy.requiredCount >= questions.length
        )
          sectionIssue(
            "answeringPolicy",
            "must ask for at least one question and fewer than the number offered. Otherwise choose Answer all",
          );
        if (totals.some((m) => m !== totals[0]))
          sectionIssue(
            "answeringPolicy",
            "needs the same total marks for each question so every choice is worth the same",
          );
      }
      for (const { q, index, n } of questions) {
        offered += totals[index]!;
        for (const { node, name } of walk(tree(q, n))) {
          const report = target(
            node.id,
            doc.sections.length > 1 ? "Section " + label + ", " + name : name,
          );
          rich(
            report,
            "stem",
            node.prompt,
            "a question",
            node.kind === "question" ? "prompt" : undefined,
          );
          if (node.kind === "group") {
            if (!node.children.length) report("add", "needs a sub-question");
            continue;
          }
          if (!score(node.marksHundredths))
            report("score", "needs a positive mark with at most two decimal places");
          const m = node.marking;
          rich(report, "model", m.modelAnswer, "a model answer", "modelAnswer");
          if (m.mode === "descriptive")
            rich(report, "guidance", m.guidance, "marking guidance", "guidance");
          else {
            rich(report, "notes", m.notes, "marking notes");
            if (!m.criteria.length) report("marking-0", "needs a marking point");
            let sum = 0;
            m.criteria.forEach((point, i) => {
              rich(
                report,
                "marking-" + i,
                point.description,
                "a description for marking point " + (i + 1),
              );
              if (!score(point.marksHundredths))
                report("marking-" + i, "needs a positive mark for marking point " + (i + 1));
              sum += point.marksHundredths || 0;
            });
            if (!Number.isSafeInteger(sum))
              report("marking-0", "has too many marks in the marking scheme");
            else if (m.criteria.length && sum !== node.marksHundredths)
              report(
                "marking-0",
                "has " +
                  formatMarks(sum) +
                  " of " +
                  formatMarks(node.marksHundredths) +
                  " marks in the marking scheme",
              );
          }
        }
      }
    }
  } else if (doc.kind === "quiz") {
    if (!doc.questions.length) issues.push({ field: "add", text: "Add the first question." });
    doc.questions.forEach((q, i) => {
      offered += q.marksHundredths || 0;
      checkQuiz(q, target(q.id, "Question " + (i + 1)));
    });
  } else {
    let number = 0;
    doc.sections.forEach((section, i) => {
      const sectionIssue = target(section.id, "Section " + (i + 1));
      if (!section.title.trim()) sectionIssue("title", "needs a title");
      if (
        section.learningObjectives &&
        (!section.learningObjectives.length || section.learningObjectives.some((o) => !o.trim()))
      )
        sectionIssue("learningObjectives", "has an empty learning objective");
      if (!section.slides.length) sectionIssue("add", "needs a slide");
      for (const slide of section.slides) {
        const report = target(slide.id, "Slide " + ++number);
        if (!slide.title.trim()) report("title", "needs a title");
        if (slide.subtitle !== undefined && !slide.subtitle.trim())
          report("subtitle", "has an empty subtitle");
        if (slide.speakerNotes !== undefined && !slide.speakerNotes.trim())
          report("speakerNotes", "has empty speaker notes");
        function body(field: string, value: string, name: string) {
          if (parseRichText(value).some((p) => p.display !== undefined))
            report(field, "needs plain text in " + name + " instead of an equation");
          else if (!SlideContentSchema.safeParse(richTextToSlideContent(value)).success)
            report(field, "needs text in " + name + " and each list item");
        }
        if (slide.layout === "titleAndContent") {
          const visualOnly = slide.visual && !richTextToSlideBody(slide.body, true).blocks.length;
          if (!visualOnly) body("body", slide.body, "the slide body");
        }
        if (slide.layout === "callout") {
          if (!slide.statement.trim()) report("statement", "needs a callout statement");
          if (slide.explanation !== undefined)
            body("explanation", slide.explanation, "the explanation");
        }
        if (slide.layout === "twoColumn") {
          for (const side of ["left", "right"] as const) {
            const column = slide[side === "left" ? "leftColumn" : "rightColumn"];
            if (column.heading !== undefined && !column.heading.trim())
              report(side + "Heading", "has an empty " + side + " heading");
            body(side + "Column", column.content, "the " + side + " column");
          }
        }
      }
    });
  }
  if (offered > Number.MAX_SAFE_INTEGER)
    issues.push({ field: "score", text: "Reduce the marks. The total is too large." });
  return issues;
}
