import { createHash } from "node:crypto";
import type { SourceReference } from "@paperforge/shared";
import { ServiceError } from "../errors.js";

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const fieldValue = record[key];
    if (fieldValue === undefined) {
      continue;
    }
    entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(fieldValue)}`);
  }
  return `{${entries.join(",")}}`;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeReference(reference: SourceReference): SourceReference {
  return reference.segmentId !== undefined
    ? Object.freeze({
        documentId: reference.documentId.toLowerCase(),
        segmentId: reference.segmentId.toLowerCase(),
      })
    : Object.freeze({
        documentId: reference.documentId.toLowerCase(),
      });
}

export function areCanonicalSelectionsEqual(
  actual: readonly SourceReference[],
  expected: readonly SourceReference[],
): boolean {
  if (actual.length !== expected.length) {
    return false;
  }
  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i]!;
    const b = expected[i]!;
    if (
      a.documentId.toLowerCase() !== b.documentId.toLowerCase() ||
      (a.segmentId?.toLowerCase() ?? null) !== (b.segmentId?.toLowerCase() ?? null)
    ) {
      return false;
    }
  }
  return true;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Outbound request checks whose error messages start with `operationLabel`. */
export function createPlainDataGuards(operationLabel: string) {
  function assertOwnDataPropertiesOnly(record: Record<string, unknown>, label: string): void {
    if (Object.getOwnPropertySymbols(record).length > 0) {
      throw new ServiceError(
        "INVALID_INPUT",
        `${operationLabel} ${label} must not contain symbol properties.`,
      );
    }
    for (const key of Object.keys(record)) {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (
        descriptor === undefined ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        throw new ServiceError(
          "INVALID_INPUT",
          `${operationLabel} ${label} must contain plain data properties only (property "${key}" rejected).`,
        );
      }
    }
  }

  function clonePlainJsonValue(value: unknown, seen: Set<unknown>, depth: number): unknown {
    if (depth > 32) {
      throw new ServiceError(
        "INVALID_INPUT",
        `${operationLabel} responseJsonSchema exceeds maximum allowed nesting depth.`,
      );
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new ServiceError(
          "INVALID_INPUT",
          `${operationLabel} responseJsonSchema must not contain non-finite numbers.`,
        );
      }
      return value;
    }
    if (Array.isArray(value)) {
      if (seen.has(value)) {
        throw new ServiceError(
          "INVALID_INPUT",
          `${operationLabel} responseJsonSchema must not contain circular references.`,
        );
      }
      seen.add(value);
      const cloned = value.map((item) => {
        if (item === undefined) {
          throw new ServiceError(
            "INVALID_INPUT",
            `${operationLabel} responseJsonSchema arrays must not contain undefined elements.`,
          );
        }
        return clonePlainJsonValue(item, seen, depth + 1);
      });
      seen.delete(value);
      return cloned;
    }
    if (isPlainRecord(value)) {
      if (seen.has(value)) {
        throw new ServiceError(
          "INVALID_INPUT",
          `${operationLabel} responseJsonSchema must not contain circular references.`,
        );
      }
      assertOwnDataPropertiesOnly(value, "responseJsonSchema");
      seen.add(value);
      const cloned: Record<string, unknown> = {};
      for (const key of Object.keys(value)) {
        const prop = value[key];
        if (prop === undefined) {
          throw new ServiceError(
            "INVALID_INPUT",
            `${operationLabel} responseJsonSchema must not contain undefined property "${key}".`,
          );
        }
        cloned[key] = clonePlainJsonValue(prop, seen, depth + 1);
      }
      seen.delete(value);
      return cloned;
    }
    throw new ServiceError(
      "INVALID_INPUT",
      `${operationLabel} responseJsonSchema must contain plain JSON values only.`,
    );
  }

  return { assertOwnDataPropertiesOnly, clonePlainJsonValue };
}
