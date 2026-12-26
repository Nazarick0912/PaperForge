import type { StructuralEntry } from "./structural-evidence.js";

/**
 * What a printed line is, when its own text is not enough to tell. "a) Explain" can open a part or
 * offer an answer, so the lines around it decide.
 */
export interface LineForm {
  /** The markers at the start of the line open parts, as "(a)" does. */
  part?: true;
  /** The markers at the start of the line offer answers. */
  option?: true;
  /** The numbered line asks the reader to choose from the answers that follow it. */
  choices?: true;
  /** The line announces multiple-choice questions, with their number when it is printed. */
  multipleChoice?: { count?: number };
}
export type LineForms = ReadonlyMap<StructuralEntry, readonly (LineForm | undefined)[]>;

const heading = /^\W*(?:section|part)\s+(?:[a-z]|\d+|[ivx]+)\b/i;
const markingGuide = /^(?:marking scheme|model answers?|grading criteria|answer key|rubric)\b/i;
const questionStart =
  /^(?:(?:question|q)\s*\.?\s*\d{1,6}\b|\d{1,6}[.)](?=\s|$)|\d{1,6}\s*\(?[a-z]\)(?=\s|$))/i;
const multipleChoice =
  /\bmultiple[\s-]choice\b|\bmcqs?\b|\bobjective\s+(?:type\s+)?(?:questions?|items?)\b/i;
const roman = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
const marker = String.raw`\(?(?:[a-z]|${roman.filter((n) => n.length > 1).join("|")})\)`;
// An optional question number, then one or more markers: "a)", "(a)", "1. a)", "1a)" or "a) i)".
const lead = new RegExp(
  String.raw`^((?:(?:question|q)\s*\.?\s*)?\d{1,6}\s*[.):]?\s*)?((?:${marker}\s*)+)(?=\s|$)`,
  "i",
);
// "A. red" and "a. red" print an answer, or a heading. They never open a part.
const dotted = /^([a-z])\.(?=\s)/i;
const printedMark =
  /[[(]\s*\d+(?:\.\d+)?\s*(?:marks?|markah|m)?\s*[\])]|\b\d+(?:\.\d+)?\s*(?:marks?|markah)\b/i;
const choiceStem =
  /(?:^|[.?!:)]\s+|(?<!,\s)\b(?:at|by|for|from|in|of|on|to)\s+)which\b|\b(?:choose|select|pick|circle|tick|underline)\b|\?\s*$|_{2,}|\b(?:is|are|was|were|by|as|to|called)\s*[:.…]*$/i;
// "1. Answer both parts." says what the lines after it are.
const partsCue =
  /\b(?:answer|attempt|complete|do|solve)\b[^.?]*\b(?:sub-?)?(?:parts|questions|tasks|following\s*:)/i;
const truthValue = /^(?:true|false|yes|no)\b/i;
const taskVerb =
  /^(?:analy[sz]e|apply|argue|assess|briefly|calculate|classify|comment|compare|compute|construct|contrast|convert|critique|deduce|define|demonstrate|derive|describe|determine|differentiate|discuss|distinguish|evaluate|examine|explain|explore|express|find|formulate|generate|give|how|identify|illustrate|implement|infer|interpret|investigate|justify|modify|obtain|organi[sz]e|predict|propose|prove|provide|recommend|simplify|solve|specify|suggest|summari[sz]e|verify|what|when|where|which|who|why|write)\s+\S/i;
// These also start answers such as "Design first", so they need a longer line or a full stop.
const nounOrVerb =
  /^(?:annotate|balance|complete|design|draw|estimate|factori[sz]e|label|list|measure|name|outline|plan|plot|prepare|rank|recall|record|rewrite|show|simulate|sketch|state|substitute|tabulate|test|trace|translate)\s+\S+(?:\s+\S|.*\.$)/i;
// Any other verb shows itself by what follows it, as in "Paint the wall" but not "Red paint".
const imperative =
  /^(?!(?:about|above|after|all|and|at|before|below|both|by|either|for|from|if|in|inside|into|it|neither|no|not|of|on|only|onto|or|outside|over|that|the|then|there|these|they|this|those|through|to|under|when|with|within|without)\b)(?![a-z]*(?:ing|ed|[^s]s)\s)[a-z]+\s+(?:a|an|all|any|both|each|every|how|its|one|the|their|these|this|those|three|two|what|whether|why|your)\s+\S/i;

/** "Explain its use" and "What is a wall?" set work of their own. "red" and "The wall" do not. */
function setsTask(printed: string) {
  const text = printed.replace(printedMark, "").trim();
  return (
    taskVerb.test(text) ||
    nounOrVerb.test(text) ||
    imperative.test(text) ||
    /\S\s+\S.*\?$/.test(text)
  );
}

// Answers printed on one line, as in "Which is red? A. brick B. grass" or "a) brick b) grass".
const inlineAnswers =
  /(?:^|\s)(?:A\.\s*\S.*\sB\.|a\.\s*\S.*\sb\.|\(?A\)\s*\S.*\s\(?B\)|a\)\s*\S.*\sb\))\s*\S/;

const status =
  /(?:correct|incorrect|partially correct|complete|finished|not (?:yet )?answered|not graded|requires grading|answer saved)/;
// A quiz review prints "Mark 1.50 out of 2.00" under each question. The second number is what the
// question is worth. "Grade 8 out of 10" and "Total mark ..." describe the attempt, so they do not match.
const attempt = new RegExp(
  String.raw`^(?:(?:(?:question|q)\s*\.?\s*\d{1,6}|\d{1,6}[.)])\s+)?(?:${status.source}\s+)?` +
    String.raw`(marked\s+out\s+of|mark\s*:?\s+\d+(?:\.\d+)?\s+out\s+of)\s+(\d+(?:\.\d+)?)` +
    String.raw`(?:\s+(?:flag|flagged|remove flag|not flagged)\b.*)?$`,
  "i",
);

/** Finds the marks available for a question in a line copied from a marked quiz attempt. */
export function attemptMark(line: string): { printed: string; marks: string } | undefined {
  const match = attempt.exec(line);
  if (!match || Number(match[2]) === 0) return;
  const start = line.indexOf(match[1]!);
  return {
    printed: line.slice(
      start,
      line.indexOf(match[2]!, start + match[1]!.length) + match[2]!.length,
    ),
    marks: String(Number(match[2])),
  };
}

/** The marks printed on a line. Zero when it prints none. */
function marksOn(line: string) {
  const printed =
    attemptMark(line)?.marks ?? printedMark.exec(line)?.[0].match(/\d+(?:\.\d+)?/)?.[0];
  // "(1945)" is a year.
  return Number(printed) <= 100 ? Number(printed) : 0;
}

/** Rewrites "a) Explain" as "(a) Explain". `printed` maps each rewritten label to the original. */
export function normalizePart(line: string): { text: string; printed: Map<string, string> } {
  const printed = new Map<string, string>();
  const match = lead.exec(line);
  if (!match) return { text: line, printed };
  const [whole, number = "", markers] = match;
  const parts = markers!.replace(/\(?([a-z]{1,4})\)/gi, (original, letters: string) => {
    printed.set(`(${letters})`, original);
    return `(${letters})`;
  });
  if (/\d\s*$/.test(number)) printed.set((number + parts).trim(), whole.trim());
  return { text: number + parts + line.slice(whole.length), printed };
}

interface Member {
  form: LineForm;
  text: string;
  marks: number;
  children: LineForm[];
}
interface Group {
  members: Member[];
  style: "bracketed" | "loose" | "dotted";
  upper: boolean;
}

/** Reads the forms that need surrounding lines. Lines absent from the result read as printed. */
export function readLineForms(entries: readonly StructuralEntry[]): LineForms {
  const forms = new Map<StructuralEntry, (LineForm | undefined)[]>();
  let inMultipleChoice = false;
  let section: string | undefined;
  let questionsSeen = false;
  let question: { stem: string[]; marks: number; form: LineForm } | undefined;
  let group: Group | undefined;

  function close() {
    if (!group || !question) return;
    const { members, style, upper } = group;
    const few = members.length > 1 && members.length < 7;
    const marked = members.filter(({ marks }) => marks).length;
    // A single mark after the last line can belong to that line or to the whole question.
    const endMark = marked === 1 && members.length > 1 && members.at(-1)!.marks > 0;
    const listed = few && members.length > 2 && (!marked || endMark);
    const stem = question.stem.join(" ").replace(printedMark, "").trim();
    const asksForChoice = choiceStem.test(stem);
    const worth = Math.max(question.marks, members.at(-1)!.marks);
    // Parts carry their own marks, have parts of their own, are announced, or set separate tasks.
    // Without any of these, "a)" and "b)" read as answers and the question keeps its printed mark.
    // Parts read by mistake ask for their marks. Answers read by mistake would hide the parts, so
    // a question worth more than one mark needs less to be read as parts.
    const separate =
      (marked > 0 && !endMark) ||
      members.some(({ children }) => children.length > 1) ||
      partsCue.test(stem) ||
      (members.every(({ text }) => setsTask(text)) &&
        (worth > 1 || (!asksForChoice && !(listed && question.marks)))) ||
      (endMark &&
        worth > 1 &&
        !asksForChoice &&
        !members.some(({ text }) => truthValue.test(text)));
    const options =
      (inMultipleChoice && marked < 2) ||
      (style === "bracketed" ? listed && asksForChoice && upper : upper || !separate);
    const parts = !options && (style === "bracketed" || (style === "loose" && members.length > 1));
    if (options && few && (listed || endMark || (!marked && question.marks)))
      question.form.choices = true;
    for (const { form, children } of members) {
      if (options) form.option = true;
      else if (parts) form.part = true;
      for (const child of children) {
        if (options) child.option = true;
        else if (parts && children.length > 1) child.part = true;
      }
    }
    group = undefined;
  }

  let position: number | undefined;
  for (const entry of entries) {
    if (entry.breakBefore || (position !== undefined && entry.position !== position + 1)) {
      close();
      question = undefined;
    }
    position = entry.position;
    if (entry.rows) continue;
    const found: (LineForm | undefined)[] = [];
    forms.set(entry, found);
    for (const [index, raw] of entry.segment.text.split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (!line) continue;
      if (markingGuide.test(line)) {
        close();
        return forms;
      }
      const title = heading.exec(line)?.[0].toLowerCase().replace(/\W+/g, " ").trim();
      if (title) {
        close();
        question = undefined;
        if (title !== section) inMultipleChoice = questionsSeen = false;
        section = title;
      }
      const opens = questionStart.test(line);
      if (!opens && !questionsSeen && multipleChoice.test(line)) {
        inMultipleChoice = true;
        const count =
          /\b(\d{1,3})\)?\s+(?:multiple[\s-]choice|mcqs?|objective)\b/i.exec(line)?.[1] ??
          /\bquestions?\s+1\s*(?:to|-|–|—)\s*(\d{1,3})\b/i.exec(line)?.[1];
        found[index] = { multipleChoice: count ? { count: Number(count) } : {} };
      }
      if (title) continue;
      if (opens) {
        close();
        questionsSeen = true;
        question = { stem: [], marks: 0, form: (found[index] ??= {}) };
      }
      const opener = lead.exec(line);
      const number = opener?.[1] ?? "";
      const markers = opener?.[2] ?? dotted.exec(line)?.[0];
      const letters = markers?.match(/[a-z]+/gi) ?? [];
      const first = letters[0]?.toLowerCase();
      const marks = marksOn(line);
      if (question && inlineAnswers.test(line)) question.form.choices = true;
      if (!question || !first || (opens && !number)) {
        const last = group?.members.at(-1);
        if (last) {
          last.marks ||= marks;
          last.text ||= line;
        } else if (question) {
          question.stem.push(line);
          question.marks ||= marks;
        }
        continue;
      }
      const form: LineForm = (found[index] ??= {});
      const style = markers!.trim().startsWith("(")
        ? "bracketed"
        : markers!.includes(")")
          ? "loose"
          : "dotted";
      const upper = /[A-Z]/.test(letters[0]!);
      const expected = String.fromCharCode(97 + (group?.members.length ?? 0));
      const last = group?.members.at(-1);
      const nested =
        group && (group.upper !== upper || (group.style === "dotted") !== (style === "dotted"));
      if (last && nested) last.marks ||= marks;
      else if (first === expected || first === "a") {
        if (first !== expected) close();
        group ??= { members: [], style, upper };
        group.members.push({
          form,
          text: line.slice((opener ?? dotted.exec(line)!)[0].length).trim(),
          marks,
          // "a) i) Explain" opens the first nested part on the same line.
          children: letters.length > 1 ? [{}] : [],
        });
      } else if (last && first === roman[last.children.length]) {
        last.children.push(form);
        last.marks ||= marks;
      } else if (last) last.marks ||= marks;
      if (opens) question.stem.push(line.slice(opener![0].length));
    }
  }
  close();
  return forms;
}
