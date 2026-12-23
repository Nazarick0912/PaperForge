import {
  formatMarkUnits,
  type ExamLeafQuestion,
  type PortableContent,
  type QuestionRewriteRequest,
  type QuizQuestion,
} from "@paperforge/shared";
import { textExcerpt, textParagraphs } from "./operation.js";

type Question = ExamLeafQuestion | QuizQuestion;

function append(content: PortableContent, text: string) {
  content.blocks.push(...textParagraphs(text).blocks);
}

function concise(text: string) {
  return text
    .replace(/^(?:please |carefully |in your own words, )+/i, "")
    .replace(/^which of the following (?:options |statements )?is /i, "Which is ")
    .replace(
      /^summarize the key points in the selected passage beginning /i,
      "Summarize the passage beginning ",
    )
    .replace(/^find the gradient at /i, "Find the slope at ")
    .replace(/^write the tangent equation\.$/i, "Find the tangent.")
    .replace(/^write (?:down )?the /i, "Give the ")
    .replace(/^differentiate the function\.$/i, "Find the derivative.")
    .replace(
      /^which capital letter denotes the set of real numbers in standard blackboard notation\?$/i,
      "Which blackboard bold letter represents the reals?",
    )
    .replace(/\bin order to\b/gi, "to")
    .replace(/\bat the point where\b/gi, "at")
    .replace(/\bwith respect to\b/gi, "w.r.t.")
    .replace(/^describe the process of /i, "Describe ")
    .replace(/\bprovide an explanation of\b/gi, "explain")
    .replace(/\bcan you explain\b/gi, "explain")
    .replace(/\bwhat is the value of\b/gi, "evaluate")
    .replace(/^[a-z](?=[a-z])/u, (letter) => letter.toUpperCase());
}

function answerCue(q: Question, harder: boolean, easier: boolean) {
  switch (q.kind) {
    case "mcq":
      return harder
        ? "Rule out the closest alternative before choosing your answer."
        : easier
          ? "Eliminate the choices that cannot be correct, then compare the rest."
          : "Choose the one answer that best fits.";
    case "trueFalse":
      return harder
        ? "Test the claim against a possible counterexample before deciding whether it is true or false."
        : easier
          ? "One counterexample makes a statement false. Is this statement true or false?"
          : "Decide whether the following statement is true or false.";
    case "fillInBlank":
      return harder
        ? "Predict the missing term, then check whether the completed statement holds in every case."
        : easier
          ? "Read both sides of the gap. Which word or value completes the sentence?"
          : "Complete the sentence with the missing term or value.";
    case "shortAnswer":
      if (q.answer.mode === "exact")
        return harder
          ? "Recall the answer without consulting your notes. Enter only the requested term or value."
          : easier
            ? "Look for the key term in your notes. Enter just that term or value."
            : "Enter only the requested term or value.";
  }
  return harder
    ? "Justify your reasoning and explain how you would check your answer."
    : easier
      ? "Start by identifying what you know. Work through one step at a time."
      : "Show how you reached your answer.";
}

function markingDetail(q: ExamLeafQuestion) {
  const label =
    formatMarkUnits(q.marksHundredths) + (q.marksHundredths === 100 ? " mark" : " marks");
  const detail =
    "Accept equivalent reasoning. Credit each distinct step once, up to " + label + " in total.";
  if (q.marking.mode === "descriptive") append(q.marking.guidance, detail);
  else if (q.marking.notes) append(q.marking.notes, detail);
  else q.marking.notes = textParagraphs(detail);
}

const cognitiveCue = {
  remember: "Recall the relevant fact or definition.",
  understand: "Restate the main idea in your own words.",
  apply: "Apply the relevant rule to this example.",
  analyze: "Identify the parts of the problem and how they relate.",
  evaluate: "Judge which reasoning best fits the given conditions.",
  create: "Devise your own way to solve the problem.",
};

/** Offline edits keep the original solution and use fixed teaching cues, never free-form instructions. */
export function mockRewrite(
  original: Question,
  { instruction, targetDifficulty, targetCognitiveLevel }: QuestionRewriteRequest,
  evidence: string[],
): Question {
  const q = structuredClone(original);
  const harder = targetDifficulty
    ? targetDifficulty === "hard"
    : /\b(hard(er)?|challenging|challenge|advanced|difficult|rigorous)\b/i.test(instruction);
  const easier = targetDifficulty
    ? targetDifficulty === "easy"
    : /\b(easy|easier|simpler|simplify|beginner|scaffold)\b/i.test(instruction);
  const shorter = /\b(short(er|en)?|concise|brief|condense)\b/i.test(instruction);
  const hospital = /\b(hospital|clinic|medical|healthcare)\b/i.test(instruction);
  const scenario =
    hospital || /\b(scenario|real[- ]world|case study|practical|context)\b/i.test(instruction);
  const detail = /\b(mark(s|ing)?|rubric|criteria|guidance|detail(ed)?)\b/i.test(instruction);
  const content = q.kind === "fillInBlank" ? (q.context ??= { blocks: [] }) : q.prompt;
  let cue = answerCue(q, harder, easier);
  let changed = false;
  const first = content.blocks[0];
  const lead = first?.type === "paragraph" ? first.inlines[0] : undefined;
  if (lead?.type === "text") {
    const text = lead.text;
    if (shorter) {
      const shorterText = concise(text);
      if (shorterText.trim() && shorterText.length < text.length) lead.text = shorterText;
    } else if (easier && /^find the gradient at /i.test(text)) {
      lead.text = text.replace(
        /^find the gradient at /i,
        "Find the derivative first. Then evaluate it at ",
      );
    } else if (/^summarize the key points in the selected passage beginning /i.test(text)) {
      lead.text = text.replace(
        /^summarize the key points in the selected passage beginning /i,
        harder
          ? "Explain how the main ideas fit together in the passage beginning "
          : "State the main idea of the passage beginning ",
      );
    }
    changed = lead.text !== text;
  }

  if (scenario) {
    let context = hospital
      ? "A hospital team is checking a trainee’s work before a staff briefing."
      : "Your team is reviewing a colleague’s work before presenting it to a client.";
    if (lead?.type === "text" && /\b(gradient|slope|derivative|tangent)\b/i.test(lead.text)) {
      context = hospital
        ? "A hospital uses the given function to model its energy costs over time."
        : "A factory uses the given function to model its energy costs over time.";
      if (harder && q.kind === "question") {
        cue = "Show your working and explain how the slope describes the change in costs.";
        append(
          q.marking.modelAnswer,
          "The slope gives the instantaneous rate of change in energy costs per unit of time.",
        );
      }
    }
    const equation = first?.type === "paragraph" ? first.inlines[1] : undefined;
    if (
      q.kind === "mcq" &&
      lead?.type === "text" &&
      /^solve\s*$/i.test(lead.text) &&
      equation?.type === "inlineMath"
    ) {
      const terms = /^([2-9])x\+([1-9])=(\d{1,3})$/.exec(equation.latex.replace(/\s/g, ""));
      if (
        terms &&
        Number(terms[3]) > Number(terms[2]) &&
        (Number(terms[3]) - Number(terms[2])) % Number(terms[1]) === 0
      ) {
        const [, teams, spare, total] = terms;
        const place = hospital ? "A hospital" : "A school";
        context = `${place} has ${total} staff on duty. It keeps ${spare} in reserve and divides the rest equally among ${teams} teams.`;
        lead.text = "How many staff are on each team? Use the equation ";
        if (harder) cue = "Check that your answer accounts for everyone on duty.";
        append(
          q.explanation,
          "Subtract the reserve first, then divide the remaining staff by the number of teams.",
        );
      }
    }
    content.blocks.unshift(...textParagraphs(context).blocks);
    changed = true;
  }
  if (shorter && !harder && !easier) {
    cue =
      q.kind === "trueFalse"
        ? "True or false?"
        : q.kind === "mcq"
          ? "Pick one."
          : q.kind === "fillInBlank"
            ? "Fill the gap."
            : "Answer briefly.";
  }
  if (targetCognitiveLevel) cue = cognitiveCue[targetCognitiveLevel] + " " + cue;
  if (!changed || harder || easier || targetDifficulty || targetCognitiveLevel) {
    if (q.kind === "trueFalse") content.blocks.unshift(...textParagraphs(cue).blocks);
    else append(content, cue);
  }
  if (q.kind === "question") {
    if (detail || harder) markingDetail(q);
  } else if (detail) {
    append(q.explanation, "Check the answer against each condition in the question.");
  }
  if (evidence.length && /\b(source|passage|evidence|reading|document)\b/i.test(instruction)) {
    const excerpt = "From the reading: “" + textExcerpt(evidence[0]!, 240) + "”";
    if (q.kind === "question") content.blocks.unshift(...textParagraphs(excerpt).blocks);
    else append(q.explanation, excerpt);
  }
  return q;
}
