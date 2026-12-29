import { z } from "zod";
import type { MarkUnits } from "./assessment.js";
import { normalizeUuid } from "./source-primitives.js";

export const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

// Factories, not shared constants: JSON Schema output with `reused: "ref"` depends on instance
// identity, so each domain owns its own instance.
export function createUuidV4Schema() {
  return z.uuid({
    version: "v4",
    error: "Identifier must be a valid UUID v4",
  });
}

export function createPositiveSafeIntegerSchema() {
  return z.int("Value must be a safe integer").positive("Value must be a positive safe integer");
}

export function toBigIntPositiveSafeInteger(value: unknown): bigint | null {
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
    const units = toBigIntPositiveSafeInteger(value);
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

export function deepClonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item)) as unknown as T;
  }

  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = deepClonePlain(entry);
    }
    return copy as T;
  }

  return value;
}

export function formatZodPath(path: ReadonlyArray<PropertyKey>): string {
  let formatted = "";

  for (const segment of path) {
    if (typeof segment === "number") {
      formatted += `[${segment}]`;
    } else {
      const text = String(segment);
      formatted += formatted.length === 0 ? text : `.${text}`;
    }
  }

  return formatted;
}
