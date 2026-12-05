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
export type { DocumentExtractionInput, DocumentExtractor } from "./documents/index.js";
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
