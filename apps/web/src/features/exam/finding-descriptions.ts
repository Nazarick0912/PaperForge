const EXACT_MESSAGE_REWRITES: Readonly<Record<string, string>> = {
  "Confirm this leaf's marks.": "Enter the marks for this question.",
  "No children recovered.":
    "This question group has no parts yet. Add parts or change it to a single question.",
  "No questions recovered.": "No questions were found in this section. Add at least one question.",
  "No examination structure was recognized.":
    "No sections or questions were detected from the past paper. Add them manually.",
  "Invalid number of required alternatives.":
    "Check how many questions students must choose in this section.",
  "Optional questions have unequal marks.":
    "Every optional question in this section must have the same total marks.",
  "The printed total matches neither offered nor required marks.":
    "The total printed on the past paper does not match the marks in this plan.",
  "Printed totals disagree with the recovered structure or each other.":
    "The total printed on the past paper does not match the marks in this plan, or two printed totals disagree.",
  "Verify the owner or basis of this printed total.":
    "Check which section or question this printed total belongs to, and whether it counts all questions or only required ones.",
  "Verify a proposed total inconsistent with the source observations.":
    "Check this printed total against the past paper — it did not match what was read from the document.",
  "Verify the basis of the printed total.":
    "Check whether this printed total counts all questions or only the questions students must answer.",
  "Confirm the answering policy.":
    "Confirm whether students must answer all questions or choose a subset in this section.",
  "Verify subgroup structure introduced or modified after the paper was read.":
    "Check the sub-parts of this question against the past paper.",
  "Verify subgroup printed total removed or modified after the paper was read.":
    "Check the printed mark total for this question group against the past paper.",
  "Verify examination structure modified after the paper was read.":
    "Check the exam structure against the past paper.",
  "Aggregate marks exceed the supported range.":
    "The total marks exceed the maximum supported value.",
};

/**
 * Translates internal or legacy technical finding descriptions into clear educator-facing wording
 * without modifying the persisted candidate message or finding identity key.
 */
export function describeBlueprintFinding(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  const promotedSuffix = " (Promoted to candidate after post-conversion structural modification.)";
  const hasPromotedSuffix = trimmed.endsWith(promotedSuffix);
  const core = hasPromotedSuffix ? trimmed.slice(0, -promotedSuffix.length).trim() : trimmed;

  const exact = EXACT_MESSAGE_REWRITES[core];
  let friendly = exact ?? core;

  const excludedMatch =
    /^Excluded (\d+) (.+?) evidence entries\. Review the original source\.$/i.exec(friendly);
  if (excludedMatch) {
    const count = Number(excludedMatch[1]);
    friendly =
      count === 1
        ? "1 part of the past paper could not be read automatically. Check the original paper to make sure nothing was missed."
        : `${count} parts of the past paper could not be read automatically. Check the original paper to make sure nothing was missed.`;
  }

  return hasPromotedSuffix
    ? `${friendly} (Review against the full past paper — the structure changed after reading.)`
    : friendly;
}
