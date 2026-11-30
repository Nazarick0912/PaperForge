import { z } from "zod";
import type { MarkUnits } from "../assessment.js";

export const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function nonWhitespaceString(message: string) {
  return z
    .string()
    .min(1, message)
    .refine((value) => value.trim().length > 0, message);
}

export function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

export const UuidV4Schema = z.uuid({
  version: "v4",
  error: "Identifier must be a valid UUID v4",
});

export const PositiveSafeIntegerSchema = z
  .int("Value must be a safe integer")
  .positive("Value must be a positive safe integer");

export function toBigIntMarkUnits(value: unknown): bigint | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }

  return BigInt(value);
}

export function toSafeMarkUnits(total: bigint): MarkUnits | null {
  if (total < 1n || total > MAX_SAFE_INTEGER_BIGINT) {
    return null;
  }

  return Number(total);
}

export function sumPositiveMarkUnitsBigInt(
  values: readonly unknown[],
): { ok: true; total: bigint; safe: MarkUnits | null } | { ok: false } {
  let total = 0n;

  for (const value of values) {
    const units = toBigIntMarkUnits(value);
    if (units === null) {
      return { ok: false };
    }
    total += units;
  }

  return {
    ok: true,
    total,
    safe: toSafeMarkUnits(total),
  };
}

export type MarkCalculableLeaf = {
  readonly id: string;
  readonly kind: "question";
  readonly marksHundredths: number;
};

export type MarkCalculableGroup = {
  readonly id: string;
  readonly kind: "group";
  readonly children: readonly MarkCalculableNode[];
};

export type MarkCalculableNode = MarkCalculableLeaf | MarkCalculableGroup;

export type MarkCalculableAnsweringPolicy =
  { readonly mode: "all" } | { readonly mode: "choose"; readonly requiredCount: number };

export type MarkCalculableSection = {
  readonly id: string;
  readonly answeringPolicy: MarkCalculableAnsweringPolicy;
  readonly items: readonly MarkCalculableNode[];
};

export type MarkCalculableExam = {
  readonly sections: readonly MarkCalculableSection[];
};

export type ExamMarksSummary = {
  offeredMarksHundredths: MarkUnits;
  requiredMarksHundredths: MarkUnits;
  sections: Array<{
    sectionId: string;
    offeredMarksHundredths: MarkUnits;
    requiredMarksHundredths: MarkUnits;
  }>;
  nodes: Array<{
    nodeId: string;
    marksHundredths: MarkUnits;
  }>;
};

export type NodeMarksComputationResult =
  { ok: true; total: bigint } | { ok: false; reason: "invalid" | "overflow" };

export function computeNodeMarksBigInt(
  node: MarkCalculableNode,
  nodeSummaries?: Array<{ nodeId: string; marksHundredths: MarkUnits }>,
): NodeMarksComputationResult {
  if (node.kind === "question") {
    const units = toBigIntMarkUnits(node.marksHundredths);
    if (units === null) {
      return { ok: false, reason: "invalid" };
    }

    if (nodeSummaries !== undefined) {
      nodeSummaries.push({
        nodeId: node.id,
        marksHundredths: Number(units),
      });
    }

    return { ok: true, total: units };
  }

  // Reserve pre-order slot so groups appear before their descendants in depth-first pre-order.
  const groupSummaryIndex = nodeSummaries !== undefined ? nodeSummaries.length : -1;
  if (nodeSummaries !== undefined) {
    nodeSummaries.push({
      nodeId: node.id,
      marksHundredths: 1,
    });
  }

  let total = 0n;
  for (const child of node.children) {
    const childResult = computeNodeMarksBigInt(child, nodeSummaries);
    if (!childResult.ok) {
      return childResult;
    }
    total += childResult.total;
  }

  const safeTotal = toSafeMarkUnits(total);
  if (safeTotal === null) {
    return { ok: false, reason: total === 0n ? "invalid" : "overflow" };
  }

  if (nodeSummaries !== undefined && groupSummaryIndex >= 0) {
    const entry = nodeSummaries[groupSummaryIndex];
    if (entry) {
      entry.marksHundredths = safeTotal;
    }
  }

  return { ok: true, total };
}

export type SectionMarksComputationResult =
  | { ok: true; offered: bigint; required: bigint }
  | {
      ok: false;
      reason:
        | "invalid"
        | "overflow-node"
        | "overflow-offered"
        | "overflow-required"
        | "invalid-choice-count"
        | "unequal-optional-marks";
      mismatchItemIndex?: number;
    };

export function computeSectionMarksBigInt(
  section: MarkCalculableSection,
  nodeSummaries?: Array<{ nodeId: string; marksHundredths: MarkUnits }>,
): SectionMarksComputationResult {
  if (section.items.length === 0) {
    return { ok: false, reason: "invalid" };
  }

  const topLevelTotals: bigint[] = [];
  let offered = 0n;

  for (const item of section.items) {
    const itemResult = computeNodeMarksBigInt(item, nodeSummaries);
    if (!itemResult.ok) {
      return {
        ok: false,
        reason: itemResult.reason === "overflow" ? "overflow-node" : "invalid",
      };
    }

    topLevelTotals.push(itemResult.total);
    offered += itemResult.total;
  }

  if (section.answeringPolicy.mode === "choose") {
    const requiredCount = section.answeringPolicy.requiredCount;
    if (
      typeof requiredCount !== "number" ||
      !Number.isSafeInteger(requiredCount) ||
      requiredCount <= 0 ||
      requiredCount >= section.items.length
    ) {
      return { ok: false, reason: "invalid-choice-count" };
    }

    const expectedItemMarks = topLevelTotals[0];
    if (expectedItemMarks === undefined) {
      return { ok: false, reason: "invalid" };
    }

    for (let index = 1; index < topLevelTotals.length; index += 1) {
      if (topLevelTotals[index] !== expectedItemMarks) {
        return {
          ok: false,
          reason: "unequal-optional-marks",
          mismatchItemIndex: index,
        };
      }
    }

    if (toSafeMarkUnits(offered) === null) {
      return { ok: false, reason: "overflow-offered" };
    }

    const required = expectedItemMarks * BigInt(requiredCount);
    if (toSafeMarkUnits(required) === null) {
      return { ok: false, reason: "overflow-required" };
    }

    return { ok: true, offered, required };
  }

  if (toSafeMarkUnits(offered) === null) {
    return { ok: false, reason: "overflow-offered" };
  }

  return { ok: true, offered, required: offered };
}

export function computeExamMarksSummaryOrThrow(exam: MarkCalculableExam): ExamMarksSummary {
  if (!Array.isArray(exam.sections) || exam.sections.length === 0) {
    throw new RangeError("Examination must contain at least one section");
  }

  const sections: ExamMarksSummary["sections"] = [];
  const nodes: ExamMarksSummary["nodes"] = [];
  let paperOffered = 0n;
  let paperRequired = 0n;

  for (const section of exam.sections) {
    const sectionResult = computeSectionMarksBigInt(section, nodes);
    if (!sectionResult.ok) {
      switch (sectionResult.reason) {
        case "overflow-node":
        case "overflow-offered":
        case "overflow-required":
          throw new RangeError(
            `Aggregate mark calculation overflowed safe integer range in section "${section.id}"`,
          );
        case "invalid-choice-count":
          throw new RangeError(
            `Invalid optional selection count in section "${section.id}": requiredCount must satisfy 1 <= requiredCount < items.length`,
          );
        case "unequal-optional-marks":
          throw new RangeError(
            `Optional section "${section.id}" requires equal derived total marks across all top-level items`,
          );
        default:
          throw new RangeError(
            `Invalid mark allocation or structure encountered in section "${section.id}"`,
          );
      }
    }

    const offeredMarksHundredths = toSafeMarkUnits(sectionResult.offered);
    const requiredMarksHundredths = toSafeMarkUnits(sectionResult.required);

    if (offeredMarksHundredths === null || requiredMarksHundredths === null) {
      throw new RangeError(
        `Section "${section.id}" totals exceed the JavaScript safe integer range`,
      );
    }

    sections.push({
      sectionId: section.id,
      offeredMarksHundredths,
      requiredMarksHundredths,
    });

    paperOffered += sectionResult.offered;
    paperRequired += sectionResult.required;
  }

  const offeredMarksHundredths = toSafeMarkUnits(paperOffered);
  const requiredMarksHundredths = toSafeMarkUnits(paperRequired);

  if (offeredMarksHundredths === null || requiredMarksHundredths === null) {
    throw new RangeError("Total examination marks exceed the JavaScript safe integer range");
  }

  return {
    offeredMarksHundredths,
    requiredMarksHundredths,
    sections,
    nodes,
  };
}

export function recordUniqueEntityId(
  seenIds: Map<string, string>,
  id: string,
  label: string,
  path: Array<string | number>,
  ctx: z.RefinementCtx,
): boolean {
  if (typeof id !== "string") {
    return false;
  }

  const normalized = normalizeUuid(id);
  const existingLabel = seenIds.get(normalized);
  if (existingLabel !== undefined) {
    ctx.addIssue({
      code: "custom",
      path,
      message: `Duplicate identifier "${id}" on ${label} collides with ${existingLabel}`,
    });
    return false;
  }

  seenIds.set(normalized, label);
  return true;
}

export function formatZodPath(path: ReadonlyArray<PropertyKey>): string {
  let formatted = "";

  for (const segment of path) {
    if (typeof segment === "number") {
      formatted += `[${segment}]`;
    } else if (typeof segment === "string") {
      formatted += formatted.length === 0 ? segment : `.${segment}`;
    } else {
      const symbolText = String(segment);
      formatted += formatted.length === 0 ? symbolText : `.${symbolText}`;
    }
  }

  return formatted;
}
