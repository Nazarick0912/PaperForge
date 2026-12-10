import type { SourceDocument } from "@paperforge/shared";
import type { ServiceCallOptions } from "../errors.js";
import { PdfExtractionServiceError } from "./errors.js";
import type { DocumentExtractionInput, DocumentExtractor } from "./index.js";
import type {
  ExtractPdfWithVisualAssetsOptions,
  ExtractedPdfWithVisualAssets,
  SupervisedNativePdfExtractor,
} from "./pdf/supervisor.js";
import type { PreparedOfficeVisuals } from "./office/visual-staging.js";
import type { SupervisedNativeOfficeExtractor } from "./office/supervisor.js";

export interface CompositeNativeExtractorOptions {
  readonly pdf: Pick<
    SupervisedNativePdfExtractor,
    "extract" | "extractWithVisualAssets" | "active"
  >;
  readonly office: Pick<
    SupervisedNativeOfficeExtractor,
    "extract" | "prepareWithVisualAssets" | "active"
  >;
}

/**
 * Format-aware native document extractor that routes PDF and Office (`docx`, later `pptx`)
 * through their respective supervised workers while enforcing a single global active-worker
 * boundary across native PDF, hybrid PDF, and native Office workflows (`maxActiveNativeWorkers = 1`).
 */
export class CompositeNativeDocumentExtractor implements DocumentExtractor {
  private readonly pdf: CompositeNativeExtractorOptions["pdf"];
  private readonly office: CompositeNativeExtractorOptions["office"];
  private activeLock = false;

  constructor(options: CompositeNativeExtractorOptions) {
    this.pdf = options.pdf;
    this.office = options.office;
  }

  get active(): boolean {
    return this.activeLock || this.pdf.active || this.office.active;
  }

  async extract(
    input: DocumentExtractionInput,
    options?: ServiceCallOptions,
  ): Promise<SourceDocument> {
    if (this.active) {
      throw new PdfExtractionServiceError(
        "PROVIDER_UNAVAILABLE",
        "A native extraction worker is already active; overlapping extraction workers are not permitted.",
        { retryable: true, extractionReason: "WORKER_BUSY" },
      );
    }

    this.activeLock = true;
    try {
      if (input.format === "pdf") {
        return await this.pdf.extract(input, options);
      }
      if (input.format === "docx" || input.format === "pptx") {
        return await this.office.extract(input, options);
      }
      throw new PdfExtractionServiceError(
        "UNSUPPORTED_FORMAT",
        `Format "${String(input.format)}" is not yet supported for native extraction.`,
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    } finally {
      this.activeLock = false;
    }
  }

  async prepareOfficeVisuals(
    input: DocumentExtractionInput,
    options: ServiceCallOptions & { readonly stagingRootDir: string },
  ): Promise<PreparedOfficeVisuals> {
    if (this.active) {
      throw new PdfExtractionServiceError(
        "PROVIDER_UNAVAILABLE",
        "A native extraction worker is already active; overlapping extraction workers are not permitted.",
        { retryable: true, extractionReason: "WORKER_BUSY" },
      );
    }
    this.activeLock = true;
    try {
      return await this.office.prepareWithVisualAssets(input, options);
    } finally {
      this.activeLock = false;
    }
  }

  async extractWithVisualAssets(
    input: DocumentExtractionInput,
    options: ExtractPdfWithVisualAssetsOptions,
  ): Promise<ExtractedPdfWithVisualAssets> {
    if (input.format !== "pdf") {
      throw new PdfExtractionServiceError(
        "UNSUPPORTED_FORMAT",
        `Hybrid visual extraction is only supported for PDF documents (received "${String(input.format)}").`,
        { extractionReason: "INPUT_VALIDATION_FAILED" },
      );
    }

    if (this.active) {
      throw new PdfExtractionServiceError(
        "PROVIDER_UNAVAILABLE",
        "A native extraction worker is already active; overlapping extraction workers are not permitted.",
        { retryable: true, extractionReason: "WORKER_BUSY" },
      );
    }

    this.activeLock = true;
    try {
      return await this.pdf.extractWithVisualAssets(input, options);
    } finally {
      this.activeLock = false;
    }
  }
}

export function createCompositeNativeDocumentExtractor(
  options: CompositeNativeExtractorOptions,
): CompositeNativeDocumentExtractor {
  return new CompositeNativeDocumentExtractor(options);
}
