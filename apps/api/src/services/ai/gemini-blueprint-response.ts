import {
  ExamBlueprintCandidateSchema,
  parseMarkUnits,
  type ExamAnsweringPolicy,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateGroupSlot,
  type ExamBlueprintCandidateItem,
  type ExamBlueprintCandidateLeafSlot,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintCandidateSubGroupSlot,
  type ExamBlueprintCandidateSubItem,
  type ExamBlueprintExtractionIssue,
  type ExamBlueprintExtractionIssueCode,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { z } from "zod";
import { ServiceError } from "../errors.js";
import {
  verifyProviderGroupAssociations,
  type ProviderConvertedSectionMeta,
  type ProviderConvertedSubGroupMeta,
  type ProviderConvertedTopItemMeta,
  type ProviderStatedTotalLink,
} from "./blueprint-associations.js";
import {
  MAX_BLUEPRINT_CANDIDATE_BYTES,
  type MandatorySupplementalDependency,
  type VerifiedSourceAnchor,
  type VerifiedTotalAnchor,
} from "./blueprint-validation.js";
import {
  aliasRecordMatchesExcerpt,
  type AuthoritativeBlueprintPlanRecord,
  type BlueprintEvidenceAliasRecord,
  type BlueprintPromptPlan,
} from "./gemini-blueprint-prompt.js";
import { checkGenerationOutputSize } from "./operation.js";

export const GEMINI_BLUEPRINT_SCHEMA_VERSION = "blueprint-extract-v1" as const;
export const MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES = 64 * 1024;

export const BLUEPRINT_RESPONSE_LIMITS = Object.freeze({
  maxSections: 16,
  maxItemsPerSection: 64,
  maxChildrenPerGroup: 32,
  maxTotalNodes: 256,
  maxStatedTotalsPerOwner: 8,
  maxIssues: 128,
  maxAliasesPerEntity: 16,
  maxTitleChars: 200,
  maxInstructionsChars: 300,
  maxLabelChars: 64,
  maxMarksTextChars: 32,
  maxExcerptChars: 240,
  maxMessageChars: 300,
  maxAliasChars: 16,
} as const);

const AliasSchema = z
  .string()
  .max(BLUEPRINT_RESPONSE_LIMITS.maxAliasChars)
  .regex(/^(?:e|r)[1-9]\d{0,5}$/u);

function trimmedNonEmpty(max: number) {
  return z.string().trim().min(1).max(max);
}

function verbatimNonWhitespace(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);
}

const ProviderStatedTotalSchema = z.strictObject({
  marksText: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxMarksTextChars),
  basis: z.enum(["offered", "required", "unknown"]),
  evidenceAlias: AliasSchema,
  excerpt: verbatimNonWhitespace(BLUEPRINT_RESPONSE_LIMITS.maxExcerptChars),
});

const ProviderAnsweringPolicySchema = z.strictObject({
  mode: z.enum(["all", "choose", "unsupported"]),
  requiredCount: z.number().int().min(1).max(256).nullable(),
  offeredCount: z.number().int().min(1).max(256).nullable(),
  note: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxMessageChars).nullable(),
  evidenceAlias: AliasSchema.nullable(),
  excerpt: verbatimNonWhitespace(BLUEPRINT_RESPONSE_LIMITS.maxExcerptChars).nullable(),
});

const ProviderLeafItemSchema = z.strictObject({
  kind: z.literal("question"),
  printedLabel: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxLabelChars).nullable(),
  marksText: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxMarksTextChars).nullable(),
  evidenceAliases: z.array(AliasSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxAliasesPerEntity),
});

const ProviderSubItemSchema = z.strictObject({
  kind: z.enum(["question", "group"]),
  printedLabel: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxLabelChars).nullable(),
  marksText: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxMarksTextChars).nullable(),
  statedTotals: z
    .array(ProviderStatedTotalSchema)
    .max(BLUEPRINT_RESPONSE_LIMITS.maxStatedTotalsPerOwner),
  evidenceAliases: z.array(AliasSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxAliasesPerEntity),
  children: z.array(ProviderLeafItemSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxChildrenPerGroup),
});

const ProviderTopLevelItemSchema = z.strictObject({
  kind: z.enum(["question", "group"]),
  printedLabel: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxLabelChars).nullable(),
  marksText: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxMarksTextChars).nullable(),
  statedTotals: z
    .array(ProviderStatedTotalSchema)
    .max(BLUEPRINT_RESPONSE_LIMITS.maxStatedTotalsPerOwner),
  evidenceAliases: z.array(AliasSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxAliasesPerEntity),
  labelEvidenceAlias: AliasSchema.nullable(),
  labelExcerpt: verbatimNonWhitespace(BLUEPRINT_RESPONSE_LIMITS.maxExcerptChars).nullable(),
  children: z.array(ProviderSubItemSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxChildrenPerGroup),
});

const ProviderSectionSchema = z.strictObject({
  title: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxTitleChars).nullable(),
  instructions: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxInstructionsChars).nullable(),
  answeringPolicy: ProviderAnsweringPolicySchema.nullable(),
  statedTotals: z
    .array(ProviderStatedTotalSchema)
    .max(BLUEPRINT_RESPONSE_LIMITS.maxStatedTotalsPerOwner),
  evidenceAliases: z.array(AliasSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxAliasesPerEntity),
  items: z.array(ProviderTopLevelItemSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxItemsPerSection),
});

const ProviderUncertaintyCategorySchema = z.enum([
  "missing-marks",
  "invalid-marks",
  "unreadable-structure",
  "unsupported-optional-pattern",
  "invalid-choice-rule",
  "depth-limit-exceeded",
  "ambiguous-association",
  "source-limitation",
  "other",
]);

const ProviderUncertaintySchema = z.strictObject({
  category: ProviderUncertaintyCategorySchema,
  severity: z.enum(["warning", "blocking"]),
  message: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxMessageChars),
  targetSectionIndex: z
    .number()
    .int()
    .min(0)
    .max(BLUEPRINT_RESPONSE_LIMITS.maxSections - 1)
    .nullable(),
  targetItemIndex: z
    .number()
    .int()
    .min(0)
    .max(BLUEPRINT_RESPONSE_LIMITS.maxItemsPerSection - 1)
    .nullable(),
  evidenceAlias: AliasSchema.nullable(),
  excerpt: verbatimNonWhitespace(BLUEPRINT_RESPONSE_LIMITS.maxExcerptChars).nullable(),
});

export const GeminiBlueprintResponsePayloadSchema = z.strictObject({
  title: trimmedNonEmpty(BLUEPRINT_RESPONSE_LIMITS.maxTitleChars).nullable(),
  statedTotals: z
    .array(ProviderStatedTotalSchema)
    .max(BLUEPRINT_RESPONSE_LIMITS.maxStatedTotalsPerOwner),
  sections: z.array(ProviderSectionSchema).max(BLUEPRINT_RESPONSE_LIMITS.maxSections),
  uncertainties: z.array(ProviderUncertaintySchema).max(BLUEPRINT_RESPONSE_LIMITS.maxIssues),
});

export type GeminiBlueprintResponsePayload = z.infer<typeof GeminiBlueprintResponsePayloadSchema>;

/**
 * Minimal, finite, non-recursive Gemini JSON Schema for `responseJsonSchema`.
 *
 * Avoids `maxItems`, `minItems`, `pattern`, `minLength`, `maxLength`, `$schema`, and cyclic `$ref`
 * so Gemini's constrained-decoding grammar compiler stays well within complexity limits while
 * authoritative cardinality, hierarchy, alias, excerpt, and mark bounds are enforced locally by
 * `GeminiBlueprintResponsePayloadSchema` and `convertGeminiBlueprintResponse`.
 */
export function buildGeminiBlueprintResponseSchema(): Record<string, unknown> {
  const str = { type: "string" };
  const nullableStr = { anyOf: [{ type: "string" }, { type: "null" }] };
  const nullablePosInt = { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] };
  const nullableNonNegInt = { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] };
  const aliasList = { type: "array", items: str };

  const statedTotalSchema = {
    type: "object",
    additionalProperties: false,
    required: ["marksText", "basis", "evidenceAlias", "excerpt"],
    properties: {
      marksText: str,
      basis: { type: "string", enum: ["offered", "required", "unknown"] },
      evidenceAlias: str,
      excerpt: str,
    },
  };

  const answeringPolicySchema = {
    type: "object",
    additionalProperties: false,
    required: ["mode", "requiredCount", "offeredCount", "note", "evidenceAlias", "excerpt"],
    properties: {
      mode: { type: "string", enum: ["all", "choose", "unsupported"] },
      requiredCount: nullablePosInt,
      offeredCount: nullablePosInt,
      note: nullableStr,
      evidenceAlias: nullableStr,
      excerpt: nullableStr,
    },
  };

  const leafItemSchema = {
    type: "object",
    additionalProperties: false,
    required: ["kind", "printedLabel", "marksText", "evidenceAliases"],
    properties: {
      kind: { type: "string", enum: ["question"] },
      printedLabel: nullableStr,
      marksText: nullableStr,
      evidenceAliases: aliasList,
    },
  };

  const subItemSchema = {
    type: "object",
    additionalProperties: false,
    required: ["kind", "printedLabel", "marksText", "statedTotals", "evidenceAliases", "children"],
    properties: {
      kind: { type: "string", enum: ["question", "group"] },
      printedLabel: nullableStr,
      marksText: nullableStr,
      statedTotals: { type: "array", items: statedTotalSchema },
      evidenceAliases: aliasList,
      children: { type: "array", items: leafItemSchema },
    },
  };

  const topLevelItemSchema = {
    type: "object",
    additionalProperties: false,
    required: [
      "kind",
      "printedLabel",
      "marksText",
      "statedTotals",
      "evidenceAliases",
      "labelEvidenceAlias",
      "labelExcerpt",
      "children",
    ],
    properties: {
      kind: { type: "string", enum: ["question", "group"] },
      printedLabel: nullableStr,
      marksText: nullableStr,
      statedTotals: { type: "array", items: statedTotalSchema },
      evidenceAliases: aliasList,
      labelEvidenceAlias: nullableStr,
      labelExcerpt: nullableStr,
      children: { type: "array", items: subItemSchema },
    },
  };

  const sectionSchema = {
    type: "object",
    additionalProperties: false,
    required: [
      "title",
      "instructions",
      "answeringPolicy",
      "statedTotals",
      "evidenceAliases",
      "items",
    ],
    properties: {
      title: nullableStr,
      instructions: nullableStr,
      answeringPolicy: { anyOf: [answeringPolicySchema, { type: "null" }] },
      statedTotals: { type: "array", items: statedTotalSchema },
      evidenceAliases: aliasList,
      items: { type: "array", items: topLevelItemSchema },
    },
  };

  const uncertaintySchema = {
    type: "object",
    additionalProperties: false,
    required: [
      "category",
      "severity",
      "message",
      "targetSectionIndex",
      "targetItemIndex",
      "evidenceAlias",
      "excerpt",
    ],
    properties: {
      category: {
        type: "string",
        enum: [
          "missing-marks",
          "invalid-marks",
          "unreadable-structure",
          "unsupported-optional-pattern",
          "invalid-choice-rule",
          "depth-limit-exceeded",
          "ambiguous-association",
          "source-limitation",
          "other",
        ],
      },
      severity: { type: "string", enum: ["warning", "blocking"] },
      message: str,
      targetSectionIndex: nullableNonNegInt,
      targetItemIndex: nullableNonNegInt,
      evidenceAlias: nullableStr,
      excerpt: nullableStr,
    },
  };

  return {
    type: "object",
    additionalProperties: false,
    required: ["title", "statedTotals", "sections", "uncertainties"],
    properties: {
      title: nullableStr,
      statedTotals: { type: "array", items: statedTotalSchema },
      sections: { type: "array", items: sectionSchema },
      uncertainties: { type: "array", items: uncertaintySchema },
    },
  };
}

export interface ConvertedBlueprintResult {
  readonly candidate: ExamBlueprintCandidate;
  readonly verifiedGroupLabels: Map<string, number>;
  readonly admittedSupplementalSegmentIds: ReadonlySet<string>;
  readonly mandatorySupplementalDependencies: readonly MandatorySupplementalDependency[];
  readonly mandatoryBlockingIssues: readonly ExamBlueprintExtractionIssue[];
  readonly verifiedTotalAnchors: readonly VerifiedTotalAnchor[];
  readonly verifiedEntityAnchorsById: ReadonlyMap<string, VerifiedSourceAnchor>;
}

export type BlueprintConversionPlan = Pick<
  BlueprintPromptPlan | AuthoritativeBlueprintPlanRecord,
  "evidence" | "observations" | "sourceIndex" | "aliases"
> & {
  readonly admittedSupplementalSegmentIds?: ReadonlySet<string>;
  readonly admittedSupplementalBySegmentId?: ReadonlyMap<string, unknown>;
};

const ALWAYS_BLOCKING_CATEGORIES = new Set<z.infer<typeof ProviderUncertaintyCategorySchema>>([
  "missing-marks",
  "invalid-marks",
  "unsupported-optional-pattern",
  "invalid-choice-rule",
  "depth-limit-exceeded",
  "ambiguous-association",
]);

function mapUncertaintyCode(
  category: z.infer<typeof ProviderUncertaintyCategorySchema>,
  severity: "warning" | "blocking",
): ExamBlueprintExtractionIssueCode {
  switch (category) {
    case "missing-marks":
      return "MISSING_MARKS";
    case "invalid-marks":
      return "INVALID_MARKS";
    case "unreadable-structure":
    case "ambiguous-association":
      return "UNREADABLE_STRUCTURE";
    case "unsupported-optional-pattern":
      return "UNSUPPORTED_OPTIONAL_PATTERN";
    case "invalid-choice-rule":
      return "INVALID_CHOICE_RULE";
    case "depth-limit-exceeded":
      return "DEPTH_LIMIT_EXCEEDED";
    case "source-limitation":
      return severity === "blocking" ? "UNREADABLE_STRUCTURE" : "OTHER_EXTRACTION_ISSUE";
    case "other":
      return "OTHER_EXTRACTION_ISSUE";
  }
}

function excerptContainsMarkValue(excerpt: string, expectedUnits: number): boolean {
  const matches = excerpt.matchAll(/(?<![\w.])\d+(?:\.\d{1,2})?(?![\w.])/g);
  for (const match of matches) {
    if (parseMarkUnits(match[0]) === expectedUnits) {
      return true;
    }
  }
  return false;
}

function invalidOutput(message: string): never {
  throw new ServiceError("INVALID_OUTPUT", message);
}

/**
 * Strictly validates a raw provider JSON string against `blueprint-extract-v1`, resolves all
 * evidence aliases through the private request-bound mapping, converts marks via `parseMarkUnits`,
 * allocates canonical application-owned UUIDs, verifies source-to-candidate associations, and
 * returns a canonical `ExamBlueprintCandidate` ready for independent workflow validation.
 */
export function convertGeminiBlueprintResponse(
  text: string,
  plan: BlueprintConversionPlan,
  allocateId: () => string,
): ConvertedBlueprintResult {
  if (Buffer.byteLength(text, "utf8") > MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES) {
    invalidOutput("Provider blueprint extraction response exceeds 64 KiB.");
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    invalidOutput("Provider returned invalid blueprint extraction JSON.");
  }

  const parsed = GeminiBlueprintResponsePayloadSchema.safeParse(json);
  if (!parsed.success) {
    invalidOutput("Provider returned blueprint extraction data outside the response schema.");
  }

  const payload = parsed.data;
  const documentId = plan.evidence.documentId;
  const issues: ExamBlueprintExtractionIssue[] = [];
  // Track entity-level supplemental dependencies keyed by `${targetId}::${segmentId.toLowerCase()}`
  // preserving an authoritative verbatim excerpt when available (PF062A-03).
  const supplementalDepsByKey = new Map<string, MandatorySupplementalDependency>();
  const entityAnchorsById = new Map<string, VerifiedSourceAnchor>();

  function recordEntityAnchor(
    entityId: string,
    aliases: readonly (BlueprintEvidenceAliasRecord | null)[],
  ): void {
    const key = entityId.toLowerCase();
    if (entityAnchorsById.has(key)) return;
    const primary =
      aliases.find(
        (alias): alias is BlueprintEvidenceAliasRecord => alias !== null && !alias.isSupplemental,
      ) ?? aliases.find((alias): alias is BlueprintEvidenceAliasRecord => alias !== null);
    if (primary) {
      entityAnchorsById.set(key, { segmentId: primary.segmentId });
    }
  }

  function recordSupplementalDependency(
    targetId: string,
    segmentId: string,
    evidenceText?: string | null,
  ): void {
    const key = `${targetId.toLowerCase()}::${segmentId.toLowerCase()}`;
    const existing = supplementalDepsByKey.get(key);
    const trimmedExcerpt =
      evidenceText !== undefined && evidenceText !== null ? evidenceText : undefined;
    if (!existing) {
      supplementalDepsByKey.set(key, {
        targetId,
        segmentId,
        ...(trimmedExcerpt !== undefined ? { evidenceText: trimmedExcerpt } : {}),
      });
    } else if (existing.evidenceText === undefined && trimmedExcerpt !== undefined) {
      supplementalDepsByKey.set(key, {
        targetId: existing.targetId,
        segmentId: existing.segmentId,
        evidenceText: trimmedExcerpt,
      });
    }
  }

  function resolveAlias(alias: string): BlueprintEvidenceAliasRecord {
    const record = plan.aliases.get(alias);
    if (!record) {
      invalidOutput("Provider referenced an unknown or unauthorized evidence alias.");
    }
    return record;
  }

  function resolveAliasList(
    rawAliases: readonly string[],
    targetId: string,
  ): BlueprintEvidenceAliasRecord[] {
    const seen = new Set<string>();
    const resolved: BlueprintEvidenceAliasRecord[] = [];
    for (const alias of rawAliases) {
      const record = resolveAlias(alias);
      if (record.isSupplemental) {
        recordSupplementalDependency(targetId, record.segmentId);
      }
      if (!seen.has(alias)) {
        seen.add(alias);
        resolved.push(record);
      }
    }
    return resolved;
  }

  function resolveAnchoredExcerpt(
    alias: string | null,
    excerpt: string | null,
    targetId?: string,
  ): BlueprintEvidenceAliasRecord | null {
    if (excerpt !== null && alias === null) {
      invalidOutput("Provider supplied an evidence excerpt without an evidence alias.");
    }
    if (alias === null) {
      return null;
    }
    const record = resolveAlias(alias);
    if (excerpt !== null && !aliasRecordMatchesExcerpt(record, excerpt)) {
      invalidOutput("Provider supplied an evidence excerpt unsupported by the cited entry.");
    }
    if (record.isSupplemental && targetId !== undefined) {
      recordSupplementalDependency(targetId, record.segmentId, excerpt);
    }
    return record;
  }

  function parseExactMark(raw: string): number {
    const units = parseMarkUnits(raw.trim());
    if (units === null) {
      invalidOutput("Provider returned an invalid mark representation.");
    }
    return units;
  }

  function convertStatedTotals(
    rawTotals: readonly z.infer<typeof ProviderStatedTotalSchema>[],
    targetId: string,
  ): ProviderStatedTotalLink[] {
    return rawTotals.map((raw) => {
      const marksHundredths = parseExactMark(raw.marksText);
      const alias = resolveAnchoredExcerpt(raw.evidenceAlias, raw.excerpt, targetId)!;
      if (!excerptContainsMarkValue(raw.excerpt, marksHundredths)) {
        invalidOutput("Provider stated total value does not match its cited evidence excerpt.");
      }
      return {
        statedTotal: { marksHundredths, basis: raw.basis },
        alias,
        excerpt: raw.excerpt,
      };
    });
  }

  const rootId = allocateId();
  const rootStatedTotalLinks = convertStatedTotals(payload.statedTotals, rootId);
  let totalNodes = 0;
  const countNode = () => {
    totalNodes += 1;
    if (totalNodes > BLUEPRINT_RESPONSE_LIMITS.maxTotalNodes) {
      invalidOutput("Provider blueprint exceeds the maximum structural node limit.");
    }
  };

  interface PendingSection {
    readonly id: string;
    readonly title: string | undefined;
    readonly instructions: string | undefined;
    readonly answeringPolicy: ExamAnsweringPolicy | undefined;
    readonly items: ExamBlueprintCandidateItem[];
  }

  const pendingSections: PendingSection[] = [];
  const sectionMetas: ProviderConvertedSectionMeta[] = [];
  const sectionItemIds: string[][] = [];

  for (const rawSection of payload.sections) {
    const sectionId = allocateId();
    const sectionAliases = resolveAliasList(rawSection.evidenceAliases, sectionId);
    recordEntityAnchor(sectionId, sectionAliases);
    const sectionTotals = convertStatedTotals(rawSection.statedTotals, sectionId);

    let answeringPolicy: ExamAnsweringPolicy | undefined;
    let instructions: string | undefined;
    const rawPolicy = rawSection.answeringPolicy;
    if (rawPolicy !== null) {
      const policyAlias = resolveAnchoredExcerpt(
        rawPolicy.evidenceAlias,
        rawPolicy.excerpt,
        sectionId,
      );
      if (rawPolicy.mode === "choose") {
        if (rawPolicy.requiredCount === null) {
          invalidOutput("Choose answering policy requires a positive integer requiredCount.");
        }
        answeringPolicy = { mode: "choose", requiredCount: rawPolicy.requiredCount };
        instructions = rawSection.instructions ?? undefined;
        if (rawPolicy.offeredCount !== null && rawPolicy.offeredCount !== rawSection.items.length) {
          issues.push({
            code: "INVALID_CHOICE_RULE",
            severity: "blocking",
            targetId: sectionId,
            message: "Printed question count differs from the recovered section.",
            ...(policyAlias
              ? {
                  sourceReference: { documentId, segmentId: policyAlias.segmentId },
                  ...(rawPolicy.excerpt ? { evidenceText: rawPolicy.excerpt } : {}),
                }
              : {}),
          });
        }
      } else if (rawPolicy.mode === "all") {
        if (rawPolicy.requiredCount !== null) {
          invalidOutput("Compulsory answering policy must not declare requiredCount.");
        }
        answeringPolicy = { mode: "all" };
        instructions = rawSection.instructions ?? undefined;
        if (rawPolicy.offeredCount !== null && rawPolicy.offeredCount !== rawSection.items.length) {
          issues.push({
            code: "INVALID_CHOICE_RULE",
            severity: "blocking",
            targetId: sectionId,
            message: "Printed question count differs from the recovered section.",
            ...(policyAlias
              ? {
                  sourceReference: { documentId, segmentId: policyAlias.segmentId },
                  ...(rawPolicy.excerpt ? { evidenceText: rawPolicy.excerpt } : {}),
                }
              : {}),
          });
        }
      } else {
        // mode === "unsupported"
        if (rawPolicy.requiredCount !== null) {
          invalidOutput("Unsupported answering policy must not declare requiredCount.");
        }
        issues.push({
          code: "UNSUPPORTED_OPTIONAL_PATTERN",
          severity: "blocking",
          targetId: sectionId,
          message: rawPolicy.note ?? "Review an unsupported optional answering arrangement.",
          ...(policyAlias
            ? {
                sourceReference: { documentId, segmentId: policyAlias.segmentId },
                ...(rawPolicy.excerpt ? { evidenceText: rawPolicy.excerpt } : {}),
              }
            : {}),
        });
      }
    }

    const items: ExamBlueprintCandidateItem[] = [];
    const itemMetas: ProviderConvertedTopItemMeta[] = [];
    const itemIds: string[] = [];

    for (const rawItem of rawSection.items) {
      countNode();
      const itemId = allocateId();
      itemIds.push(itemId);
      const itemAliases = resolveAliasList(rawItem.evidenceAliases, itemId);
      const labelAlias = resolveAnchoredExcerpt(
        rawItem.labelEvidenceAlias,
        rawItem.labelExcerpt,
        itemId,
      );
      recordEntityAnchor(itemId, [labelAlias, ...itemAliases]);

      if (rawItem.kind === "question") {
        if (rawItem.children.length > 0 || rawItem.statedTotals.length > 0) {
          invalidOutput("Leaf question must not contain child items or stated totals.");
        }
        const marksHundredths =
          rawItem.marksText !== null ? parseExactMark(rawItem.marksText) : undefined;
        const leaf: ExamBlueprintCandidateLeafSlot = {
          id: itemId,
          kind: "question",
          ...(marksHundredths !== undefined ? { marksHundredths } : {}),
        };
        items.push(leaf);
        itemMetas.push({
          id: itemId,
          kind: "question",
          printedLabel: rawItem.printedLabel,
          labelAlias,
          labelExcerpt: rawItem.labelExcerpt,
          evidenceAliases: itemAliases,
          descendantAliases: [],
          statedTotals: [],
          childPrintedLabels: [],
          subGroups: [],
        });
        continue;
      }

      // rawItem.kind === "group"
      if (rawItem.marksText !== null) {
        invalidOutput("Question group must not specify leaf marksText; use statedTotals.");
      }
      const groupStatedTotals = convertStatedTotals(rawItem.statedTotals, itemId);
      const children: ExamBlueprintCandidateSubItem[] = [];
      const descendantAliases: BlueprintEvidenceAliasRecord[] = [];
      const childPrintedLabels: Array<string | null> = [];
      const subGroupsMeta: ProviderConvertedSubGroupMeta[] = [];

      for (const rawSub of rawItem.children) {
        countNode();
        const subId = allocateId();
        const subAliases = resolveAliasList(rawSub.evidenceAliases, subId);
        recordEntityAnchor(subId, subAliases);
        descendantAliases.push(...subAliases);
        childPrintedLabels.push(rawSub.printedLabel);

        if (rawSub.kind === "question") {
          if (rawSub.children.length > 0 || rawSub.statedTotals.length > 0) {
            invalidOutput("Sub-level leaf question must not contain children or stated totals.");
          }
          const marksHundredths =
            rawSub.marksText !== null ? parseExactMark(rawSub.marksText) : undefined;
          const subLeaf: ExamBlueprintCandidateLeafSlot = {
            id: subId,
            kind: "question",
            ...(marksHundredths !== undefined ? { marksHundredths } : {}),
          };
          children.push(subLeaf);
          continue;
        }

        // rawSub.kind === "group" (Level 2 subgroup)
        if (rawSub.marksText !== null) {
          invalidOutput("Subgroup must not specify leaf marksText; use statedTotals.");
        }
        const subTotals = convertStatedTotals(rawSub.statedTotals, subId);
        const leaves: ExamBlueprintCandidateLeafSlot[] = [];
        const subChildAliases: BlueprintEvidenceAliasRecord[] = [];
        for (const rawLeaf of rawSub.children) {
          countNode();
          const leafId = allocateId();
          const leafAliases = resolveAliasList(rawLeaf.evidenceAliases, leafId);
          recordEntityAnchor(leafId, leafAliases);
          descendantAliases.push(...leafAliases);
          subChildAliases.push(...leafAliases);
          const marksHundredths =
            rawLeaf.marksText !== null ? parseExactMark(rawLeaf.marksText) : undefined;
          leaves.push({
            id: leafId,
            kind: "question",
            ...(marksHundredths !== undefined ? { marksHundredths } : {}),
          });
        }
        const subGroup: ExamBlueprintCandidateSubGroupSlot = {
          id: subId,
          kind: "group",
          children: leaves,
        };
        children.push(subGroup);
        subGroupsMeta.push({
          id: subId,
          printedLabel: rawSub.printedLabel,
          evidenceAliases: subAliases,
          childAliases: subChildAliases,
          statedTotals: subTotals,
        });
        recordEntityAnchor(subId, subChildAliases);
      }

      const group: ExamBlueprintCandidateGroupSlot = {
        id: itemId,
        kind: "group",
        children,
      };
      items.push(group);
      itemMetas.push({
        id: itemId,
        kind: "group",
        printedLabel: rawItem.printedLabel,
        labelAlias,
        labelExcerpt: rawItem.labelExcerpt,
        evidenceAliases: itemAliases,
        descendantAliases,
        statedTotals: groupStatedTotals,
        childPrintedLabels,
        subGroups: subGroupsMeta,
      });
      recordEntityAnchor(itemId, descendantAliases);
    }

    pendingSections.push({
      id: sectionId,
      title: rawSection.title ?? undefined,
      instructions,
      answeringPolicy,
      items,
    });
    sectionItemIds.push(itemIds);
    sectionMetas.push({
      id: sectionId,
      title: rawSection.title ?? undefined,
      evidenceAliases: sectionAliases,
      statedTotals: sectionTotals,
      items: itemMetas,
    });
  }

  // Verify source-to-candidate associations and filter unverified/transferred/duplicated totals.
  const associations = verifyProviderGroupAssociations(
    plan.sourceIndex,
    plan.observations,
    sectionMetas,
  );
  issues.push(...associations.issues);

  // Attach verified stated totals onto sections, top-level groups, and subgroups.
  const sections: ExamBlueprintCandidateSection[] = pendingSections.map((section) => {
    const sectionTotals = associations.acceptedStatedTotalsById.get(section.id);
    const items: ExamBlueprintCandidateItem[] = section.items.map((item) => {
      if (item.kind === "question") return item;
      const groupTotals = associations.acceptedStatedTotalsById.get(item.id);
      const children: ExamBlueprintCandidateSubItem[] = item.children.map((child) => {
        if (child.kind === "question") return child;
        const subTotals = associations.acceptedStatedTotalsById.get(child.id);
        return {
          ...child,
          ...(subTotals && subTotals.length > 0 ? { statedTotals: subTotals } : {}),
        };
      });
      return {
        ...item,
        children,
        ...(groupTotals && groupTotals.length > 0 ? { statedTotals: groupTotals } : {}),
      };
    });
    return {
      id: section.id,
      ...(section.title !== undefined ? { title: section.title } : {}),
      ...(section.instructions !== undefined ? { instructions: section.instructions } : {}),
      ...(section.answeringPolicy !== undefined
        ? { answeringPolicy: section.answeringPolicy }
        : {}),
      ...(sectionTotals && sectionTotals.length > 0 ? { statedTotals: sectionTotals } : {}),
      items,
    };
  });

  // Convert provider-reported uncertainties with strict target & alias validation.
  for (const uncertainty of payload.uncertainties) {
    if (uncertainty.targetItemIndex !== null && uncertainty.targetSectionIndex === null) {
      invalidOutput("Uncertainty targetItemIndex requires a valid targetSectionIndex.");
    }
    let targetId = rootId;
    if (uncertainty.targetSectionIndex !== null) {
      const targetSection = sections[uncertainty.targetSectionIndex];
      if (!targetSection) {
        invalidOutput("Uncertainty targetSectionIndex is out of range.");
      }
      if (uncertainty.targetItemIndex !== null) {
        const targetItemId =
          sectionItemIds[uncertainty.targetSectionIndex]?.[uncertainty.targetItemIndex];
        if (!targetItemId) {
          invalidOutput("Uncertainty targetItemIndex is out of range.");
        }
        targetId = targetItemId;
      } else {
        targetId = targetSection.id;
      }
    }
    const anchor = resolveAnchoredExcerpt(uncertainty.evidenceAlias, uncertainty.excerpt, targetId);
    const severity: "warning" | "blocking" = ALWAYS_BLOCKING_CATEGORIES.has(uncertainty.category)
      ? "blocking"
      : uncertainty.severity;
    issues.push({
      code: mapUncertaintyCode(uncertainty.category, severity),
      severity,
      targetId,
      message: uncertainty.message,
      ...(anchor
        ? {
            sourceReference: { documentId, segmentId: anchor.segmentId },
            ...(uncertainty.excerpt ? { evidenceText: uncertainty.excerpt } : {}),
          }
        : {}),
    });
  }

  // Flag any converted entity that relied on supplemental AI-recovered or complex-table evidence.
  const preSupplementalIssueCount = issues.length;
  const mandatorySupplementalDependencies: MandatorySupplementalDependency[] = [
    ...supplementalDepsByKey.values(),
  ];
  for (const dep of mandatorySupplementalDependencies) {
    issues.push({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId: dep.targetId,
      message: "Verify structure derived from AI-recovered or complex table evidence.",
      sourceReference: { documentId, segmentId: dep.segmentId },
      ...(dep.evidenceText !== undefined ? { evidenceText: dep.evidenceText } : {}),
    });
  }

  const rootStatedTotals: StatedMarkTotal[] = rootStatedTotalLinks.map((link) => link.statedTotal);

  const rawCandidate = {
    id: rootId,
    ...(payload.title !== null ? { title: payload.title } : {}),
    structuralSourceReferences: [{ documentId }],
    ...(rootStatedTotals.length > 0 ? { statedTotals: rootStatedTotals } : {}),
    sections,
    extractionIssues: issues,
  };

  const validated = ExamBlueprintCandidateSchema.safeParse(rawCandidate);
  if (!validated.success) {
    invalidOutput("Converted blueprint candidate failed canonical schema validation.");
  }

  checkGenerationOutputSize(
    validated.data,
    MAX_BLUEPRINT_CANDIDATE_BYTES,
    "The extracted candidate",
  );

  const admittedSupplementalSegmentIds = new Set<string>(
    plan.admittedSupplementalSegmentIds ??
      (plan.admittedSupplementalBySegmentId ? plan.admittedSupplementalBySegmentId.keys() : []),
  );

  const mandatoryBlockingIssues = validated.data.extractionIssues
    .slice(0, preSupplementalIssueCount)
    .filter((issue) => issue.severity === "blocking")
    .map((issue) => structuredClone(issue));

  const verifiedTotalAnchors: VerifiedTotalAnchor[] = [];
  for (const link of rootStatedTotalLinks) {
    verifiedTotalAnchors.push({
      ownerId: rootId,
      marksHundredths: link.statedTotal.marksHundredths,
      basis: link.statedTotal.basis,
      segmentId: link.alias.segmentId,
      evidenceText: link.excerpt,
    });
  }
  for (const [ownerId, links] of associations.acceptedStatedTotalLinksById) {
    for (const link of links) {
      verifiedTotalAnchors.push({
        ownerId,
        marksHundredths: link.statedTotal.marksHundredths,
        basis: link.statedTotal.basis,
        segmentId: link.alias.segmentId,
        evidenceText: link.excerpt,
      });
    }
  }

  return {
    candidate: validated.data,
    verifiedGroupLabels: associations.verifiedGroupLabels,
    admittedSupplementalSegmentIds,
    mandatorySupplementalDependencies,
    mandatoryBlockingIssues,
    verifiedTotalAnchors,
    verifiedEntityAnchorsById: entityAnchorsById,
  };
}
