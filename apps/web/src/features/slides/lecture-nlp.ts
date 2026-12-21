const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
const commonWords = new Set(
  "a an and as at be by can for from has have in is it of on or that the this to was were will with".split(
    " ",
  ),
);
const transition =
  /^(?:any questions|next slide|end of (?:the )?(?:lecture|presentation)|let['’]s get started|thank you(?: for (?:listening|watching|your attention))?|thanks(?: for (?:listening|watching))?)\s*[.!?]*$/iu;
const definition =
  /^(?:definition|key (?:idea|point|takeaway))\s*[:–—]|^\w+(?:\.\w+)*\([^)]*\)\s*=\s*\p{L}|\b(?:is defined as|is called|are called|refers to|is the process of|is a measure of|means)\b/iu;
export const lectureEquivalence = /^[\p{L}][\p{L}\p{M} ()-]{1,68}\s=\s\p{L}/u;
const relationship =
  /\b(?:because|therefore|results? in|leads? to|depends? on|whereas|unlike|compared with|in contrast)\b/iu;
const evidence =
  /\b(?:for example|for instance|such as)\b|\d\s*(?:%|milliseconds?|seconds?|minutes?|hours?|units?\b)/iu;
const dependentSentence = /^(?:it|this|these|they|those|that|for example|for instance)\b/iu;

type CodeKind = "setup" | "control" | "calculation" | "operation" | "dispatch" | "comment";

export function codeKind(text: string): CodeKind | undefined {
  if (/^\s*(?:#|\/\/)/u.test(text)) return "comment";
  if (
    /^\s*(?:import\s+[\w{*]|from\s+[\w.]+\s+import\b|(?:const|let)\s+\w+\s*=\s*require\()/u.test(
      text,
    )
  )
    return "setup";
  if (
    /^\s*(?:(?:async\s+)?def\s+\w+\s*\(|class\s+\w+\s*(?:\(|:)|(?:for|if|elif|else|while|with|try|except)\b.*:\s*(?:#.*)?$|(?:break|continue|pass)\s*;?$)/u.test(
      text,
    )
  )
    return "control";
  if (
    /^\s*(?:(?:\w+\s*=\s*)?[\w.]+\.\s*(?:map|submit|apply|reduce|filter|starmap)\s*\(|\w+\s*=\s*\[\s*\w+\s*\([^\n]+\)\s+for\b)/u.test(
      text,
    )
  )
    return "dispatch";
  if (
    /^\s*(?:return\s+\S|(?:(?:const|let|var)\s+)?[\w.]+\s*(?:[+*/-]?=(?!=))\s*[^\n]*\w+\s*\(|[\w.]+\s*\([^\n]*\)\s*;?(?:\s*#.*)?$)/u.test(
      text,
    )
  )
    return "operation";
  if (/^\s*(?:(?:const|let|var)\s+)?[\w.]+\s*[+*/-]?=(?!=)\s*\S/u.test(text)) return "calculation";
}

export function hasCodeExample(lines: readonly string[]) {
  const kinds = lines.map(codeKind);
  return (
    kinds.filter((kind) => kind && kind !== "comment").length >= 2 &&
    kinds.some((kind) => kind === "setup" || kind === "control" || kind === "dispatch")
  );
}

export function lectureSentences(text: string) {
  if (text.length < 180) return [text];
  const points: string[] = [];
  for (const { segment } of sentenceSegmenter.segment(text)) {
    const sentence = segment.trim();
    if (!sentence) continue;
    const previous = points.at(-1);
    if (previous && dependentSentence.test(sentence))
      points[points.length - 1] = `${previous} ${sentence}`;
    else points.push(sentence);
  }
  return points;
}

function keywords(text: string) {
  return new Set(
    [...wordSegmenter.segment(text.normalize("NFKC").toLowerCase())].flatMap(
      ({ segment, isWordLike }) =>
        isWordLike && segment.length > 1 && !commonWords.has(segment) ? [segment] : [],
    ),
  );
}

function proseValue(text: string, headingWords: ReadonlySet<string>) {
  const relevant = [...keywords(text)].filter((word) => headingWords.has(word)).length;
  return (
    Math.min(relevant, 2) +
    (definition.test(text) || lectureEquivalence.test(text) ? 4 : 0) +
    (relationship.test(text) ? 3 : 0) +
    (evidence.test(text) ? 2 : 0)
  );
}

export function isLectureTransition(text: string) {
  return transition.test(text);
}

export function rankLecturePoints<
  T extends { text: string; index: number; rule: boolean; score: number; code?: CodeKind },
>(candidates: readonly T[], heading: string, limit: number) {
  const headingWords = keywords(heading);
  const dispatchWords = keywords(
    candidates
      .filter(({ code }) => code === "dispatch")
      .map(({ text }) => text)
      .join(" "),
  );
  const firstRule = candidates.find(({ rule }) => rule);
  const seen = new Set<string>();
  return candidates
    .flatMap((point) => {
      const { text, code } = point;
      const normalized = code
        ? text
        : text
            .normalize("NFKC")
            .toLowerCase()
            .replace(/[.!?]+$/u, "");
      if (seen.has(normalized)) return [];
      seen.add(normalized);
      const assignedName = /^(?:\s*(?:const|let|var)\s+)?(\w+)\s*=/u.exec(text)?.[1];
      const codeValue = code === "dispatch" ? 10 : code === "operation" ? 2 : 0;
      const value = code
        ? codeValue + (assignedName && dispatchWords.has(assignedName.toLowerCase()) ? 4 : 0)
        : proseValue(text, headingWords);
      return [{ point, value }];
    })
    .sort(
      (a, b) =>
        b.point.score - a.point.score ||
        Number(b.point === firstRule) - Number(a.point === firstRule) ||
        b.value - a.value,
    )
    .slice(0, limit)
    .map(({ point }) => point)
    .sort((a, b) => a.index - b.index);
}
