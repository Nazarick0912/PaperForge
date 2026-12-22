import {
  EXAM_BLUEPRINT_DRAFT_LIMITS,
  ExamBlueprintSchema,
  calculateExamBlueprintCandidateMarks,
  calculateExamBlueprintMarks,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  formatMarkUnits,
  parseMarkUnits,
  type CognitiveLevel,
  type DifficultyLevel,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateGroupSlot,
  type ExamBlueprintCandidateItem,
  type ExamBlueprintCandidateLeafSlot,
  type ExamBlueprintCandidateMarksIndeterminateReason,
  type ExamBlueprintCandidateMarksInput,
  type ExamBlueprintCandidateMarksSummary,
  type ExamBlueprintCandidateNodeMarksSummary,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintCandidateSectionMarksSummary,
  type ExamBlueprintCandidateSubGroupSlot,
  type ExamBlueprintCandidateSubItem,
  type ExamBlueprintExtractionIssue,
  type ExamBlueprintExtractionIssueCode,
  type ExamBlueprintReviewDecision,
  type ExamBlueprintReviewDecisionInput,
  type ExamBlueprintReviewDecisionStatus,
  type ExamBlueprintWorkingDraft,
  type ExamMarksSummary,
  type MarkUnits,
  type SourceDocument,
  type SourceLocator,
  type SourceReference,
  type SourceSegment,
  type StatedMarkTotal,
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
  readonly statedTotals?: readonly StatedMarkTotal[];
  readonly children: readonly DraftLeafSlot[];
}

export type DraftSubItem = DraftLeafSlot | DraftSubGroupSlot;

export interface DraftGroupSlot {
  readonly id: string;
  readonly kind: "group";
  readonly guidance: string;
  readonly statedTotals?: readonly StatedMarkTotal[];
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
  readonly statedTotals?: readonly StatedMarkTotal[];
  readonly items: readonly DraftItem[];
}

export interface BlueprintWorkingDraft {
  readonly id: string;
  readonly title: string;
  readonly targetDifficulty?: DifficultyLevel;
  readonly structuralSourceReferences: readonly SourceReference[];
  readonly statedTotals?: readonly StatedMarkTotal[];
  readonly sections: readonly DraftSection[];
}

export type EntityKind = "paper" | "section" | "question" | "group" | "subgroup";

export interface EntityLabelInfo {
  readonly id: string;
  readonly kind: EntityKind;
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly depth: 0 | 1 | 2 | 3;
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
  readonly targetId: string;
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

export type StatedTotalComparisonStatus =
  "matches" | "matches-unverified-basis" | "disagrees" | "pending";

export interface StatedTotalCheck {
  readonly total: StatedMarkTotal;
  readonly status: StatedTotalComparisonStatus;
  readonly conflictingDuplicateBasis: boolean;
  readonly detail: string;
}

export interface DraftCounts {
  readonly sections: number;
  readonly topLevelItems: number;
  readonly groups: number;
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
  readonly statedTotalDiscrepancyCount: number;
  readonly validatedBlueprint?: ExamBlueprint;
  readonly canonicalMarks?: ExamMarksSummary;
  readonly isStructurallyValid: boolean;
  readonly isDirty: boolean;
  readonly modifiedEntityIds: ReadonlySet<string>;
  readonly counts: DraftCounts;
}

export interface IssueCodeMetadata {
  readonly label: string;
  readonly explanation: string;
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

export const ISSUE_CODE_METADATA: Record<ExamBlueprintExtractionIssueCode, IssueCodeMetadata> = {
  MISSING_MARKS: {
    label: "Missing marks",
    explanation: "No reliable printed mark allocation was recovered for this graded question.",
  },
  INVALID_MARKS: {
    label: "Invalid marks",
    explanation:
      "The printed mark value was zero, negative, malformed, exceeded 2 decimal places, or overflowed the supported range.",
  },
  UNREADABLE_STRUCTURE: {
    label: "Unreadable or ambiguous structure",
    explanation:
      "Part of the source could not be parsed reliably (such as missing pages, skipped numbering, excluded tables/text, or unclear instructions).",
  },
  TOTAL_MISMATCH: {
    label: "Paper total mismatch",
    explanation:
      "A printed examination-level total disagrees with the derived total from recovered questions or with another printed total.",
  },
  SECTION_TOTAL_MISMATCH: {
    label: "Section total mismatch",
    explanation:
      "A printed section-level total disagrees with the derived marks of items in that section.",
  },
  GROUP_TOTAL_MISMATCH: {
    label: "Question group total mismatch",
    explanation:
      "A printed parent-question or subgroup total disagrees with the sum of its subquestions.",
  },
  UNEQUAL_OPTIONAL_MARKS: {
    label: "Unequal optional marks",
    explanation:
      "Choose-N sections require every top-level optional question to carry the exact same total marks; required marks are indeterminate until equalized.",
  },
  INVALID_CHOICE_RULE: {
    label: "Invalid choice rule",
    explanation:
      "The section answering instruction is contradictory, disagrees with the recovered question count, or violates 1 <= choose N < total items.",
  },
  UNSUPPORTED_OPTIONAL_PATTERN: {
    label: "Unsupported answering pattern",
    explanation:
      "PaperForge currently supports only section-level compulsory ('all') and equal-mark choose-N-of-M rules. Subquestion OR choices, mixed mandatory/optional sets, and cross-section rules must be adjusted manually.",
  },
  DEPTH_LIMIT_EXCEEDED: {
    label: "Nesting depth limit exceeded",
    explanation:
      "Blueprints support at most 3 levels (e.g. 1 → 1(a) → 1(a)(i)). Deeper nesting in the source cannot be imported automatically.",
  },
  EMPTY_SECTION: {
    label: "Empty section",
    explanation:
      "This section contains no recovered questions and cannot be confirmed while empty.",
  },
  EMPTY_GROUP: {
    label: "Empty question group",
    explanation:
      "This group contains no recovered subquestions. Add subquestions or remove the group.",
  },
  OTHER_EXTRACTION_ISSUE: {
    label: "Extraction review note",
    explanation:
      "An informational provenance or total-basis notice recorded during offline extraction that warrants educator verification.",
  },
};

export const INDETERMINATE_REASON_LABELS: Record<
  ExamBlueprintCandidateMarksIndeterminateReason,
  string
> = {
  "empty-blueprint": "No sections",
  "empty-section": "Empty section",
  "empty-group": "Empty group",
  "missing-marks": "Missing leaf marks",
  "invalid-marks": "Invalid leaf marks",
  "missing-policy": "Unset answering policy",
  "invalid-choice-count": "Invalid choose-N count",
  "unequal-optional-marks": "Unequal optional marks",
  overflow: "Exceeds safe mark limit",
};

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function createEntityId(): string {
  return globalThis.crypto.randomUUID();
}

export function normalizeId(id: string): string {
  return id.toLowerCase();
}

export function formatMarksLabel(units: MarkUnits): string {
  const formatted = formatMarkUnits(units);
  return `${formatted} ${units === 100 ? "mark" : "marks"}`;
}

export function formatAssignedHundredths(units: number | null): string {
  if (units === null) {
    return "overflow";
  }
  if (units === 0) {
    return "0";
  }
  return formatMarkUnits(units);
}

export function formatIndeterminateReasons(
  reasons: readonly ExamBlueprintCandidateMarksIndeterminateReason[],
): string {
  return reasons.map((reason) => INDETERMINATE_REASON_LABELS[reason]).join(" · ");
}

export function formatStatedBasis(basis: StatedMarkTotal["basis"]): string {
  switch (basis) {
    case "offered":
      return "offered";
    case "required":
      return "required";
    case "unknown":
      return "basis unspecified";
  }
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
    id: root.id,
    kind: "paper",
    shortLabel: "Paper",
    fullLabel: trimmedPaperTitle ? `Paper · ${trimmedPaperTitle}` : "Examination paper",
    depth: 0,
  });

  let questionNumber = 0;

  for (let sectionIndex = 0; sectionIndex < root.sections.length; sectionIndex += 1) {
    const section = root.sections[sectionIndex]!;
    const fallbackTitle = `Section ${sectionIndex + 1}`;
    const sectionTitle = section.title?.trim() || fallbackTitle;
    labels.set(normalizeId(section.id), {
      id: section.id,
      kind: "section",
      shortLabel: sectionTitle,
      fullLabel: section.title?.trim() ? `${fallbackTitle} · ${sectionTitle}` : fallbackTitle,
      depth: 0,
    });

    for (const item of section.items) {
      questionNumber += 1;
      const qLabel = `Q${questionNumber}`;
      if (item.kind === "question") {
        labels.set(normalizeId(item.id), {
          id: item.id,
          kind: "question",
          shortLabel: qLabel,
          fullLabel: `${sectionTitle} · ${qLabel}`,
          depth: 1,
        });
        continue;
      }

      labels.set(normalizeId(item.id), {
        id: item.id,
        kind: "group",
        shortLabel: qLabel,
        fullLabel: `${sectionTitle} · ${qLabel} (group)`,
        depth: 1,
      });

      for (let childIndex = 0; childIndex < item.children.length; childIndex += 1) {
        const child = item.children[childIndex]!;
        const subLetter = formatAlphaLower(childIndex);
        const subLabel = `${qLabel}(${subLetter})`;
        if (child.kind === "question") {
          labels.set(normalizeId(child.id), {
            id: child.id,
            kind: "question",
            shortLabel: subLabel,
            fullLabel: `${sectionTitle} · ${subLabel}`,
            depth: 2,
          });
          continue;
        }

        labels.set(normalizeId(child.id), {
          id: child.id,
          kind: "subgroup",
          shortLabel: subLabel,
          fullLabel: `${sectionTitle} · ${subLabel} (subgroup)`,
          depth: 2,
        });

        for (let leafIndex = 0; leafIndex < child.children.length; leafIndex += 1) {
          const leaf = child.children[leafIndex]!;
          const roman = formatRomanLower(leafIndex + 1);
          const leafLabel = `${subLabel}(${roman})`;
          labels.set(normalizeId(leaf.id), {
            id: leaf.id,
            kind: "question",
            shortLabel: leafLabel,
            fullLabel: `${sectionTitle} · ${leafLabel}`,
            depth: 3,
          });
        }
      }
    }
  }

  return labels;
}

function toDraftLeaf(leaf: ExamBlueprintCandidateLeafSlot): DraftLeafSlot {
  return {
    id: leaf.id,
    kind: "question",
    rawMarks: leaf.marksHundredths !== undefined ? formatMarkUnits(leaf.marksHundredths) : "",
    ...(leaf.cognitiveLevel !== undefined ? { cognitiveLevel: leaf.cognitiveLevel } : {}),
    ...(leaf.difficulty !== undefined ? { difficulty: leaf.difficulty } : {}),
    guidance: leaf.guidance ?? "",
  };
}

function toDraftSubGroup(group: ExamBlueprintCandidateSubGroupSlot): DraftSubGroupSlot {
  return {
    id: group.id,
    kind: "group",
    guidance: group.guidance ?? "",
    ...(group.statedTotals !== undefined
      ? { statedTotals: group.statedTotals.map((t) => ({ ...t })) }
      : {}),
    children: group.children.map(toDraftLeaf),
  };
}

function toDraftSubItem(item: ExamBlueprintCandidateSubItem): DraftSubItem {
  return item.kind === "question" ? toDraftLeaf(item) : toDraftSubGroup(item);
}

function toDraftGroup(group: ExamBlueprintCandidateGroupSlot): DraftGroupSlot {
  return {
    id: group.id,
    kind: "group",
    guidance: group.guidance ?? "",
    ...(group.statedTotals !== undefined
      ? { statedTotals: group.statedTotals.map((t) => ({ ...t })) }
      : {}),
    children: group.children.map(toDraftSubItem),
  };
}

function toDraftItem(item: ExamBlueprintCandidateItem): DraftItem {
  return item.kind === "question" ? toDraftLeaf(item) : toDraftGroup(item);
}

function toDraftSection(section: ExamBlueprintCandidateSection): DraftSection {
  return {
    id: section.id,
    title: section.title ?? "",
    instructions: section.instructions ?? "",
    policyMode: section.answeringPolicy ? section.answeringPolicy.mode : "unset",
    rawRequiredCount:
      section.answeringPolicy?.mode === "choose"
        ? String(section.answeringPolicy.requiredCount)
        : "",
    ...(section.targetDifficulty !== undefined
      ? { targetDifficulty: section.targetDifficulty }
      : {}),
    ...(section.statedTotals !== undefined
      ? { statedTotals: section.statedTotals.map((t) => ({ ...t })) }
      : {}),
    items: section.items.map(toDraftItem),
  };
}

export function createWorkingDraft(candidate: ExamBlueprintCandidate): BlueprintWorkingDraft {
  return {
    id: candidate.id,
    title: candidate.title ?? "",
    ...(candidate.targetDifficulty !== undefined
      ? { targetDifficulty: candidate.targetDifficulty }
      : {}),
    structuralSourceReferences: candidate.structuralSourceReferences.map((ref) => ({ ...ref })),
    ...(candidate.statedTotals !== undefined
      ? { statedTotals: candidate.statedTotals.map((t) => ({ ...t })) }
      : {}),
    sections: candidate.sections.map(toDraftSection),
  };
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

function buildStatedTotalChecks(
  statedTotals: readonly StatedMarkTotal[] | undefined,
  offered:
    { readonly status: "exact"; readonly marksHundredths: MarkUnits } | { status: "indeterminate" },
  required:
    { readonly status: "exact"; readonly marksHundredths: MarkUnits } | { status: "indeterminate" },
): StatedTotalCheck[] {
  if (!statedTotals || statedTotals.length === 0) {
    return [];
  }

  const valuesByExplicitBasis = new Map<"offered" | "required", Set<bigint>>();
  for (const total of statedTotals) {
    if (total.basis === "unknown") {
      continue;
    }
    const set = valuesByExplicitBasis.get(total.basis) ?? new Set<bigint>();
    set.add(BigInt(total.marksHundredths));
    valuesByExplicitBasis.set(total.basis, set);
  }

  const offeredExact = offered.status === "exact" ? offered.marksHundredths : undefined;
  const requiredExact = required.status === "exact" ? required.marksHundredths : undefined;
  const offeredBig = offeredExact !== undefined ? BigInt(offeredExact) : undefined;
  const requiredBig = requiredExact !== undefined ? BigInt(requiredExact) : undefined;

  return statedTotals.map((total) => {
    const printedBig = BigInt(total.marksHundredths);
    const printedText = formatMarkUnits(total.marksHundredths);
    const conflictingDuplicateBasis =
      total.basis !== "unknown" && (valuesByExplicitBasis.get(total.basis)?.size ?? 0) > 1;

    if (total.basis === "unknown") {
      if (
        offeredBig === undefined ||
        requiredBig === undefined ||
        offeredExact === undefined ||
        requiredExact === undefined
      ) {
        return {
          total,
          status: "pending",
          conflictingDuplicateBasis,
          detail: `Printed total (${printedText}, basis unspecified) cannot be fully reconciled while marks are indeterminate.`,
        };
      }
      if (printedBig === offeredBig || printedBig === requiredBig) {
        const matched =
          printedBig === offeredBig && printedBig === requiredBig
            ? "both offered and required"
            : printedBig === offeredBig
              ? "offered"
              : "required";
        return {
          total,
          status: "matches-unverified-basis",
          conflictingDuplicateBasis,
          detail: `Matches current ${matched} total (${printedText}); confirm whether the paper states offered or required marks.`,
        };
      }
      return {
        total,
        status: "disagrees",
        conflictingDuplicateBasis,
        detail: `Printed total (${printedText}) differs from both current offered (${formatMarkUnits(offeredExact)}) and required (${formatMarkUnits(requiredExact)}) totals.`,
      };
    }

    const expectedBig = total.basis === "offered" ? offeredBig : requiredBig;
    const expectedUnits = total.basis === "offered" ? offeredExact : requiredExact;

    if (expectedBig === undefined || expectedUnits === undefined) {
      return {
        total,
        status: conflictingDuplicateBasis ? "disagrees" : "pending",
        conflictingDuplicateBasis,
        detail: conflictingDuplicateBasis
          ? `Multiple conflicting printed ${total.basis} totals appear in the source.`
          : `Printed ${total.basis} total (${printedText}) awaits complete ${total.basis} marks.`,
      };
    }

    if (printedBig === expectedBig && !conflictingDuplicateBasis) {
      return {
        total,
        status: "matches",
        conflictingDuplicateBasis,
        detail: `Matches current ${total.basis} total (${printedText}).`,
      };
    }

    return {
      total,
      status: "disagrees",
      conflictingDuplicateBasis,
      detail: conflictingDuplicateBasis
        ? `Printed ${total.basis} total (${printedText}) conflicts with another printed ${total.basis} total (current: ${formatMarkUnits(expectedUnits)}).`
        : `Printed ${total.basis} total (${printedText}) differs from current ${total.basis} total (${formatMarkUnits(expectedUnits)}).`,
    };
  });
}

function serializeLeafSignature(
  leaf: ExamBlueprintCandidateLeafSlot | DraftLeafSlot,
  markState?: LeafMarkParseState,
): string {
  if ("rawMarks" in leaf) {
    const resolved = markState ?? parseDraftLeafMarks(leaf.rawMarks);
    return JSON.stringify({
      id: normalizeId(leaf.id),
      kind: "question",
      marks:
        resolved.kind === "valid"
          ? resolved.units
          : resolved.kind === "missing"
            ? null
            : `invalid:${leaf.rawMarks.trim()}`,
      cognitiveLevel: leaf.cognitiveLevel ?? null,
      difficulty: leaf.difficulty ?? null,
      guidance: toOptionalTrimmed(leaf.guidance) ?? null,
    });
  }
  return JSON.stringify({
    id: normalizeId(leaf.id),
    kind: "question",
    marks: leaf.marksHundredths ?? null,
    cognitiveLevel: leaf.cognitiveLevel ?? null,
    difficulty: leaf.difficulty ?? null,
    guidance: leaf.guidance?.trim() || null,
  });
}

function collectOriginalEntitySignatures(candidate: ExamBlueprintCandidate): Map<string, string> {
  const map = new Map<string, string>();
  map.set(
    normalizeId(candidate.id),
    JSON.stringify({
      title: candidate.title?.trim() || null,
      targetDifficulty: candidate.targetDifficulty ?? null,
      sectionIds: candidate.sections.map((s) => normalizeId(s.id)),
    }),
  );
  for (const section of candidate.sections) {
    map.set(
      normalizeId(section.id),
      JSON.stringify({
        title: section.title?.trim() || null,
        instructions: section.instructions?.trim() || null,
        policyMode: section.answeringPolicy ? section.answeringPolicy.mode : "unset",
        requiredCount:
          section.answeringPolicy?.mode === "choose" ? section.answeringPolicy.requiredCount : null,
        targetDifficulty: section.targetDifficulty ?? null,
        itemIds: section.items.map((item) => normalizeId(item.id)),
      }),
    );
    for (const item of section.items) {
      if (item.kind === "question") {
        map.set(normalizeId(item.id), serializeLeafSignature(item));
        continue;
      }
      map.set(
        normalizeId(item.id),
        JSON.stringify({
          id: normalizeId(item.id),
          kind: "group",
          guidance: item.guidance?.trim() || null,
          childIds: item.children.map((c) => normalizeId(c.id)),
        }),
      );
      for (const child of item.children) {
        if (child.kind === "question") {
          map.set(normalizeId(child.id), serializeLeafSignature(child));
          continue;
        }
        map.set(
          normalizeId(child.id),
          JSON.stringify({
            id: normalizeId(child.id),
            kind: "group",
            guidance: child.guidance?.trim() || null,
            childIds: child.children.map((c) => normalizeId(c.id)),
          }),
        );
        for (const leaf of child.children) {
          map.set(normalizeId(leaf.id), serializeLeafSignature(leaf));
        }
      }
    }
  }
  return map;
}

function collectDraftEntitySignatures(
  draft: BlueprintWorkingDraft,
  leafMarkStates: ReadonlyMap<string, LeafMarkParseState>,
  choiceCountStates: ReadonlyMap<string, ChoiceCountParseState>,
): Map<string, string> {
  const map = new Map<string, string>();
  map.set(
    normalizeId(draft.id),
    JSON.stringify({
      title: toOptionalTrimmed(draft.title) ?? null,
      targetDifficulty: draft.targetDifficulty ?? null,
      sectionIds: draft.sections.map((s) => normalizeId(s.id)),
    }),
  );
  for (const section of draft.sections) {
    const choiceState = choiceCountStates.get(normalizeId(section.id));
    map.set(
      normalizeId(section.id),
      JSON.stringify({
        title: toOptionalTrimmed(section.title) ?? null,
        instructions: toOptionalTrimmed(section.instructions) ?? null,
        policyMode: section.policyMode,
        requiredCount:
          section.policyMode === "choose"
            ? choiceState?.kind === "valid"
              ? choiceState.count
              : `invalid:${section.rawRequiredCount.trim()}`
            : null,
        targetDifficulty: section.targetDifficulty ?? null,
        itemIds: section.items.map((item) => normalizeId(item.id)),
      }),
    );
    for (const item of section.items) {
      if (item.kind === "question") {
        map.set(
          normalizeId(item.id),
          serializeLeafSignature(item, leafMarkStates.get(normalizeId(item.id))),
        );
        continue;
      }
      map.set(
        normalizeId(item.id),
        JSON.stringify({
          id: normalizeId(item.id),
          kind: "group",
          guidance: toOptionalTrimmed(item.guidance) ?? null,
          childIds: item.children.map((c) => normalizeId(c.id)),
        }),
      );
      for (const child of item.children) {
        if (child.kind === "question") {
          map.set(
            normalizeId(child.id),
            serializeLeafSignature(child, leafMarkStates.get(normalizeId(child.id))),
          );
          continue;
        }
        map.set(
          normalizeId(child.id),
          JSON.stringify({
            id: normalizeId(child.id),
            kind: "group",
            guidance: toOptionalTrimmed(child.guidance) ?? null,
            childIds: child.children.map((c) => normalizeId(c.id)),
          }),
        );
        for (const leaf of child.children) {
          map.set(
            normalizeId(leaf.id),
            serializeLeafSignature(leaf, leafMarkStates.get(normalizeId(leaf.id))),
          );
        }
      }
    }
  }
  return map;
}

export function evaluateWorkingDraft(
  draft: BlueprintWorkingDraft,
  originalCandidate: ExamBlueprintCandidate,
): WorkingDraftEvaluation {
  const leafMarkStates = new Map<string, LeafMarkParseState>();
  const choiceCountStates = new Map<string, ChoiceCountParseState>();
  const labelsById = computeDerivedLabels(draft);

  let topLevelItems = 0;
  let groups = 0;
  let leaves = 0;

  for (const section of draft.sections) {
    if (section.policyMode === "choose") {
      choiceCountStates.set(
        normalizeId(section.id),
        parseDraftChoiceCount(section.rawRequiredCount),
      );
    }
    topLevelItems += section.items.length;
    for (const item of section.items) {
      if (item.kind === "question") {
        leaves += 1;
        leafMarkStates.set(normalizeId(item.id), parseDraftLeafMarks(item.rawMarks));
        continue;
      }
      groups += 1;
      for (const child of item.children) {
        if (child.kind === "question") {
          leaves += 1;
          leafMarkStates.set(normalizeId(child.id), parseDraftLeafMarks(child.rawMarks));
          continue;
        }
        groups += 1;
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
      targetId: draft.id,
      code: "MISSING_TITLE",
      message: "Enter an examination title.",
    });
  }

  if (draft.sections.length === 0) {
    draftIssues.push({
      id: "paper:empty",
      targetId: draft.id,
      code: "EMPTY_BLUEPRINT",
      message: "Add at least one examination section.",
    });
  }

  const statedTotalChecksByOwnerId = new Map<string, readonly StatedTotalCheck[]>();
  const paperChecks = buildStatedTotalChecks(draft.statedTotals, marks.offered, marks.required);
  if (paperChecks.length > 0) {
    statedTotalChecksByOwnerId.set(normalizeId(draft.id), paperChecks);
  }

  const sectionPoliciesById = new Map<string, EvaluatedSectionPolicy>();

  for (const section of draft.sections) {
    const secKey = normalizeId(section.id);
    const secLabel = labelFor(section.id);
    const secMarks = marksBySectionId.get(secKey)!;

    if (toOptionalTrimmed(section.title) === undefined) {
      draftIssues.push({
        id: `${secKey}:missing-title`,
        targetId: section.id,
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
        targetId: section.id,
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
          targetId: section.id,
          code: "INVALID_CHOICE_RULE",
          message,
        });
      }

      if (secRequiredReasons.includes("unequal-optional-marks")) {
        sectionPolicyIssues.push({
          id: `${secKey}:unequal-optional`,
          targetId: section.id,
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
        targetId: section.id,
        code: "EMPTY_SECTION",
        message: `${secLabel} must contain at least one question or question group.`,
      });
    }

    const secChecks = buildStatedTotalChecks(
      section.statedTotals,
      secMarks.offered,
      secMarks.required,
    );
    if (secChecks.length > 0) {
      statedTotalChecksByOwnerId.set(secKey, secChecks);
    }

    const checkLeaf = (leaf: DraftLeafSlot) => {
      const leafKey = normalizeId(leaf.id);
      const leafLabel = labelFor(leaf.id);
      const state = leafMarkStates.get(leafKey);
      if (state?.kind === "missing") {
        draftIssues.push({
          id: `${leafKey}:missing-marks`,
          targetId: leaf.id,
          code: "MISSING_MARKS",
          message: `${leafLabel} is missing a mark allocation.`,
        });
      } else if (state?.kind === "invalid") {
        draftIssues.push({
          id: `${leafKey}:invalid-marks`,
          targetId: leaf.id,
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
          targetId: group.id,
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
          targetId: group.id,
          code: "MARKS_OVERFLOW",
          message: `${groupLabel} subtotal exceeds the supported maximum mark value.`,
        });
      }
      const groupChecks = buildStatedTotalChecks(
        group.statedTotals,
        groupMarks.marks,
        groupMarks.marks,
      );
      if (groupChecks.length > 0) {
        statedTotalChecksByOwnerId.set(groupKey, groupChecks);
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
        targetId: section.id,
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
      targetId: draft.id,
      code: "MARKS_OVERFLOW",
      message: `Paper totals exceed the maximum supported value (${formatMarkUnits(Number(MAX_SAFE_INTEGER_BIGINT))} marks).`,
    });
  }

  const candidateBlueprintInput = {
    id: draft.id,
    title: toOptionalTrimmed(draft.title),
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
        targetId: draft.id,
        code: "SCHEMA_ERROR",
        message: issue.message,
      });
    }
  }

  const originalSignatures = collectOriginalEntitySignatures(originalCandidate);
  const draftSignatures = collectDraftEntitySignatures(draft, leafMarkStates, choiceCountStates);
  const modifiedEntityIds = new Set<string>();
  let isDirty = originalSignatures.size !== draftSignatures.size;

  for (const [key, value] of draftSignatures) {
    const original = originalSignatures.get(key);
    if (original === undefined || original !== value) {
      modifiedEntityIds.add(key);
      isDirty = true;
    }
  }
  for (const key of originalSignatures.keys()) {
    if (!draftSignatures.has(key)) {
      isDirty = true;
    }
  }

  let statedTotalDiscrepancyCount = 0;
  for (const checks of statedTotalChecksByOwnerId.values()) {
    for (const check of checks) {
      if (check.status === "disagrees") {
        statedTotalDiscrepancyCount += 1;
      }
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
    statedTotalDiscrepancyCount,
    ...(validatedBlueprint !== undefined ? { validatedBlueprint } : {}),
    ...(canonicalMarks !== undefined ? { canonicalMarks } : {}),
    isStructurallyValid: validatedBlueprint !== undefined,
    isDirty,
    modifiedEntityIds,
    counts: {
      sections: draft.sections.length,
      topLevelItems,
      groups,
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

export function createEmptySubGroup(): DraftSubGroupSlot {
  return {
    id: createEntityId(),
    kind: "group",
    guidance: "",
    children: [createEmptyLeaf()],
  };
}

export function createEmptyGroup(): DraftGroupSlot {
  return {
    id: createEntityId(),
    kind: "group",
    guidance: "",
    children: [createEmptyLeaf()],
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
  kind: "question" | "group",
): BlueprintWorkingDraft {
  const gKey = normalizeId(groupId);
  return updateDraftSection(draft, sectionId, (section) => ({
    ...section,
    items: section.items.map((item) => {
      if (item.kind !== "group") return item;
      if (normalizeId(item.id) === gKey) {
        const nextChild: DraftSubItem =
          kind === "question" ? createEmptyLeaf() : createEmptySubGroup();
        return { ...item, children: [...item.children, nextChild] };
      }
      if (kind === "group") {
        // Depth 4 is structurally forbidden (`EXAM-INV-03`).
        return item;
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

// --- Source location formatting ---

export function formatSourceLocator(locator: SourceLocator | undefined): string | undefined {
  switch (locator?.kind) {
    case "pdf-page":
      return `Page ${locator.pageNumber}`;
    case "docx-paragraph":
      return `Paragraph ${locator.paragraphNumber}`;
    case "pptx-slide":
      return `Slide ${locator.slideNumber}`;
    default:
      return undefined;
  }
}

export interface ResolvedSourceReferenceDisplay {
  readonly locationLabel: string;
  readonly segmentIndex?: number;
  readonly segment?: SourceSegment;
  readonly excerptPreview?: string;
}

export function resolveSourceReferenceDisplay(
  reference: SourceReference | undefined,
  source: SourceDocument | undefined,
): ResolvedSourceReferenceDisplay {
  if (!reference) {
    return { locationLabel: "No source location attached" };
  }
  if (!reference.segmentId) {
    return { locationLabel: source ? `${source.fileName} (whole document)` : "Whole document" };
  }
  if (!source || normalizeId(source.id) !== normalizeId(reference.documentId)) {
    return { locationLabel: `Excerpt ${reference.segmentId.slice(0, 8)}…` };
  }
  const targetKey = normalizeId(reference.segmentId);
  const index = source.segments.findIndex((segment) => normalizeId(segment.id) === targetKey);
  if (index === -1) {
    return { locationLabel: `Excerpt ${reference.segmentId.slice(0, 8)}… (not found)` };
  }
  const segment = source.segments[index]!;
  const evidence = source.ingestion?.segmentEvidence[index];
  let locatorText = formatSourceLocator(segment.locator);
  if (!locatorText && evidence) {
    if (evidence.provenance.kind === "pdf") {
      locatorText = `Page ${evidence.provenance.pageNumber}`;
    } else if (evidence.provenance.kind === "pptx") {
      locatorText = `Slide ${evidence.provenance.slideNumber}`;
    } else if (evidence.provenance.paragraphNumber !== undefined) {
      locatorText = `Paragraph ${evidence.provenance.paragraphNumber}`;
    } else {
      locatorText = `Body (${evidence.provenance.elementId})`;
    }
  }
  const segmentNumber = index + 1;
  const locationLabel = locatorText
    ? `${locatorText} · Excerpt ${segmentNumber}`
    : `Excerpt ${segmentNumber}`;
  const trimmed = segment.text.trim();
  const excerptPreview = trimmed.length > 260 ? `${trimmed.slice(0, 260).trimEnd()}…` : trimmed;
  return {
    locationLabel,
    segmentIndex: index,
    segment,
    excerptPreview,
  };
}

// --- Durable draft serialization, hydration, and review-decision helpers (PF-06.4A) ---

export interface LocalReviewDecision {
  readonly findingKey: string;
  readonly status: ExamBlueprintReviewDecisionStatus;
  readonly note: string;
  readonly contextFingerprint: string;
  readonly decidedAt?: string;
}

export type FindingReviewStatusKind =
  | "open-blocking"
  | "outdated-blocking"
  | "resolved-blocking"
  | "unreviewed-warning"
  | "outdated-warning"
  | "reviewed-warning";

export interface EvaluatedFindingReviewState {
  readonly findingKey: string;
  readonly currentFingerprint: string;
  readonly decision?: LocalReviewDecision;
  readonly kind: FindingReviewStatusKind;
  readonly isOutdated: boolean;
}

function collectCandidateStatedTotals(
  candidate: ExamBlueprintCandidate,
): Map<string, readonly StatedMarkTotal[]> {
  const map = new Map<string, readonly StatedMarkTotal[]>();
  if (candidate.statedTotals && candidate.statedTotals.length > 0) {
    map.set(
      normalizeId(candidate.id),
      candidate.statedTotals.map((t) => ({ ...t })),
    );
  }
  for (const section of candidate.sections) {
    if (section.statedTotals && section.statedTotals.length > 0) {
      map.set(
        normalizeId(section.id),
        section.statedTotals.map((t) => ({ ...t })),
      );
    }
    for (const item of section.items) {
      if (item.kind === "group") {
        if (item.statedTotals && item.statedTotals.length > 0) {
          map.set(
            normalizeId(item.id),
            item.statedTotals.map((t) => ({ ...t })),
          );
        }
        for (const child of item.children) {
          if (child.kind === "group" && child.statedTotals && child.statedTotals.length > 0) {
            map.set(
              normalizeId(child.id),
              child.statedTotals.map((t) => ({ ...t })),
            );
          }
        }
      }
    }
  }
  return map;
}

export function hydrateWorkingDraftFromRecord(
  persisted: ExamBlueprintWorkingDraft,
  originalCandidate: ExamBlueprintCandidate,
): BlueprintWorkingDraft {
  const statedTotalsById = collectCandidateStatedTotals(originalCandidate);
  const rootTotals = statedTotalsById.get(normalizeId(persisted.id));

  return {
    id: persisted.id,
    title: persisted.title,
    ...(persisted.targetDifficulty !== undefined
      ? { targetDifficulty: persisted.targetDifficulty }
      : {}),
    structuralSourceReferences: persisted.structuralSourceReferences.map((ref) => ({ ...ref })),
    ...(rootTotals !== undefined ? { statedTotals: rootTotals } : {}),
    sections: persisted.sections.map((section) => {
      const secTotals = statedTotalsById.get(normalizeId(section.id));
      return {
        id: section.id,
        title: section.title,
        instructions: section.instructions,
        policyMode: section.policyMode,
        rawRequiredCount: section.rawRequiredCount,
        ...(section.targetDifficulty !== undefined
          ? { targetDifficulty: section.targetDifficulty }
          : {}),
        ...(secTotals !== undefined ? { statedTotals: secTotals } : {}),
        items: section.items.map((item) => {
          if (item.kind === "question") {
            return { ...item };
          }
          const groupTotals = statedTotalsById.get(normalizeId(item.id));
          return {
            id: item.id,
            kind: "group",
            guidance: item.guidance,
            ...(groupTotals !== undefined ? { statedTotals: groupTotals } : {}),
            children: item.children.map((child) => {
              if (child.kind === "question") {
                return { ...child };
              }
              const subTotals = statedTotalsById.get(normalizeId(child.id));
              return {
                id: child.id,
                kind: "group",
                guidance: child.guidance,
                ...(subTotals !== undefined ? { statedTotals: subTotals } : {}),
                children: child.children.map((leaf) => ({ ...leaf })),
              };
            }),
          };
        }),
      };
    }),
  };
}

export function serializeWorkingDraftForSave(
  draft: BlueprintWorkingDraft,
): ExamBlueprintWorkingDraft {
  return {
    id: draft.id,
    title: draft.title,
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

export function haveUnsavedDraftOrDecisionChanges(
  currentDraft: BlueprintWorkingDraft,
  currentDecisions: ReadonlyMap<string, LocalReviewDecision>,
  savedWorkingDraft: ExamBlueprintWorkingDraft,
  savedDecisions: readonly ExamBlueprintReviewDecision[],
): boolean {
  const currentSerializedDraft = JSON.stringify(serializeWorkingDraftForSave(currentDraft));
  const savedSerializedDraft = JSON.stringify(savedWorkingDraft);
  if (currentSerializedDraft !== savedSerializedDraft) {
    return true;
  }

  const currentSerializedDecisions = JSON.stringify(
    serializeReviewDecisionsForSave(currentDecisions),
  );
  const savedSerializedDecisions = JSON.stringify(
    serializeReviewDecisionsForSave(toLocalReviewDecisionsMap(savedDecisions)),
  );
  return currentSerializedDecisions !== savedSerializedDecisions;
}

export function evaluateLocalFindingReviewState(
  issue: ExamBlueprintExtractionIssue,
  index: number,
  draft: BlueprintWorkingDraft,
  decisions: ReadonlyMap<string, LocalReviewDecision>,
): EvaluatedFindingReviewState {
  const findingKey = computeExamBlueprintFindingKey(issue, index);
  const serializedDraft = serializeWorkingDraftForSave(draft);
  const currentFingerprint = computeExamBlueprintFindingContextFingerprint(
    serializedDraft,
    issue.targetId,
  );
  const decision = decisions.get(findingKey);

  if (issue.severity === "blocking") {
    const hasResolution =
      decision !== undefined &&
      decision.status === "resolved" &&
      decision.note.trim().length >= EXAM_BLUEPRINT_DRAFT_LIMITS.minBlockingResolutionNoteLength;
    if (!hasResolution) {
      return {
        findingKey,
        currentFingerprint,
        ...(decision !== undefined ? { decision } : {}),
        kind: "open-blocking",
        isOutdated: false,
      };
    }
    if (decision.contextFingerprint !== currentFingerprint) {
      return {
        findingKey,
        currentFingerprint,
        decision,
        kind: "outdated-blocking",
        isOutdated: true,
      };
    }
    return {
      findingKey,
      currentFingerprint,
      decision,
      kind: "resolved-blocking",
      isOutdated: false,
    };
  }

  if (!decision) {
    return {
      findingKey,
      currentFingerprint,
      kind: "unreviewed-warning",
      isOutdated: false,
    };
  }
  if (decision.contextFingerprint !== currentFingerprint) {
    return {
      findingKey,
      currentFingerprint,
      decision,
      kind: "outdated-warning",
      isOutdated: true,
    };
  }
  return {
    findingKey,
    currentFingerprint,
    decision,
    kind: "reviewed-warning",
    isOutdated: false,
  };
}
