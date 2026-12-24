import type {
  ExamAssessment,
  ExamBlueprint,
  ExamBlueprintCandidate,
  ExamLeafQuestion,
  QuizAssessment,
  QuizGenerationConfig,
  QuizQuestion,
  Slide,
  SlideDeck,
  SlideGenerationConfig,
  SlideOutline,
  SlideSection,
  SlideThemeId,
} from "@paperforge/shared";
import type { ServiceCallOptions } from "../errors.js";
import type { SourceContext } from "../source-context.js";

// --- Module 1: Examination ---

export interface ExtractExamBlueprintInput {
  /** Permitted structural source context (past-year paper, distinct from instructional sources). */
  readonly structuralSources: SourceContext;
  readonly guidance?: string;
}

/**
 * Past-paper structural extraction contract supporting heuristic, AI-assisted, or hybrid
 * implementations without auto-promoting candidates into confirmed `ExamBlueprint`s.
 */
export interface ExamBlueprintExtractor {
  extractBlueprintCandidate(
    input: ExtractExamBlueprintInput,
    options?: ServiceCallOptions,
  ): Promise<ExamBlueprintCandidate>;
}

export interface GenerateExamInput {
  readonly blueprint: ExamBlueprint;
  readonly instructionalSources: SourceContext;
}

export interface RegenerateExamLeafInput {
  readonly assessment: ExamAssessment;
  readonly targetQuestionId: string;
  readonly blueprint?: ExamBlueprint;
  readonly instructionalSources: SourceContext;
  readonly instruction?: string;
}

/**
 * Examination generation and selective leaf regeneration service boundary.
 * Implementations must not mutate caller-owned domain inputs or source context.
 */
export interface ExamGenerationService {
  generateExam(input: GenerateExamInput, options?: ServiceCallOptions): Promise<ExamAssessment>;
  regenerateExamLeaf(
    input: RegenerateExamLeafInput,
    options?: ServiceCallOptions,
  ): Promise<ExamLeafQuestion>;
}

// --- Module 2: Quiz ---

export interface GenerateQuizInput {
  readonly config: QuizGenerationConfig;
  readonly instructionalSources: SourceContext;
}

export interface RegenerateQuizQuestionInput {
  readonly assessment: QuizAssessment;
  readonly targetQuestionId: string;
  readonly config?: QuizGenerationConfig;
  readonly instructionalSources: SourceContext;
  readonly instruction?: string;
}

/**
 * Educator-authoring quiz generation and individual question regeneration boundary.
 * Implementations must not mutate caller-owned domain inputs or source context.
 */
export interface QuizGenerationService {
  generateQuiz(input: GenerateQuizInput, options?: ServiceCallOptions): Promise<QuizAssessment>;
  regenerateQuizQuestion(
    input: RegenerateQuizQuestionInput,
    options?: ServiceCallOptions,
  ): Promise<QuizQuestion>;
}

// --- Module 4: Slides ---

export interface GenerateSlideOutlineInput {
  readonly config: SlideGenerationConfig;
  readonly instructionalSources: SourceContext;
}

export interface GenerateSlideDeckInput {
  /** The slides to write now. This can be part of a longer deck. */
  readonly outline: SlideOutline;
  /** Titles of the deck's other slides, so a part does not repeat them. */
  readonly otherSlides?: readonly string[];
  readonly theme: SlideThemeId;
  readonly instructionalSources: SourceContext;
}

export interface RegenerateSlideInput {
  readonly deck: SlideDeck;
  readonly targetSlideId: string;
  readonly outline?: SlideOutline;
  readonly instructionalSources: SourceContext;
  readonly instruction?: string;
}

export interface RegenerateSlideSectionInput {
  readonly deck: SlideDeck;
  readonly targetSectionId: string;
  readonly outline?: SlideOutline;
  readonly instructionalSources: SourceContext;
  readonly instruction?: string;
}

/**
 * Two-stage slide outline/deck generation and selective slide/section regeneration boundary.
 * Implementations must not mutate caller-owned domain inputs or source context.
 */
export interface SlideGenerationService {
  generateSlideOutline(
    input: GenerateSlideOutlineInput,
    options?: ServiceCallOptions,
  ): Promise<SlideOutline>;
  generateSlideDeck(
    input: GenerateSlideDeckInput,
    options?: ServiceCallOptions,
  ): Promise<SlideDeck>;
  regenerateSlide(input: RegenerateSlideInput, options?: ServiceCallOptions): Promise<Slide>;
  regenerateSlideSection(
    input: RegenerateSlideSectionInput,
    options?: ServiceCallOptions,
  ): Promise<SlideSection>;
}
