import type { Assessment } from "@paperforge/shared";
import { ServiceError, type ServiceCallOptions } from "../errors.js";

export function generationBudgetMs(timeoutMs = 120_000) {
  return Math.min(2 * timeoutMs, 300_000);
}

// Leave five seconds for saving and another five before the studio stops waiting.
export function generationDeadlineMs(timeoutMs?: number) {
  return generationBudgetMs(timeoutMs) + 5000;
}

export function checkGenerationCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ServiceError("CANCELLED", "Educational generation was cancelled.");
  }
}

/** Normalize both synchronous adapter failures and asynchronous rejection. */
export async function invokeGeneration<T>(
  operation: (adapterOptions?: ServiceCallOptions) => Promise<T>,
  signal?: AbortSignal,
  failureMessage = "Educational generation failed.",
): Promise<T> {
  checkGenerationCancellation(signal);
  try {
    const output = await operation(signal === undefined ? undefined : { signal });
    checkGenerationCancellation(signal);
    return output;
  } catch (cause) {
    checkGenerationCancellation(signal);
    if (cause instanceof ServiceError) throw cause;
    throw new ServiceError("INTERNAL_ERROR", failureMessage, { cause });
  }
}

// Expanded citations repeat across questions. Reserve half the editor's 16 MiB limit for edits.
export function checkAssessmentSize(value: Assessment, label: string) {
  const contentBytes = (value.kind === "quiz" ? 256 : 512) * 1024;
  checkGenerationOutputSize(value, 8 * 1024 * 1024, label);
  const content = JSON.stringify(value, (key, item: unknown) =>
    key === "sourceReferences" ? [] : item,
  );
  if (Buffer.byteLength(content) > contentBytes)
    throw new ServiceError("INVALID_OUTPUT", label + " exceeds the content limit.");
}

export function checkGenerationOutputSize(value: unknown, maxBytes: number, label: string): void {
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > maxBytes) {
    throw new ServiceError(
      "INVALID_OUTPUT",
      `${label} exceeds the ${maxBytes / 1024} KiB output limit.`,
    );
  }
}

export function textParagraphs(...texts: string[]) {
  return {
    blocks: texts.map((text) => ({
      type: "paragraph" as const,
      inlines: [{ type: "text" as const, text }],
    })),
  };
}

/** Display a bounded verbatim excerpt with a visible omission marker. */
export function textExcerpt(text: string, length: number): string {
  const trimmed = text.trimStart();
  const excerpt = Array.from(trimmed).slice(0, length).join("");
  return excerpt.length < trimmed.length ? `${excerpt.trimEnd()}…` : trimmed;
}
