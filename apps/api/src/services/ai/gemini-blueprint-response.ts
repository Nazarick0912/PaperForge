import {
  ExamBlueprintCandidateSchema,
  ExamBlueprintExtractionIssueCodeSchema,
  ExtractionWarningCodeSchema,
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
  parseTopLevelPrintedQuestionNumber,
  parseLevel2SubpartLabel,
  verifyProviderGroupAssociations,
  type ProviderConvertedSectionMeta,
  type ProviderConvertedSubGroupMeta,
  type ProviderConvertedTopItemMeta,
  type ProviderStatedTotalLink,
} from "./blueprint-associations.js";
import {
  ANSWERING_RULE_MISMATCH,
  followsRule,
  QUESTION_COUNT_MISMATCH,
} from "./blueprint-observations.js";
import { indexPrintedMarks } from "./compatible-blueprint-marks.js";
import { citedSignals, readQuotedRule } from "./blueprint-signals.js";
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
  readonly unsupportedExcerpts: readonly BlueprintOutputProblem[];
  readonly rewordedNotes: readonly BlueprintOutputProblem[];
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

// Only known technical tokens may reach the server log. A note can contain private paper text.
const fieldNames = new Set(
  JSON.stringify(buildGeminiBlueprintResponseSchema()).match(/\b[a-z]+[A-Z]\w*/g),
);
const technicalTerm = new RegExp(
  "\\b(?:" +
    [
      ...fieldNames,
      ...Array.from(fieldNames, (name) =>
        name.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase()),
      ),
      "response_schema|(?:the )?(?:model|api) returned",
      ...ExamBlueprintExtractionIssueCodeSchema.options,
      "[er][1-9]\\d{0,5}|alias(?:es)?|schemas?|providers?|gemini|openai|json",
      "(?:supplemental|omitted)Evidence|evidenceEntries|observedFacts|sourceWarnings|unsupportedConstraints|educatorGuidance",
      "field(?=\\s+(?:name|mode|kind|items|children|title|instructions|excerpt|basis|severity|category|message|note|sections|uncertainties)\\b)",
      "(?:sections|items|children)(?=\\[|\\.\\d)",
    ].join("|") +
    ")\\b",
  "gi",
);
const plainWarningNames: Record<z.infer<typeof ExtractionWarningCodeSchema>, string> = {
  LAYOUT_UNCERTAIN: "uncertain layout",
  OMITTED_VISUAL_CONTENT: "unread pictures",
  UNREADABLE_CONTENT: "unreadable text",
  NO_USABLE_TEXT: "no readable text",
  PROVENANCE_UNAVAILABLE: "unknown text position",
  OTHER_LIMITATION: "a reading problem",
};
const warningCode = new RegExp(`\\b(?:${ExtractionWarningCodeSchema.options.join("|")})\\b`, "gi");
const PLAIN_FINDINGS: Partial<Record<ExamBlueprintExtractionIssueCode, string>> = {
  MISSING_MARKS: "Check the marks here. Some could not be read from the paper.",
  INVALID_MARKS: "Check the marks here. They could not be read clearly.",
  INVALID_CHOICE_RULE: "Check how many questions students must answer here.",
  UNSUPPORTED_OPTIONAL_PATTERN: "Review an unsupported optional answering arrangement.",
  DEPTH_LIMIT_EXCEEDED: "Check how the parts of this question are nested.",
};

/** The text around a quotation, from the entry the adapter cites for it. */
function evidenceTexts({ isSupplemental, entry }: BlueprintEvidenceAliasRecord) {
  return !isSupplemental
    ? [entry.segment.text]
    : entry.kind === "recovered-text"
      ? [entry.recoveredText]
      : [
          entry.table.caption ?? "",
          ...entry.table.cells.map(({ content }) => (content.state === "text" ? content.text : "")),
        ];
}

// Resolve typography differences to a verbatim source span. All later checks use that span.
function originalLabel(record: BlueprintEvidenceAliasRecord, excerpt: string) {
  if (aliasRecordMatchesExcerpt(record, excerpt)) return excerpt;
  const normalize = (text: string) =>
    text
      .trim()
      .replace(/\s+/g, " ")
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[–—]/g, "-")
      .replace(/^((?:q(?:uestion)?\s*)?\d+)[.)](?=\s|$)/i, "$1");
  const wanted = normalize(excerpt);
  const words = wanted.split(" ").length;
  for (const text of evidenceTexts(record)) {
    for (const line of text.split(/\r?\n/)) {
      const end = Array.from(line.matchAll(/\S+/g))[words - 1];
      if (!end) continue;
      const span = line.slice(0, end.index + end[0].length).trim();
      if (normalize(span) === wanted && aliasRecordMatchesExcerpt(record, span)) return span;
    }
  }
  return excerpt;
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

/** One broken rule in a provider answer. Holds no model or source text, so it is safe to log. */
export interface BlueprintOutputProblem {
  /** Dotted path in the answer, such as `sections.0.items.2.labelExcerpt`. */
  readonly field: string;
  readonly code: string;
  readonly alias?: string;
  /** Technical words found in a note: aliases and a fixed list, never other wording. */
  readonly terms?: readonly string[];
}

export class BlueprintOutputError extends ServiceError {
  constructor(
    message: string,
    readonly problems: readonly BlueprintOutputProblem[],
    repairInstruction: string,
  ) {
    super("INVALID_OUTPUT", message, { repairInstruction });
  }
}

type AnswerPath = readonly (string | number)[];

function invalidOutput(message: string, path: AnswerPath = [], code = "invalid-structure"): never {
  const field = path.join(".");
  throw new BlueprintOutputError(
    message,
    [{ field, code }],
    field ? `${message} Correct ${field}.` : message,
  );
}

export interface BlueprintConversionOptions {
  readonly compatible?: boolean;
  /**
   * Drops each quotation missing from its cited entry, along with the rule or total it supports,
   * and adds a blocking review issue. Otherwise one such quotation rejects the answer.
   */
  readonly flagUnsupportedExcerpts?: boolean;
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
  { compatible = false, flagUnsupportedExcerpts = false }: BlueprintConversionOptions = {},
): ConvertedBlueprintResult {
  if (Buffer.byteLength(text, "utf8") > MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES) {
    invalidOutput("Provider blueprint extraction response exceeds 64 KiB.");
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    invalidOutput("Provider returned invalid blueprint extraction JSON.", [], "invalid-json");
  }

  const parsed = GeminiBlueprintResponsePayloadSchema.safeParse(json);
  if (!parsed.success) {
    const { issues } = parsed.error;
    const details = issues
      .slice(0, 20)
      .map(
        ({ path, code, message }) =>
          `${path.join(".") || "the root object"}: ${code === "unrecognized_keys" ? "Remove extra fields" : message}`,
      );
    throw new BlueprintOutputError(
      "Provider returned blueprint extraction data outside the response schema.",
      issues.map(({ path, code }) => ({ field: path.join("."), code })),
      `The answer failed schema validation. ${details.join(". ")}.`,
    );
  }

  const payload = parsed.data;
  const documentId = plan.evidence.documentId;
  const issues: ExamBlueprintExtractionIssue[] = [];
  // Track entity-level supplemental dependencies keyed by `${targetId}::${segmentId.toLowerCase()}`
  // preserving an authoritative verbatim excerpt when available (PF062A-03).
  const supplementalDepsByKey = new Map<string, MandatorySupplementalDependency>();
  const entityAnchorsById = new Map<string, VerifiedSourceAnchor>();
  const unsupportedExcerpts: BlueprintOutputProblem[] = [];
  const unsupportedTargets = new Set<string>();
  const rewordedNotes: BlueprintOutputProblem[] = [];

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

  function resolveAlias(alias: string, path: AnswerPath): BlueprintEvidenceAliasRecord {
    const record = plan.aliases.get(alias);
    if (!record) {
      invalidOutput(
        "Provider referenced an unknown or unauthorized evidence alias.",
        path,
        "unknown-alias",
      );
    }
    return record;
  }

  function resolveAliasList(
    rawAliases: readonly string[],
    targetId: string,
    path: AnswerPath,
  ): BlueprintEvidenceAliasRecord[] {
    const seen = new Set<string>();
    const resolved: BlueprintEvidenceAliasRecord[] = [];
    for (const alias of rawAliases) {
      const record = resolveAlias(alias, path);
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

  /** Lecturers read these notes. Warning codes are put in words, other internals get a plain message. */
  function plainNote(note: string, code: ExamBlueprintExtractionIssueCode, path: AnswerPath) {
    const plain = note
      .replace(
        warningCode,
        (code) => plainWarningNames[code.toUpperCase() as keyof typeof plainWarningNames],
      )
      .replace(/^[a-z]/, (letter) => letter.toUpperCase());
    const technical = plain.match(technicalTerm) ?? [];
    const terms = [...(note.match(warningCode) ?? []), ...technical];
    if (!terms.length) return note;
    rewordedNotes.push({
      field: path.join("."),
      code: "technical-wording",
      terms: [...new Set(terms)].filter(
        (term) => !/^[er]\d+$/i.test(term) || plan.aliases.has(term),
      ),
    });
    return technical.length
      ? (PLAIN_FINDINGS[code] ?? "Check this part against the paper.")
      : plain;
  }

  /** Returns null for an unsupported quotation, so the caller cannot use it as evidence. */
  function resolveAnchoredExcerpt(
    alias: string | null,
    excerpt: string | null,
    targetId: string,
    path: AnswerPath,
  ): BlueprintEvidenceAliasRecord | null {
    if (excerpt !== null && alias === null) {
      invalidOutput(
        "Provider supplied an evidence excerpt without an evidence alias.",
        path,
        "excerpt-without-alias",
      );
    }
    if (alias === null) {
      return null;
    }
    const record = resolveAlias(alias, path);
    if (excerpt !== null && !aliasRecordMatchesExcerpt(record, excerpt)) {
      unsupportedExcerpts.push({ field: path.join("."), code: "unsupported-excerpt", alias });
      unsupportedTargets.add(targetId);
      return null;
    }
    if (record.isSupplemental) {
      recordSupplementalDependency(targetId, record.segmentId, excerpt);
    }
    return record;
  }

  function parseExactMark(raw: string, owner: AnswerPath): number {
    const units = parseMarkUnits(raw.trim());
    if (units === null) {
      invalidOutput(
        "Provider returned an invalid mark representation.",
        [...owner, "marksText"],
        "invalid-marks",
      );
    }
    return units;
  }

  const claim = compatible
    ? indexPrintedMarks(plan.aliases.values(), recordSupplementalDependency)
    : undefined;
  function checkMark(targetId: string) {
    issues.push({
      code: "OTHER_EXTRACTION_ISSUE",
      severity: "blocking",
      targetId,
      message:
        "Check this mark against the paper. Confirm it if correct or enter the printed value.",
    });
  }

  function provenMark(
    marksText: string | null,
    path: AnswerPath,
    targetId: string,
    aliases: BlueprintEvidenceAliasRecord[],
    parents?: BlueprintEvidenceAliasRecord[],
  ) {
    if (marksText === null) return {};
    const marksHundredths = parseExactMark(marksText, path);
    const status = claim?.(targetId, marksHundredths, aliases, parents);
    if (status === "unsupported") {
      issues.push({
        code: "MISSING_MARKS",
        severity: "blocking",
        targetId,
        message: "Check the mark against the paper. The proposed value could not be verified.",
      });
      return {};
    }
    if (status === "doubtful") checkMark(targetId);
    return { marksHundredths };
  }

  function convertStatedTotals(
    rawTotals: readonly z.infer<typeof ProviderStatedTotalSchema>[],
    targetId: string,
    owner: AnswerPath,
  ): ProviderStatedTotalLink[] {
    return rawTotals.flatMap((raw, index) => {
      const path = [...owner, "statedTotals", index];
      const marksHundredths = parseExactMark(raw.marksText, path);
      const alias = resolveAnchoredExcerpt(raw.evidenceAlias, raw.excerpt, targetId, [
        ...path,
        "excerpt",
      ]);
      if (!alias) return [];
      if (!excerptContainsMarkValue(raw.excerpt, marksHundredths)) {
        invalidOutput(
          "Provider stated total value does not match its cited evidence excerpt.",
          path,
          "total-not-in-excerpt",
        );
      }
      const status = claim?.(targetId, marksHundredths, [alias], [], raw.excerpt);
      if (status === "doubtful") checkMark(targetId);
      return [
        {
          statedTotal: { marksHundredths, basis: raw.basis },
          alias,
          excerpt: raw.excerpt,
          allocationChecked: status === "matched" || status === "doubtful",
        },
      ];
    });
  }

  const rootId = allocateId();
  const rootStatedTotalLinks = convertStatedTotals(payload.statedTotals, rootId, []);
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

  for (const [sectionIndex, rawSection] of payload.sections.entries()) {
    const sectionPath = ["sections", sectionIndex];
    const sectionId = allocateId();
    const sectionAliases = resolveAliasList(rawSection.evidenceAliases, sectionId, [
      ...sectionPath,
      "evidenceAliases",
    ]);
    recordEntityAnchor(sectionId, sectionAliases);
    const sectionTotals = convertStatedTotals(rawSection.statedTotals, sectionId, sectionPath);

    let answeringPolicy: ExamAnsweringPolicy | undefined;
    let instructions: string | undefined;
    const rawPolicy = rawSection.answeringPolicy;
    if (rawPolicy !== null) {
      const policyPath = [...sectionPath, "answeringPolicy"];
      const policyAlias = resolveAnchoredExcerpt(
        rawPolicy.evidenceAlias,
        rawPolicy.excerpt,
        sectionId,
        [...policyPath, "excerpt"],
      );
      const policyEvidence = policyAlias
        ? {
            sourceReference: { documentId, segmentId: policyAlias.segmentId },
            ...(rawPolicy.excerpt ? { evidenceText: rawPolicy.excerpt } : {}),
          }
        : {};
      if (rawPolicy.mode === "unsupported") {
        issues.push({
          code: "UNSUPPORTED_OPTIONAL_PATTERN",
          severity: "blocking",
          targetId: sectionId,
          message: plainNote(
            rawPolicy.note ?? "Review an unsupported optional answering arrangement.",
            "UNSUPPORTED_OPTIONAL_PATTERN",
            [...policyPath, "note"],
          ),
          ...policyEvidence,
        });
      } else if (policyAlias || rawPolicy.excerpt === null) {
        // A compulsory rule has no count of its own. "Answer all four" states how many were printed.
        const printedCounts = [rawPolicy.offeredCount];
        if (rawPolicy.mode === "all") {
          answeringPolicy = { mode: "all" };
          printedCounts.push(rawPolicy.requiredCount);
        } else {
          if (rawPolicy.requiredCount === null) {
            invalidOutput(
              "Choose answering policy requires a positive integer requiredCount.",
              [...policyPath, "requiredCount"],
              "missing-count",
            );
          }
          answeringPolicy = { mode: "choose", requiredCount: rawPolicy.requiredCount };
        }
        const rule =
          policyAlias && rawPolicy.excerpt
            ? readQuotedRule(evidenceTexts(policyAlias), rawPolicy.excerpt)
            : undefined;
        if (rule && !followsRule(rule, answeringPolicy, rawSection.items.length)) {
          answeringPolicy = undefined;
          issues.push({
            code: "INVALID_CHOICE_RULE",
            severity: "blocking",
            targetId: sectionId,
            message: ANSWERING_RULE_MISMATCH,
            ...policyEvidence,
          });
        } else {
          instructions = rawSection.instructions ?? undefined;
          printedCounts.push((rule?.mode === "all" ? rule.count : rule?.offered) ?? null);
        }
        // One rule quoted for every section covers the whole paper.
        const paperWide = payload.sections.every(
          ({ answeringPolicy: other }) =>
            other?.evidenceAlias === rawPolicy.evidenceAlias &&
            other.excerpt?.replace(/\.$/, "") === rawPolicy.excerpt?.replace(/\.$/, ""),
        );
        const found = [rawSection.items.length];
        if (policyAlias && paperWide)
          found.push(payload.sections.reduce((sum, { items }) => sum + items.length, 0));
        if (printedCounts.some((count) => count !== null && !found.includes(count))) {
          issues.push({
            code: "INVALID_CHOICE_RULE",
            severity: "blocking",
            targetId: sectionId,
            message: QUESTION_COUNT_MISMATCH,
            ...policyEvidence,
          });
        }
      }
    }

    const items: ExamBlueprintCandidateItem[] = [];
    const itemMetas: ProviderConvertedTopItemMeta[] = [];
    const itemIds: string[] = [];
    const numbers = rawSection.items.map((item) =>
      parseTopLevelPrintedQuestionNumber(item.printedLabel),
    );

    for (const [itemIndex, rawItem] of rawSection.items.entries()) {
      countNode();
      const itemPath = [...sectionPath, "items", itemIndex];
      const itemId = allocateId();
      itemIds.push(itemId);
      const itemAliases = resolveAliasList(rawItem.evidenceAliases, itemId, [
        ...itemPath,
        "evidenceAliases",
      ]);
      const labelRecord =
        rawItem.labelEvidenceAlias === null
          ? null
          : resolveAlias(rawItem.labelEvidenceAlias, [...itemPath, "labelExcerpt"]);
      const number = numbers[itemIndex];
      const quotedNumber = rawItem.labelExcerpt
        ?.trim()
        .match(/^(?:(?:q|question)\s*\.?\s*)?(\d+)\b/i)?.[1];
      const quotation =
        compatible &&
        labelRecord &&
        rawItem.labelExcerpt &&
        number === Number(quotedNumber) &&
        numbers.indexOf(number) === numbers.lastIndexOf(number)
          ? originalLabel(labelRecord, rawItem.labelExcerpt)
          : rawItem.labelExcerpt;
      const labelAlias = resolveAnchoredExcerpt(rawItem.labelEvidenceAlias, quotation, itemId, [
        ...itemPath,
        "labelExcerpt",
      ]);
      const labelExcerpt = labelAlias ? quotation : null;
      recordEntityAnchor(itemId, [labelAlias, ...itemAliases]);

      const questionAliases = labelRecord ? [labelRecord, ...itemAliases] : itemAliases;
      if (rawItem.kind === "question") {
        if (rawItem.children.length > 0 || rawItem.statedTotals.length > 0) {
          invalidOutput("Leaf question must not contain child items or stated totals.", itemPath);
        }
        const leaf: ExamBlueprintCandidateLeafSlot = {
          id: itemId,
          kind: "question",
          ...provenMark(rawItem.marksText, itemPath, itemId, questionAliases),
        };
        items.push(leaf);
        itemMetas.push({
          id: itemId,
          kind: "question",
          printedLabel: rawItem.printedLabel,
          labelAlias,
          labelExcerpt,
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
        invalidOutput("Question group must not specify leaf marksText; use statedTotals.", [
          ...itemPath,
          "marksText",
        ]);
      }
      const groupStatedTotals = convertStatedTotals(rawItem.statedTotals, itemId, itemPath);
      const children: ExamBlueprintCandidateSubItem[] = [];
      const descendantAliases: BlueprintEvidenceAliasRecord[] = [];
      const childPrintedLabels: Array<string | null> = [];
      const subGroupsMeta: ProviderConvertedSubGroupMeta[] = [];

      for (const [subIndex, rawSub] of rawItem.children.entries()) {
        countNode();
        const subPath = [...itemPath, "children", subIndex];
        const subId = allocateId();
        const subAliases = resolveAliasList(rawSub.evidenceAliases, subId, [
          ...subPath,
          "evidenceAliases",
        ]);
        recordEntityAnchor(subId, subAliases);
        descendantAliases.push(...subAliases);
        childPrintedLabels.push(rawSub.printedLabel);

        if (rawSub.kind === "question") {
          if (rawSub.children.length > 0 || rawSub.statedTotals.length > 0) {
            invalidOutput(
              "Sub-level leaf question must not contain children or stated totals.",
              subPath,
            );
          }
          const subLeaf: ExamBlueprintCandidateLeafSlot = {
            id: subId,
            kind: "question",
            ...provenMark(rawSub.marksText, subPath, subId, subAliases, questionAliases),
          };
          children.push(subLeaf);
          continue;
        }

        // rawSub.kind === "group" (Level 2 subgroup)
        if (rawSub.marksText !== null) {
          invalidOutput("Subgroup must not specify leaf marksText; use statedTotals.", [
            ...subPath,
            "marksText",
          ]);
        }
        const subTotals = convertStatedTotals(rawSub.statedTotals, subId, subPath);
        const leaves: ExamBlueprintCandidateLeafSlot[] = [];
        const subChildAliases: BlueprintEvidenceAliasRecord[] = [];
        for (const [leafIndex, rawLeaf] of rawSub.children.entries()) {
          countNode();
          const leafPath = [...subPath, "children", leafIndex];
          const leafId = allocateId();
          const leafAliases = resolveAliasList(rawLeaf.evidenceAliases, leafId, [
            ...leafPath,
            "evidenceAliases",
          ]);
          recordEntityAnchor(leafId, leafAliases);
          descendantAliases.push(...leafAliases);
          subChildAliases.push(...leafAliases);
          leaves.push({
            id: leafId,
            kind: "question",
            ...provenMark(rawLeaf.marksText, leafPath, leafId, leafAliases, [
              ...subAliases,
              ...questionAliases,
            ]),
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
        labelExcerpt,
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

  /**
   * Drops the question's own label from a quotation, along with ordinary question marks. The cited
   * entry must open with that label, and nothing after it may be a printed or doubtful mark. A
   * number without punctuation is a label only when words follow it.
   */
  function withoutOwnLabel(
    { excerpt, evidenceAlias }: GeminiBlueprintResponsePayload["uncertainties"][number],
    labelAlias: string | null,
    number: number | undefined,
  ) {
    const quoted = excerpt?.trim() ?? "";
    const record = evidenceAlias === labelAlias ? plan.aliases.get(evidenceAlias ?? "") : undefined;
    if (!record || record.isSupplemental) return quoted;
    const source = record.entry.segment.text.trim();
    const label = /^\d+(?:[.)](?=\s|$)|(?=\s+\p{L}))/u.exec(source)?.[0];
    if (
      !label ||
      Number.parseInt(label, 10) !== number ||
      !quoted.startsWith(label) ||
      !source.startsWith(quoted) ||
      /\p{N}|(?<!\p{L})[?？]|[?？]\s*[\])]|\b(?:marks?|markah|mks?|points?|pts?)\b/iu.test(
        source.slice(label.length),
      )
    )
      return quoted;
    return quoted.slice(label.length).replace(/[?？]/g, "");
  }

  // The wire format can only identify a top-level item, even for a part-level report.
  function reportsAbsentMark(report: GeminiBlueprintResponsePayload["uncertainties"][number]) {
    if (
      report.category !== "missing-marks" ||
      report.targetSectionIndex === null ||
      report.targetItemIndex === null
    )
      return false;
    const item = payload.sections[report.targetSectionIndex]!.items[report.targetItemIndex]!;
    const leaves =
      item.kind === "question"
        ? [item]
        : item.children.flatMap<Pick<typeof item, "marksText" | "evidenceAliases">>((child) =>
            child.kind === "question" ? [child] : child.children,
          );
    const missing = leaves.filter((leaf) => leaf.marksText === null);
    if (!missing.length) return false;

    const number = parseTopLevelPrintedQuestionNumber(item.printedLabel);
    const text = report.message + " | " + withoutOwnLabel(report, item.labelEvidenceAlias, number);
    const label = /\b(?:question|q)\s*\.?\s*(\d+)\b/gi;
    for (const match of text.matchAll(label)) {
      if (Number(match[1]) !== number) return false;
    }
    const remainder = text.replace(label, "");
    for (const match of remainder.matchAll(/\(([a-z])\)/gi)) {
      const part = item.children.find(
        (child) => parseLevel2SubpartLabel(child.printedLabel) === match[1]!.toLowerCase(),
      );
      if (!part || (part.kind === "question" && part.marksText !== null)) return false;
    }
    // A value or a doubtful reading overrides the category. Never infer a mark from prose.
    if (
      /[\d?]|\b(?:unclear|uncertain|unsure|unreadable|illegible|ambiguous|ambiguit\w*|doubt\w*|obscured|blur\w*|faint|smudged|cropped|cut off|invalid|conflict\w*|possibly|possible|may|might|appears?|looks?|read|legible|ocr)\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\s+marks?\b/i.test(
        remainder,
      )
    )
      return false;
    const citations = new Set(missing.flatMap((leaf) => leaf.evidenceAliases));
    if (report.evidenceAlias && item.kind === "question") citations.add(report.evidenceAlias);
    if (item.kind === "question" && item.labelEvidenceAlias) citations.add(item.labelEvidenceAlias);
    for (const alias of citations) {
      const record = plan.aliases.get(alias)!;
      if (record.isSupplemental) return false;
      for (const signal of citedSignals(record.entry, new Map())) {
        if (signal.kind === "allocation" || signal.marks !== undefined) return false;
      }
    }
    return true;
  }

  // Convert provider-reported uncertainties with strict target & alias validation.
  for (const [index, uncertainty] of payload.uncertainties.entries()) {
    const path = ["uncertainties", index];
    if (uncertainty.targetItemIndex !== null && uncertainty.targetSectionIndex === null) {
      invalidOutput("Uncertainty targetItemIndex requires a valid targetSectionIndex.", [
        ...path,
        "targetSectionIndex",
      ]);
    }
    let targetId = rootId;
    if (uncertainty.targetSectionIndex !== null) {
      const targetSection = sections[uncertainty.targetSectionIndex];
      if (!targetSection) {
        invalidOutput("Uncertainty targetSectionIndex is out of range.", [
          ...path,
          "targetSectionIndex",
        ]);
      }
      if (uncertainty.targetItemIndex !== null) {
        const targetItemId =
          sectionItemIds[uncertainty.targetSectionIndex]?.[uncertainty.targetItemIndex];
        if (!targetItemId) {
          invalidOutput("Uncertainty targetItemIndex is out of range.", [
            ...path,
            "targetItemIndex",
          ]);
        }
        targetId = targetItemId;
      } else {
        targetId = targetSection.id;
      }
    }
    const anchor = resolveAnchoredExcerpt(
      uncertainty.evidenceAlias,
      uncertainty.excerpt,
      targetId,
      [...path, "excerpt"],
    );
    const severity: "warning" | "blocking" = ALWAYS_BLOCKING_CATEGORIES.has(uncertainty.category)
      ? "blocking"
      : uncertainty.severity;
    const code = mapUncertaintyCode(uncertainty.category, severity);
    issues.push({
      code,
      severity,
      targetId,
      message: plainNote(uncertainty.message, code, [...path, "message"]),
      ...(reportsAbsentMark(uncertainty) ? { resolution: "enter-mark" as const } : {}),
      ...(anchor
        ? {
            sourceReference: { documentId, segmentId: anchor.segmentId },
            ...(uncertainty.excerpt ? { evidenceText: uncertainty.excerpt } : {}),
          }
        : {}),
    });
  }

  if (unsupportedExcerpts.length > 0 && !flagUnsupportedExcerpts) {
    throw new BlueprintOutputError(
      "Provider supplied an evidence excerpt unsupported by the cited entry.",
      unsupportedExcerpts,
      "Copy each excerpt character for character from the entry it cites. These did not match: " +
        unsupportedExcerpts
          .slice(0, 20)
          .map(({ field, alias }) => `${field} (cites ${alias})`)
          .join(", ") +
        ".",
    );
  }
  for (const targetId of unsupportedTargets) {
    issues.push({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId,
      message: "Check this against the paper. The wording read for it was not found there.",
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
    unsupportedExcerpts,
    rewordedNotes,
  };
}
