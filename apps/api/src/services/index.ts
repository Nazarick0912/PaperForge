export type {
  ExamBlueprintExtractor,
  ExamGenerationService,
  ExtractExamBlueprintInput,
  GenerateExamInput,
  GenerateQuizInput,
  GenerateSlideDeckInput,
  GenerateSlideOutlineInput,
  QuizGenerationService,
  RegenerateExamLeafInput,
  RegenerateQuizQuestionInput,
  RegenerateSlideInput,
  RegenerateSlideSectionInput,
  SlideGenerationService,
} from "./ai/index.js";
export {
  DEC002_NATIVE_PDF_LIMITS,
  SupervisedNativePdfExtractor,
  createNativePdfDocumentExtractor,
  type DocumentExtractionInput,
  type DocumentExtractor,
  type NativePdfExtractionLimitOverrides,
  type NativePdfExtractionLimits,
  type NativePdfExtractorOptions,
} from "./documents/index.js";
export {
  ServiceError,
  type ServiceCallOptions,
  type ServiceErrorCode,
  type ServiceErrorOptions,
} from "./errors.js";
export {
  resolveSourceContext,
  type ResolvedSourceDocumentMetadata,
  type ResolvedSourceEntry,
  type SelectedSourceSegmentEvidence,
  type SelectedSourceStructuredContext,
  type SourceContext,
  type SourceContextIssue,
  type SourceContextIssueCode,
  type SourceContextResolutionResult,
  type UsableExtractionStatus,
} from "./source-context.js";
