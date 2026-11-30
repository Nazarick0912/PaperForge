import type { SourceDocument, SourceDocumentFormat } from "@paperforge/shared";
import type { ServiceCallOptions } from "../errors.js";

export interface DocumentExtractionInput {
  /** Untrusted original display filename (never a trusted filesystem path or storage key). */
  readonly fileName: string;
  /** Declared supported document format ("pdf" | "docx" | "pptx"). */
  readonly format: SourceDocumentFormat;
  /** Caller-owned binary document bytes (compatible with Node Buffer via Uint8Array). */
  readonly content: Uint8Array;
}

/**
 * Provider-independent document extraction boundary.
 * Implementations must not mutate `input.content`, must validate extracted results
 * against `SourceDocumentSchema`, and must mint fresh snapshot and segment UUID v4s.
 */
export interface DocumentExtractor {
  extract(input: DocumentExtractionInput, options?: ServiceCallOptions): Promise<SourceDocument>;
}
