import type { ExamQuestion, QuizQuestion, Source } from "../types";
import { labels, matches, words, type Mode } from "../data/intent";

export const outcomes = {
  ...labels,
  marks: "Marks changed",
  shortened: "Shortened",
  simplified: "Simplified",
  withExample: "Example added",
  diagram: "Diagram added",
  discussion: "Question added to notes",
  retitle: "Retitled",
};
export type Refinement = "shortened" | "simplified" | "withExample" | "diagram";
type QuestionIntent = keyof typeof labels | "marks";
type SlideIntent = Refinement | "discussion" | "retitle" | "unknown";

function command(text: string) {
  return text
    .trim()
    .replace(/^(?:(?:can|could|would) you |please[ ,]+|i(?:'d| would) like (?:you to )?)+/i, "")
    .replace(/(?:,? please)?[?.!]*$/i, "")
    .replace(/\s+/g, " ");
}

// A second instruction must not become part of a title or topic.
function multiple(text: string, read: (part: string) => { intent: string }) {
  const parts = text
    .split(
      /(?:\b(?:and|then|also|plus|but)\b|[;,])\s*(?:then |also |please )*(?=(?:add|show|give|include|remove|drop|change|translate|make|set|use|ask|rewrite|simplify|shorten|reword|rename|retitle|turn|delete|explain|harder|easier|shorter|simpler|more concise)\b)/i,
    )
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length < 2) return;
  if (parts.length === 2) {
    const known = parts.filter((part) => read(part).intent !== "unknown");
    if (known.length === 1)
      return (
        "Only “" + known[0] + "” was understood. Request one change at a time. Nothing was changed."
      );
  }
  return "Request one change at a time. Nothing was changed.";
}

const shorter =
  /^(?:shorten|shorter|brief|briefer|more concise|concise|less wordy|condense|(?:use )?fewer words|(?:use )?less text)$/i;
const wantsExample = /\bexamples?\b/i;
const wantsTranslation = /\b(?:translat\w*|language|bilingual)\b/i;
function action(value: string) {
  return value
    .toLowerCase()
    .replace(/^(?:make|keep|turn|give me|try|use) /, "")
    .replace(/^(?:it|this|the)(?: question| slide| wording| text| language)? /, "")
    .replace(/ (?:it|this|the)(?: question| slide| wording| text| language)?$/, "")
    .replace(/^(?:a little |a bit |slightly |much )/, "");
}
export function request(
  mode: Mode,
  hint: string,
): { intent: QuestionIntent; topic: string; marks?: number; multiple?: string } {
  if (!hint.trim()) return { intent: mode, topic: "" };
  const text = command(hint);
  const message = multiple(text, (part) => request(mode, part));
  if (message) return { intent: "unknown", topic: "", multiple: message };
  const marks = text.match(
    /^(?:(?:make|set|change) )?(?:(?:it|this|the)(?: question)? )?(?:worth |to |for )?([1-9]\d{0,3}) marks?$/i,
  );
  if (marks) return { intent: "marks", marks: Number(marks[1]), topic: "" };
  const split = text.match(
    /^(?:(.*?) )?(?:about|on|covering|change (?:it|this|(?:the )?topic) to) (.+)$/i,
  );
  const topic = split?.[2] ?? "";
  if (topic && !words(topic).length) return { intent: "unknown", topic: "" };
  const verb = action(split ? (split[1] ?? "") : text);
  const patterns: [QuestionIntent, RegExp][] = [
    [
      "add",
      /^(?:add|include|append) (?:a |an |one |another )?(?:new |extra |more )?(?:part|sub-?question|subpart)$/,
    ],
    ["remove", /^(?:remove|delete|drop) (?:a |the |one )?(?:last )?(?:part|subpart)$/],
    ["numbers", /^(?:change|different) (?:the )?(?:numbers|values)$/],
    ["example", /^(?:give|include|add) (?:an? )?(?:practical |concrete )?example$/],
    [
      "working",
      /^(?:(?:ask|require|have) (?:the )?(?:students|them|candidates) (?:to )?)?(?:show|include|require|explain) (?:all )?(?:their |your |the )?(?:workings?|work|steps|calculations|reasoning)$/,
    ],
    ["shorter", shorter],
    [
      "harder",
      /^(?:harder|hard|tougher|trickier|(?:more )?(?:challenging|difficult|advanced|complex))$/,
    ],
    ["easier", /^(?:easier|easy|simpler|simplify|less (?:difficult|challenging|complex))$/],
    [
      "reworded",
      /^(?:reword|rewrite|rephrase|clarify|paraphrase|clearer|more clear)(?: (?:it|this|the)(?: question)?)?(?: more clearly)?$/,
    ],
    [
      "different",
      /^(?:(?:a |an )?(?:different|new|another|alternative)(?: question| one)?|replace|switch question)$/,
    ],
  ];
  if (
    topic &&
    /^(?:|it|this|something|a question|question|write a question|ask a question|focus|change|rewrite|switch|replace|different question|a different question)$/.test(
      verb,
    )
  )
    return { intent: "topic", topic };
  const intent = patterns.find(([, pattern]) => pattern.test(verb))?.[0] ?? "unknown";
  return { intent, topic: intent === "unknown" ? "" : topic };
}

export function slideRequest(
  mode: Refinement,
  hint: string,
): { intent: SlideIntent; title?: string; topic?: string; multiple?: string } {
  if (!hint.trim()) return { intent: mode };
  const raw = hint.trim().replace(/,? please[?.!]*$/i, "");
  const rename = raw.match(
    /^(?:please )?(?:rename|retitle|change (?:the )?title)(?: (?:it|this slide|the slide))?(?: to| as|:)\s+(.+)$/i,
  );
  if (!rename?.[1] || !/^["“][^"”]+["”]$/.test(rename[1])) {
    const message = multiple(raw, (part) => slideRequest(mode, part));
    if (message) return { intent: "unknown", multiple: message };
  }
  if (rename?.[1]) {
    const title = rename[1].trim().replace(/^["“](.+)["”]$/, "$1");
    if (title) return { intent: "retitle", title };
  }
  const text = command(hint);
  const discussion = text.match(
    /^(?:(?:add|include|give me|ask|write) )?(?:a )?(?:discussion |student )?question(?: for (?:the |my )?(?:students|class))?(?: (?:about|on|covering) (.+))?$/i,
  );
  if (discussion) return { intent: "discussion", topic: discussion[1] };
  const verb = action(text);
  if (shorter.test(verb)) return { intent: "shortened" };
  if (
    /^(?:simplify|simpler|simplify (?:the )?language|plain (?:language|english)|easier to understand|simpler language)$/.test(
      verb,
    )
  )
    return { intent: "simplified" };
  if (
    /^(?:add|include|give|show) (?:an? )?(?:practical |real[- ]world |concrete |worked )?example$/.test(
      verb,
    )
  )
    return { intent: "withExample" };
  if (
    /^(?:(?:add|include|show|into|convert (?:it|this slide) to) )?(?:a )?(?:diagram|figure)$/.test(
      verb,
    )
  )
    return { intent: "diagram" };
  return { intent: "unknown" };
}
export function unavailable(
  { topic, multiple, intent }: ReturnType<typeof request>,
  hint = "",
  quiz = false,
) {
  if (multiple) return multiple;
  if (
    quiz &&
    /\b(true (?:or |and )?false|true\/false|multiple choice|short answer|fill[- ]in[- ]the[- ]blank|mcq)\b/i.test(
      hint,
    )
  )
    return "Choose a new format from the question type menu above the prompt.";
  if (intent === "numbers")
    return "There are no other numbers for this question. Try Different question.";
  if (intent === "unknown" && wantsExample.test(hint))
    return "That change isn't available for this question. Try “Add an example” or “Different question”.";
  if (intent === "unknown" && wantsTranslation.test(hint))
    return "That change isn't available for this question. Try “Reword more clearly” or “Make it easier”.";
  return topic
    ? "No question on " + topic + " in these sources. Try another topic."
    : "That change isn't available for this question. Try “Reword more clearly” or “Different question”.";
}

export function questionLabel({ intent }: ReturnType<typeof request>, edited: boolean) {
  return (
    outcomes[intent] +
    (edited && ["harder", "easier", "different", "topic", "numbers"].includes(intent)
      ? ". Your edits aren't included"
      : "")
  );
}

export interface UsedTopic {
  message: string;
  links: { id: string; number: number }[];
}
export function refusal(
  change: ReturnType<typeof request>,
  hint: string,
  edited: boolean,
  questions: ExamQuestion[] | QuizQuestion[],
  sources: Source[],
  kind: "quiz" | "exam",
): string | UsedTopic {
  const { intent, topic } = change;
  if (edited && (intent === "reworded" || intent === "shorter"))
    return "You've edited this question, so there's no ready rewording.";
  if (topic) {
    const links = questions.flatMap((q, i) => {
      const task = "prompt" in q ? [q.prompt] : [q.stem, ...q.parts.map((p) => p.stem)];
      return matches(topic, q.topic, ...task)
        ? [{ id: (kind === "quiz" ? "quiz-" : "ex-") + q.id, number: i + 1 }]
        : [];
    });
    if (links.length)
      return { message: "This " + kind + " already uses the questions on " + topic, links };
    if (
      sources.some((s) =>
        s.sections.some((section) => matches(topic, section.heading, section.excerpt)),
      )
    )
      return "These sources cover " + topic + ", but no question fits here.";
  }
  return unavailable(change, hint, kind === "quiz");
}
export function slideUnavailable(intent: SlideIntent, hint: string) {
  if (intent === "discussion")
    return "No new discussion question matches this slide. Try “Add an example”.";
  if (intent === "shortened")
    return "None of these points has a shorter version. Try “Simplify the language”.";
  if (intent === "simplified")
    return "There's no ready simplification for this text. Try “Shorten”.";
  if (intent === "withExample")
    return "There's no new example for this slide. Try “Add a discussion question”.";
  if (/\b(?:title|rename|retitle)\b/i.test(hint))
    return "Type “Rename to ...” followed by the title you want.";
  if (wantsExample.test(hint))
    return "That change isn't available for this slide. Try “Add an example” or “Add a discussion question”.";
  if (wantsTranslation.test(hint))
    return "That change isn't available for this slide. Try “Simplify the language” or “Shorten”.";
  return "That change isn't available for this slide. Try “Shorten” or “Simplify the language”.";
}
