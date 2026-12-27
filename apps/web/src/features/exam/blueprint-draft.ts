import {
  ExamBlueprintSchema,
  calculateExamBlueprintCandidateMarks,
  calculateExamBlueprintMarks,
  formatMarkUnits,
  parseMarkUnits,
  type AssessmentPresentationProfile,
  type CognitiveLevel,
  type DifficultyLevel,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateMarksInput,
  type ExamBlueprintCandidateMarksSummary,
  type ExamBlueprintCandidateNodeMarksSummary,
  type ExamBlueprintCandidateSectionMarksSummary,
  type ExamBlueprintReviewDecision,
  type ExamBlueprintReviewDecisionInput,
  type ExamBlueprintReviewDecisionStatus,
  type ExamBlueprintWorkingDraft,
  type ExamMarksSummary,
  type MarkUnits,
  type SourceReference,
  type StatedTotalCheck,
  type ExamMarkReview,
  evaluateExamBlueprintTotals,
} from "@paperforge/shared";

/**
 * Ephemeral frontend working-draft representation keeping raw unparsed numeric/text inputs
 * separate from canonical `@paperforge/shared` `ExamBlueprintCandidate` and `ExamBlueprint`
 * models while preserving stable entity UUID v4 identifiers across edits and reordering.
 */
export interface DraftLeafSlot {
  readonly id: string;
  readonly kind: "question";
  readonly rawMarks: string;
  readonly cognitiveLevel?: CognitiveLevel;
  readonly difficulty?: DifficultyLevel;
  readonly guidance: string;
}

export interface DraftSubGroupSlot {
  readonly id: string;
  readonly kind: "group";
  readonly guidance: string;
  readonly children: readonly DraftLeafSlot[];
}

export type DraftSubItem = DraftLeafSlot | DraftSubGroupSlot;

export interface DraftGroupSlot {
  readonly id: string;
  readonly kind: "group";
  readonly guidance: string;
  readonly children: readonly DraftSubItem[];
}

export type DraftItem = DraftLeafSlot | DraftGroupSlot;

export type DraftAnsweringPolicyMode = "unset" | "all" | "choose";

export interface DraftSection {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly policyMode: DraftAnsweringPolicyMode;
  readonly rawRequiredCount: string;
  readonly targetDifficulty?: DifficultyLevel;
  readonly items: readonly DraftItem[];
}

export interface BlueprintWorkingDraft {
  readonly id: string;
  readonly title: string;
  readonly presentationProfile?: AssessmentPresentationProfile;
  readonly targetDifficulty?: DifficultyLevel;
  readonly structuralSourceReferences: readonly SourceReference[];
  readonly sections: readonly DraftSection[];
}

export interface EntityLabelInfo {
  readonly shortLabel: string;
  readonly fullLabel: string;
}

export type LeafMarkParseState =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "valid"; readonly units: MarkUnits };

export type ChoiceCountParseState =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "valid"; readonly count: number };

export interface DraftValidationIssue {
  readonly id: string;
  readonly code:
    | "MISSING_TITLE"
    | "EMPTY_BLUEPRINT"
    | "MISSING_SECTION_TITLE"
    | "EMPTY_SECTION"
    | "EMPTY_GROUP"
    | "MISSING_MARKS"
    | "INVALID_MARKS"
    | "MISSING_POLICY"
    | "INVALID_CHOICE_RULE"
    | "UNEQUAL_OPTIONAL_MARKS"
    | "MARKS_OVERFLOW"
    | "SCHEMA_ERROR";
  readonly message: string;
}

export interface DraftCounts {
  readonly leaves: number;
}

export type EvaluatedSectionPolicy =
  | {
      readonly status: "valid";
      readonly mode: "all";
      readonly issues: readonly [];
    }
  | {
      readonly status: "valid";
      readonly mode: "choose";
      readonly requiredCount: number;
      readonly itemCount: number;
      readonly issues: readonly [];
    }
  | {
      readonly status: "unresolved";
      readonly mode: "unset" | "choose";
      readonly issues: readonly DraftValidationIssue[];
    };

export interface WorkingDraftEvaluation {
  readonly marks: ExamBlueprintCandidateMarksSummary;
  readonly marksByNodeId: ReadonlyMap<string, ExamBlueprintCandidateNodeMarksSummary>;
  readonly marksBySectionId: ReadonlyMap<string, ExamBlueprintCandidateSectionMarksSummary>;
  readonly sectionPoliciesById: ReadonlyMap<string, EvaluatedSectionPolicy>;
  readonly labelsById: ReadonlyMap<string, EntityLabelInfo>;
  readonly leafMarkStates: ReadonlyMap<string, LeafMarkParseState>;
  readonly choiceCountStates: ReadonlyMap<string, ChoiceCountParseState>;
  readonly draftIssues: readonly DraftValidationIssue[];
  readonly statedTotalChecksByOwnerId: ReadonlyMap<string, readonly StatedTotalCheck[]>;
  readonly markReviews: ReadonlyMap<string, ExamMarkReview>;
  readonly validatedBlueprint?: ExamBlueprint;
  readonly canonicalMarks?: ExamMarksSummary;
  readonly isStructurallyValid: boolean;
  readonly counts: DraftCounts;
}

export const COGNITIVE_LEVEL_OPTIONS: readonly {
  readonly value: CognitiveLevel;
  readonly label: string;
}[] = [
  { value: "remember", label: "Remember" },
  { value: "understand", label: "Understand" },
  { value: "apply", label: "Apply" },
  { value: "analyze", label: "Analyze" },
  { value: "evaluate", label: "Evaluate" },
  { value: "create", label: "Create" },
];

export const DIFFICULTY_LEVEL_OPTIONS: readonly {
  readonly value: DifficultyLevel;
  readonly label: string;
}[] = [
  { value: "easy", label: "Easy" },
  { value: "medium", label: "Medium" },
  { value: "hard", label: "Hard" },
];

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function createEntityId(): string {
  return globalThis.crypto.randomUUID();
}

export function normalizeId(id: string): string {
  return id.toLowerCase();
}

export function parseDraftLeafMarks(rawMarks: string): LeafMarkParseState {
  const trimmed = rawMarks.trim();
  if (trimmed.length === 0) {
    return { kind: "missing" };
  }
  const units = parseMarkUnits(trimmed);
  if (units === null) {
    return { kind: "invalid" };
  }
  return { kind: "valid", units };
}

export function parseDraftChoiceCount(rawRequiredCount: string): ChoiceCountParseState {
  const trimmed = rawRequiredCount.trim();
  if (trimmed.length === 0) {
    return { kind: "missing" };
  }
  if (!POSITIVE_INTEGER_PATTERN.test(trimmed)) {
    return { kind: "invalid" };
  }
  const count = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(count) || count < 1) {
    return { kind: "invalid" };
  }
  return { kind: "valid", count };
}

export function formatAlphaLower(indexZeroBased: number): string {
  let n = indexZeroBased;
  let out = "";
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

const ROMAN_NUMERALS: readonly (readonly [number, string])[] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

export function formatRomanLower(indexOneBased: number): string {
  if (indexOneBased < 1 || indexOneBased > 3999) {
    return String(indexOneBased);
  }
  let remaining = indexOneBased;
  let out = "";
  for (const [value, symbol] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      out += symbol;
      remaining -= value;
    }
  }
  return out;
}

export function computeDerivedLabels(
  root: Pick<BlueprintWorkingDraft | ExamBlueprintCandidate, "id" | "title"> & {
    readonly sections: ReadonlyArray<{
      readonly id: string;
      readonly title?: string;
      readonly items: ReadonlyArray<
        | { readonly id: string; readonly kind: "question" }
        | {
            readonly id: string;
            readonly kind: "group";
            readonly children: ReadonlyArray<
              | { readonly id: string; readonly kind: "question" }
              | {
                  readonly id: string;
                  readonly kind: "group";
                  readonly children: ReadonlyArray<{
                    readonly id: string;
                    readonly kind: "question";
                  }>;
                }
            >;
          }
      >;
    }>;
  },
): Map<string, EntityLabelInfo> {
  const labels = new Map<string, EntityLabelInfo>();
  const trimmedPaperTitle = root.title?.trim();
  labels.set(normalizeId(root.id), {
    shortLabel: "Paper",
    fullLabel: trimmedPaperTitle ? `Paper · ${trimmedPaperTitle}` : "Examination paper",
  });

  let questionNumber = 0;

  for (let sectionIndex = 0; sectionIndex < root.sections.length; sectionIndex += 1) {
    const section = root.sections[sectionIndex]!;
    const fallbackTitle = `Section ${sectionIndex + 1}`;
    const sectionTitle = section.title?.trim() || fallbackTitle;
    const letter = formatAlphaLower(sectionIndex);
    const ownLabel = new RegExp(
      `^section\\s*(?:${letter}|${sectionIndex + 1})(?![\\p{L}\\p{N}])`,
      "iu",
    );
    labels.set(normalizeId(section.id), {
      shortLabel: sectionTitle,
      fullLabel: ownLabel.test(sectionTitle) ? sectionTitle : `${fallbackTitle} · ${sectionTitle}`,
    });

    for (const item of section.items) {
      questionNumber += 1;
      const qLabel = `Q${questionNumber}`;
      if (item.kind === "question") {
        labels.set(normalizeId(item.id), {
          shortLabel: qLabel,
          fullLabel: `${sectionTitle} · ${qLabel}`,
        });
        continue;
      }

      labels.set(normalizeId(item.id), {
        shortLabel: qLabel,
        fullLabel: `${sectionTitle} · ${qLabel} (group)`,
      });

      for (let childIndex = 0; childIndex < item.children.length; childIndex += 1) {
        const child = item.children[childIndex]!;
        const subLetter = formatAlphaLower(childIndex);
        const subLabel = `${qLabel}(${subLetter})`;
        if (child.kind === "question") {
          labels.set(normalizeId(child.id), {
            shortLabel: subLabel,
            fullLabel: `${sectionTitle} · ${subLabel}`,
          });
          continue;
        }

        labels.set(normalizeId(child.id), {
          shortLabel: subLabel,
          fullLabel: `${sectionTitle} · ${subLabel} (subgroup)`,
        });

        for (let leafIndex = 0; leafIndex < child.children.length; leafIndex += 1) {
          const leaf = child.children[leafIndex]!;
          const roman = formatRomanLower(leafIndex + 1);
          const leafLabel = `${subLabel}(${roman})`;
          labels.set(normalizeId(leaf.id), {
            shortLabel: leafLabel,
            fullLabel: `${sectionTitle} · ${leafLabel}`,
          });
        }
      }
    }
  }

  return labels;
}

function toOptionalTrimmed(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function leafToBlueprintInput(
  leaf: DraftLeafSlot,
  leafMarkStates: ReadonlyMap<string, LeafMarkParseState>,
): Record<string, unknown> {
  const markState = leafMarkStates.get(normalizeId(leaf.id));
  const guidance = toOptionalTrimmed(leaf.guidance);
  return {
    id: leaf.id,
    kind: "question",
    ...(markState?.kind === "valid" ? { marksHundredths: markState.units } : {}),
    ...(leaf.cognitiveLevel !== undefined ? { cognitiveLevel: leaf.cognitiveLevel } : {}),
    ...(leaf.difficulty !== undefined ? { difficulty: leaf.difficulty } : {}),
    ...(guidance !== undefined ? { guidance } : {}),
  };
}

function subItemToBlueprintInput(
  item: DraftSubItem,
  leafMarkStates: ReadonlyMap<string, LeafMarkParseState>,
): Record<string, unknown> {
  if (item.kind === "question") {
    return leafToBlueprintInput(item, leafMarkStates);
  }
  const guidance = toOptionalTrimmed(item.guidance);
  return {
    id: item.id,
    kind: "group",
    ...(guidance !== undefined ? { guidance } : {}),
    children: item.children.map((child) => leafToBlueprintInput(child, leafMarkStates)),
  };
}

function itemToBlueprintInput(
  item: DraftItem,
  leafMarkStates: ReadonlyMap<string, LeafMarkParseState>,
): Record<string, unknown> {
  if (item.kind === "question") {
    return leafToBlueprintInput(item, leafMarkStates);
  }
  const guidance = toOptionalTrimmed(item.guidance);
  return {
    id: item.id,
    kind: "group",
    ...(guidance !== undefined ? { guidance } : {}),
    children: item.children.map((child) => subItemToBlueprintInput(child, leafMarkStates)),
  };
}

function buildMarksInput(
  draft: BlueprintWorkingDraft,
  leafMarkStates: ReadonlyMap<string, LeafMarkParseState>,
  choiceCountStates: ReadonlyMap<string, ChoiceCountParseState>,
): ExamBlueprintCandidateMarksInput {
  const mapLeaf = (leaf: DraftLeafSlot) => {
    const state = leafMarkStates.get(normalizeId(leaf.id));
    return {
      id: leaf.id,
      kind: "question" as const,
      ...(state?.kind === "valid" ? { marksHundredths: state.units } : {}),
    };
  };

  return {
    sections: draft.sections.map((section) => {
      const choiceState = choiceCountStates.get(normalizeId(section.id));
      const answeringPolicy =
        section.policyMode === "all"
          ? ({ mode: "all" } as const)
          : section.policyMode === "choose"
            ? ({
                mode: "choose",
                ...(choiceState?.kind === "valid" ? { requiredCount: choiceState.count } : {}),
              } as const)
            : undefined;
      return {
        id: section.id,
        ...(answeringPolicy !== undefined ? { answeringPolicy } : {}),
        items: section.items.map((item) =>
          item.kind === "question"
            ? mapLeaf(item)
            : {
                id: item.id,
                kind: "group" as const,
                children: item.children.map((child) =>
                  child.kind === "question"
                    ? mapLeaf(child)
                    : {
                        id: child.id,
                        kind: "group" as const,
                        children: child.children.map(mapLeaf),
                      },
                ),
              },
        ),
      };
    }),
  };
}

export function evaluateWorkingDraft(
  draft: BlueprintWorkingDraft,
  originalCandidate: ExamBlueprintCandidate,
): WorkingDraftEvaluation {
  const leafMarkStates = new Map<string, LeafMarkParseState>();
  const choiceCountStates = new Map<string, ChoiceCountParseState>();
  const labelsById = computeDerivedLabels(draft);

  let leaves = 0;

  for (const section of draft.sections) {
    if (section.policyMode === "choose") {
      choiceCountStates.set(
        normalizeId(section.id),
        parseDraftChoiceCount(section.rawRequiredCount),
      );
    }
    for (const item of section.items) {
      if (item.kind === "question") {
        leaves += 1;
        leafMarkStates.set(normalizeId(item.id), parseDraftLeafMarks(item.rawMarks));
        continue;
      }
      for (const child of item.children) {
        if (child.kind === "question") {
          leaves += 1;
          leafMarkStates.set(normalizeId(child.id), parseDraftLeafMarks(child.rawMarks));
          continue;
        }
        for (const leaf of child.children) {
          leaves += 1;
          leafMarkStates.set(normalizeId(leaf.id), parseDraftLeafMarks(leaf.rawMarks));
        }
      }
    }
  }

  const marksInput = buildMarksInput(draft, leafMarkStates, choiceCountStates);
  const marks = calculateExamBlueprintCandidateMarks(marksInput);

  const marksByNodeId = new Map<string, ExamBlueprintCandidateNodeMarksSummary>();
  for (const node of marks.nodes) {
    marksByNodeId.set(normalizeId(node.nodeId), node);
  }
  const marksBySectionId = new Map<string, ExamBlueprintCandidateSectionMarksSummary>();
  for (const section of marks.sections) {
    marksBySectionId.set(normalizeId(section.sectionId), section);
  }

  const draftIssues: DraftValidationIssue[] = [];
  const labelFor = (id: string) => labelsById.get(normalizeId(id))?.shortLabel ?? id;

  if (toOptionalTrimmed(draft.title) === undefined) {
    draftIssues.push({
      id: "paper:missing-title",
      code: "MISSING_TITLE",
      message: "Enter an examination title.",
    });
  }

  if (draft.sections.length === 0) {
    draftIssues.push({
      id: "paper:empty",
      code: "EMPTY_BLUEPRINT",
      message: "Add at least one examination section.",
    });
  }

  const { statedTotalChecksByOwnerId, markReviews } = evaluateExamBlueprintTotals(
    originalCandidate,
    marksInput,
    marks,
  );

  const sectionPoliciesById = new Map<string, EvaluatedSectionPolicy>();

  for (const section of draft.sections) {
    const secKey = normalizeId(section.id);
    const secLabel = labelFor(section.id);
    const secMarks = marksBySectionId.get(secKey)!;

    if (toOptionalTrimmed(section.title) === undefined) {
      draftIssues.push({
        id: `${secKey}:missing-title`,
        code: "MISSING_SECTION_TITLE",
        message: `${secLabel} requires a title.`,
      });
    }

    const secRequiredReasons =
      secMarks.required.status === "indeterminate" ? secMarks.required.reasons : [];

    if (section.policyMode === "all") {
      sectionPoliciesById.set(secKey, { status: "valid", mode: "all", issues: [] });
    } else if (section.policyMode === "unset") {
      const missingPolicyIssue: DraftValidationIssue = {
        id: `${secKey}:missing-policy`,
        code: "MISSING_POLICY",
        message: `${secLabel} requires an answering policy (compulsory or choose-N).`,
      };
      draftIssues.push(missingPolicyIssue);
      sectionPoliciesById.set(secKey, {
        status: "unresolved",
        mode: "unset",
        issues: [missingPolicyIssue],
      });
    } else {
      const choiceState = choiceCountStates.get(secKey);
      const sectionPolicyIssues: DraftValidationIssue[] = [];
      if (secRequiredReasons.includes("invalid-choice-count")) {
        const message =
          section.items.length < 2
            ? `${secLabel} needs at least 2 top-level items for a choose-N policy (or switch to compulsory).`
            : !choiceState || choiceState.kind !== "valid"
              ? `${secLabel} requires ${section.items.length === 2 ? "1" : `a whole number between 1 and ${section.items.length - 1}`} for choose-N.`
              : `${secLabel} cannot require ${choiceState.count} of ${section.items.length} items (${section.items.length === 2 ? "choose 1" : `choose between 1 and ${section.items.length - 1}`}, or switch to compulsory).`;
        sectionPolicyIssues.push({
          id: `${secKey}:invalid-choice`,
          code: "INVALID_CHOICE_RULE",
          message,
        });
      }

      if (secRequiredReasons.includes("unequal-optional-marks")) {
        sectionPolicyIssues.push({
          id: `${secKey}:unequal-optional`,
          code: "UNEQUAL_OPTIONAL_MARKS",
          message: `All top-level items in ${secLabel} must have equal total marks under a choose-N policy.`,
        });
      }

      draftIssues.push(...sectionPolicyIssues);
      if (sectionPolicyIssues.length > 0 || choiceState?.kind !== "valid") {
        sectionPoliciesById.set(secKey, {
          status: "unresolved",
          mode: "choose",
          issues: sectionPolicyIssues,
        });
      } else {
        sectionPoliciesById.set(secKey, {
          status: "valid",
          mode: "choose",
          requiredCount: choiceState.count,
          itemCount: section.items.length,
          issues: [],
        });
      }
    }

    if (section.items.length === 0) {
      draftIssues.push({
        id: `${secKey}:empty`,
        code: "EMPTY_SECTION",
        message: `${secLabel} must contain at least one question or question group.`,
      });
    }

    const checkLeaf = (leaf: DraftLeafSlot) => {
      const leafKey = normalizeId(leaf.id);
      const leafLabel = labelFor(leaf.id);
      const state = leafMarkStates.get(leafKey);
      if (state?.kind === "missing") {
        draftIssues.push({
          id: `${leafKey}:missing-marks`,
          code: "MISSING_MARKS",
          message: `${leafLabel} is missing a mark allocation.`,
        });
      } else if (state?.kind === "invalid") {
        draftIssues.push({
          id: `${leafKey}:invalid-marks`,
          code: "INVALID_MARKS",
          message: `${leafLabel} has invalid marks ("${leaf.rawMarks.trim()}"). Enter a positive value with up to 2 decimal places.`,
        });
      }
    };

    const checkGroup = (group: DraftGroupSlot | DraftSubGroupSlot) => {
      const groupKey = normalizeId(group.id);
      const groupLabel = labelFor(group.id);
      const groupMarks = marksByNodeId.get(groupKey)!;
      if (group.children.length === 0) {
        draftIssues.push({
          id: `${groupKey}:empty-group`,
          code: "EMPTY_GROUP",
          message: `${groupLabel} must contain at least one subquestion.`,
        });
      }
      if (
        groupMarks.marks.status === "indeterminate" &&
        groupMarks.marks.reasons.includes("overflow")
      ) {
        draftIssues.push({
          id: `${groupKey}:overflow`,
          code: "MARKS_OVERFLOW",
          message: `${groupLabel} subtotal exceeds the supported maximum mark value.`,
        });
      }
    };

    for (const item of section.items) {
      if (item.kind === "question") {
        checkLeaf(item);
        continue;
      }
      checkGroup(item);
      for (const child of item.children) {
        if (child.kind === "question") {
          checkLeaf(child);
          continue;
        }
        checkGroup(child);
        for (const leaf of child.children) {
          checkLeaf(leaf);
        }
      }
    }

    if (
      (secMarks.offered.status === "indeterminate" &&
        secMarks.offered.reasons.includes("overflow")) ||
      (secMarks.required.status === "indeterminate" &&
        secMarks.required.reasons.includes("overflow"))
    ) {
      draftIssues.push({
        id: `${secKey}:overflow`,
        code: "MARKS_OVERFLOW",
        message: `${secLabel} total exceeds the supported maximum mark value.`,
      });
    }
  }

  if (
    (marks.offered.status === "indeterminate" && marks.offered.reasons.includes("overflow")) ||
    (marks.required.status === "indeterminate" && marks.required.reasons.includes("overflow"))
  ) {
    draftIssues.push({
      id: "paper:overflow",
      code: "MARKS_OVERFLOW",
      message: `Paper totals exceed the maximum supported value (${formatMarkUnits(Number(MAX_SAFE_INTEGER_BIGINT))} marks).`,
    });
  }

  const candidateBlueprintInput = {
    id: draft.id,
    title: toOptionalTrimmed(draft.title),
    ...(draft.presentationProfile !== undefined
      ? { presentationProfile: draft.presentationProfile }
      : {}),
    ...(draft.targetDifficulty !== undefined ? { targetDifficulty: draft.targetDifficulty } : {}),
    structuralSourceReferences: draft.structuralSourceReferences.map((ref) => ({ ...ref })),
    sections: draft.sections.map((section) => {
      const instructions = toOptionalTrimmed(section.instructions);
      const choiceState = choiceCountStates.get(normalizeId(section.id));
      const answeringPolicy =
        section.policyMode === "all"
          ? { mode: "all" }
          : section.policyMode === "choose" && choiceState?.kind === "valid"
            ? { mode: "choose", requiredCount: choiceState.count }
            : undefined;
      return {
        id: section.id,
        title: toOptionalTrimmed(section.title),
        ...(instructions !== undefined ? { instructions } : {}),
        ...(answeringPolicy !== undefined ? { answeringPolicy } : {}),
        ...(section.targetDifficulty !== undefined
          ? { targetDifficulty: section.targetDifficulty }
          : {}),
        items: section.items.map((item) => itemToBlueprintInput(item, leafMarkStates)),
      };
    }),
  };

  const parsedBlueprint = ExamBlueprintSchema.safeParse(candidateBlueprintInput);
  let validatedBlueprint: ExamBlueprint | undefined;
  let canonicalMarks: ExamMarksSummary | undefined;

  if (parsedBlueprint.success && draftIssues.length === 0) {
    validatedBlueprint = parsedBlueprint.data;
    canonicalMarks = calculateExamBlueprintMarks(parsedBlueprint.data);
  } else if (!parsedBlueprint.success && draftIssues.length === 0) {
    for (let i = 0; i < parsedBlueprint.error.issues.length; i += 1) {
      const issue = parsedBlueprint.error.issues[i]!;
      draftIssues.push({
        id: `schema:${i}`,
        code: "SCHEMA_ERROR",
        message: issue.message,
      });
    }
  }

  return {
    marks,
    marksByNodeId,
    marksBySectionId,
    sectionPoliciesById,
    labelsById,
    leafMarkStates,
    choiceCountStates,
    draftIssues,
    statedTotalChecksByOwnerId,
    markReviews,
    ...(validatedBlueprint !== undefined ? { validatedBlueprint } : {}),
    ...(canonicalMarks !== undefined ? { canonicalMarks } : {}),
    isStructurallyValid: validatedBlueprint !== undefined,
    counts: {
      leaves,
    },
  };
}

// --- Immutable working-draft tree mutations ---

function moveInArray<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || target < 0 || index >= items.length || target >= items.length) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved!);
  return next;
}

export function createEmptyLeaf(rawMarks = ""): DraftLeafSlot {
  return {
    id: createEntityId(),
    kind: "question",
    rawMarks,
    guidance: "",
  };
}

export function createEmptySection(indexOneBased: number): DraftSection {
  return {
    id: createEntityId(),
    title: `Section ${formatAlphaLower(indexOneBased - 1).toUpperCase()}`,
    instructions: "",
    policyMode: "all",
    rawRequiredCount: "",
    items: [createEmptyLeaf()],
  };
}

export function updateDraftSection(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  updater: (section: DraftSection) => DraftSection,
): BlueprintWorkingDraft {
  const key = normalizeId(sectionId);
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      normalizeId(section.id) === key ? updater(section) : section,
    ),
  };
}

export function moveDraftSection(
  draft: BlueprintWorkingDraft,
  sectionIndex: number,
  delta: -1 | 1,
): BlueprintWorkingDraft {
  return {
    ...draft,
    sections: moveInArray(draft.sections, sectionIndex, delta),
  };
}

export function removeDraftSection(
  draft: BlueprintWorkingDraft,
  sectionId: string,
): BlueprintWorkingDraft {
  const key = normalizeId(sectionId);
  return {
    ...draft,
    sections: draft.sections.filter((section) => normalizeId(section.id) !== key),
  };
}

export function addDraftSection(draft: BlueprintWorkingDraft): BlueprintWorkingDraft {
  return {
    ...draft,
    sections: [...draft.sections, createEmptySection(draft.sections.length + 1)],
  };
}

export function moveDraftSectionItem(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  itemIndex: number,
  delta: -1 | 1,
): BlueprintWorkingDraft {
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: moveInArray(section.items, itemIndex, delta),
  }));
}

export function moveDraftGroupChild(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  groupId: string,
  childIndex: number,
  delta: -1 | 1,
): BlueprintWorkingDraft {
  const gKey = normalizeId(groupId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.kind !== "group") return item;
      if (normalizeId(item.id) === gKey) {
        return { ...item, children: moveInArray(item.children, childIndex, delta) };
      }
      return {
        ...item,
        children: item.children.map((child) =>
          child.kind === "group" && normalizeId(child.id) === gKey
            ? { ...child, children: moveInArray(child.children, childIndex, delta) }
            : child,
        ),
      };
    }),
  }));
}

export function removeDraftNode(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  nodeId: string,
): BlueprintWorkingDraft {
  const nKey = normalizeId(nodeId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items
      .filter((item) => normalizeId(item.id) !== nKey)
      .map((item) => {
        if (item.kind !== "group") return item;
        return {
          ...item,
          children: item.children
            .filter((child) => normalizeId(child.id) !== nKey)
            .map((child) =>
              child.kind === "group"
                ? {
                    ...child,
                    children: child.children.filter((leaf) => normalizeId(leaf.id) !== nKey),
                  }
                : child,
            ),
        };
      }),
  }));
}

export function updateDraftLeaf(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  leafId: string,
  updater: (leaf: DraftLeafSlot) => DraftLeafSlot,
): BlueprintWorkingDraft {
  const lKey = normalizeId(leafId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.kind === "question") {
        return normalizeId(item.id) === lKey ? updater(item) : item;
      }
      return {
        ...item,
        children: item.children.map((child) => {
          if (child.kind === "question") {
            return normalizeId(child.id) === lKey ? updater(child) : child;
          }
          return {
            ...child,
            children: child.children.map((leaf) =>
              normalizeId(leaf.id) === lKey ? updater(leaf) : leaf,
            ),
          };
        }),
      };
    }),
  }));
}

export function updateDraftGroupGuidance(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  groupId: string,
  guidance: string,
): BlueprintWorkingDraft {
  const gKey = normalizeId(groupId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.kind !== "group") return item;
      if (normalizeId(item.id) === gKey) {
        return { ...item, guidance };
      }
      return {
        ...item,
        children: item.children.map((child) =>
          child.kind === "group" && normalizeId(child.id) === gKey ? { ...child, guidance } : child,
        ),
      };
    }),
  }));
}

export function addChildToDraftGroup(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  groupId: string,
): BlueprintWorkingDraft {
  const gKey = normalizeId(groupId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.kind !== "group") return item;
      if (normalizeId(item.id) === gKey) {
        return { ...item, children: [...item.children, createEmptyLeaf()] };
      }
      return {
        ...item,
        children: item.children.map((child) =>
          child.kind === "group" && normalizeId(child.id) === gKey
            ? { ...child, children: [...child.children, createEmptyLeaf()] }
            : child,
        ),
      };
    }),
  }));
}

/**
 * Splits a depth-1 or depth-2 leaf into a group while preserving the parent's UUID (so any
 * extraction findings targeting that slot stay attached) and carrying its existing raw marks into
 * the first new subquestion. Depth-3 leaves cannot be split (`EXAM-INV-03`).
 */
export function splitDraftLeafIntoGroup(
  draft: BlueprintWorkingDraft,
  sectionId: string,
  leafId: string,
): BlueprintWorkingDraft {
  const lKey = normalizeId(leafId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.kind === "question" && normalizeId(item.id) === lKey) {
        return {
          id: item.id,
          kind: "group",
          guidance: item.guidance,
          children: [
            {
              id: createEntityId(),
              kind: "question",
              rawMarks: item.rawMarks,
              ...(item.cognitiveLevel !== undefined ? { cognitiveLevel: item.cognitiveLevel } : {}),
              ...(item.difficulty !== undefined ? { difficulty: item.difficulty } : {}),
              guidance: "",
            },
            createEmptyLeaf(),
          ],
        };
      }
      if (item.kind !== "group") return item;
      return {
        ...item,
        children: item.children.map((child) => {
          if (child.kind === "question" && normalizeId(child.id) === lKey) {
            return {
              id: child.id,
              kind: "group",
              guidance: child.guidance,
              children: [
                {
                  id: createEntityId(),
                  kind: "question",
                  rawMarks: child.rawMarks,
                  ...(child.cognitiveLevel !== undefined
                    ? { cognitiveLevel: child.cognitiveLevel }
                    : {}),
                  ...(child.difficulty !== undefined ? { difficulty: child.difficulty } : {}),
                  guidance: "",
                },
                createEmptyLeaf(),
              ],
            };
          }
          return child;
        }),
      };
    }),
  }));
}

// --- Durable draft serialization, hydration, and review-decision helpers (PF-06.4A) ---

export interface LocalReviewDecision {
  readonly findingKey: string;
  readonly status: ExamBlueprintReviewDecisionStatus;
  readonly note: string;
  readonly contextFingerprint: string;
  readonly decidedAt?: string;
}

export function serializeWorkingDraftForSave(
  draft: BlueprintWorkingDraft,
): ExamBlueprintWorkingDraft {
  return {
    id: draft.id,
    title: draft.title,
    ...(draft.presentationProfile !== undefined
      ? { presentationProfile: structuredClone(draft.presentationProfile) }
      : {}),
    ...(draft.targetDifficulty !== undefined ? { targetDifficulty: draft.targetDifficulty } : {}),
    structuralSourceReferences: draft.structuralSourceReferences.map((ref) => ({ ...ref })),
    sections: draft.sections.map((section) => ({
      id: section.id,
      title: section.title,
      instructions: section.instructions,
      policyMode: section.policyMode,
      rawRequiredCount: section.rawRequiredCount,
      ...(section.targetDifficulty !== undefined
        ? { targetDifficulty: section.targetDifficulty }
        : {}),
      items: section.items.map((item) => {
        if (item.kind === "question") {
          return {
            id: item.id,
            kind: "question",
            rawMarks: item.rawMarks,
            ...(item.cognitiveLevel !== undefined ? { cognitiveLevel: item.cognitiveLevel } : {}),
            ...(item.difficulty !== undefined ? { difficulty: item.difficulty } : {}),
            guidance: item.guidance,
          };
        }
        return {
          id: item.id,
          kind: "group",
          guidance: item.guidance,
          children: item.children.map((child) => {
            if (child.kind === "question") {
              return {
                id: child.id,
                kind: "question",
                rawMarks: child.rawMarks,
                ...(child.cognitiveLevel !== undefined
                  ? { cognitiveLevel: child.cognitiveLevel }
                  : {}),
                ...(child.difficulty !== undefined ? { difficulty: child.difficulty } : {}),
                guidance: child.guidance,
              };
            }
            return {
              id: child.id,
              kind: "group",
              guidance: child.guidance,
              children: child.children.map((leaf) => ({
                id: leaf.id,
                kind: "question",
                rawMarks: leaf.rawMarks,
                ...(leaf.cognitiveLevel !== undefined
                  ? { cognitiveLevel: leaf.cognitiveLevel }
                  : {}),
                ...(leaf.difficulty !== undefined ? { difficulty: leaf.difficulty } : {}),
                guidance: leaf.guidance,
              })),
            };
          }),
        };
      }),
    })),
  };
}

export function toLocalReviewDecisionsMap(
  decisions: readonly ExamBlueprintReviewDecision[],
): Map<string, LocalReviewDecision> {
  const map = new Map<string, LocalReviewDecision>();
  for (const decision of decisions) {
    map.set(decision.findingKey, {
      findingKey: decision.findingKey,
      status: decision.status,
      note: decision.note,
      contextFingerprint: decision.contextFingerprint,
      decidedAt: decision.decidedAt,
    });
  }
  return map;
}

export function serializeReviewDecisionsForSave(
  decisions: ReadonlyMap<string, LocalReviewDecision>,
): ExamBlueprintReviewDecisionInput[] {
  return Array.from(decisions.values())
    .map((decision) => ({
      findingKey: decision.findingKey,
      status: decision.status,
      note: decision.note.trim(),
      contextFingerprint: decision.contextFingerprint,
    }))
    .sort((a, b) => a.findingKey.localeCompare(b.findingKey));
}
