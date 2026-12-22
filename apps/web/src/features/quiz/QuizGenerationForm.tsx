import { useState, type SubmitEvent } from "react";

import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  QuizGenerationConfigSchema,
  QuizQuestionKindSchema,
  parseMarkUnits,
  type CognitiveLevel,
  type QuizGenerationConfig,
  type QuizQuestionKind,
  type SourceReference,
} from "@paperforge/shared";

import { Button } from "../../components/ui/Button";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import {
  GENERATOR_CHECK_FAILED,
  type GenerationProvider,
} from "../../lib/api/use-generation-provider";
import { QUIZ_QUESTION_KIND_LABELS } from "./quizQuestionLabels";
import { QuizSourcePicker } from "./QuizSourcePicker";

const EMPTY_QUESTION_COUNTS: Record<QuizQuestionKind, string> = {
  mcq: "",
  trueFalse: "",
  fillInBlank: "",
  shortAnswer: "",
};

const DEMO_SOURCE: { label: string; reference: SourceReference } = {
  label: "Introduction to Biology (synthetic demo source)",
  reference: { documentId: "7c1dfad0-3b62-4d89-9d7c-5c82c0886d21" },
};

type QuizGenerationMode = "demo" | "real-source";

interface QuizGenerationFormProps {
  provider?: GenerationProvider;
  onRetryProvider?: () => void;
  onGenerateMockQuiz?: (config: QuizGenerationConfig) => void;
  onModeChange?: (mode: QuizGenerationMode) => void;
  onGenerateRealQuiz?: (config: QuizGenerationConfig) => void;
  onRealSettingsChange?: () => void;
  isGeneratingRealQuiz?: boolean;
  onCancelRealQuiz?: () => void;
}

export function QuizGenerationForm({
  provider = { kind: "mock" },
  onRetryProvider,
  onGenerateMockQuiz,
  onModeChange,
  onGenerateRealQuiz,
  onRealSettingsChange,
  isGeneratingRealQuiz = false,
  onCancelRealQuiz,
}: QuizGenerationFormProps) {
  const canGenerate = provider.kind === "mock" || provider.kind === "openai-compatible";
  const [mode, setMode] = useState<QuizGenerationMode>("demo");
  const [sourceReferences, setSourceReferences] = useState<readonly SourceReference[]>([]);
  const [title, setTitle] = useState("");
  const [questionCounts, setQuestionCounts] = useState(EMPTY_QUESTION_COUNTS);
  const [cognitiveLevels, setCognitiveLevels] = useState<CognitiveLevel[]>([]);
  const [targetDifficulty, setTargetDifficulty] = useState("");
  const [defaultMarksText, setDefaultMarksText] = useState("");
  const [validation, setValidation] = useState<ReturnType<
    typeof QuizGenerationConfigSchema.safeParse
  > | null>(null);

  const issues = validation?.success === false ? validation.error.issues : [];
  const titleError = issues.find(({ path }) => path[0] === "title")?.message;
  const sourceError = issues.find(({ path }) => path[0] === "sourceReferences")?.message;
  const countsError = issues.find(
    ({ path }) => path[0] === "questionCounts" && path.length === 1,
  )?.message;
  const cognitiveLevelsError = issues.find(({ path }) => path[0] === "cognitiveLevels")?.message;
  const difficultyError = issues.find(({ path }) => path[0] === "targetDifficulty")?.message;

  const marksText = defaultMarksText.trim();
  const parsedDefaultMarks = marksText === "" ? undefined : parseMarkUnits(marksText);

  const marksIssue = issues.find(({ path }) => path[0] === "defaultMarksHundredths");
  const marksError =
    marksIssue && parsedDefaultMarks === null
      ? "Enter a positive mark value with up to two decimal places within the supported range."
      : marksIssue?.message;

  function updateMode(nextMode: QuizGenerationMode) {
    setMode(nextMode);
    setValidation(null);
    onModeChange?.(nextMode);
  }

  function invalidateSettings() {
    setValidation(null);

    if (mode === "real-source") {
      onRealSettingsChange?.();
    }
  }

  function updateSourceReferences(nextReferences: readonly SourceReference[]) {
    setSourceReferences(nextReferences);
    invalidateSettings();
  }

  function updateQuestionCount(kind: QuizQuestionKind, value: string) {
    setQuestionCounts((current) => ({ ...current, [kind]: value }));
    invalidateSettings();
  }

  function updateCognitiveLevel(level: CognitiveLevel, checked: boolean) {
    setCognitiveLevels((current) =>
      checked ? [...current, level] : current.filter((value) => value !== level),
    );
    invalidateSettings();
  }

  function validateSettings(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    const requestedCounts: QuizGenerationConfig["questionCounts"] = {};

    for (const kind of QuizQuestionKindSchema.options) {
      const text = questionCounts[kind].trim();

      if (text === "") {
        continue;
      }

      requestedCounts[kind] = /^[+-]?\d+$/.test(text) ? Number(text) : Number.NaN;
    }

    const config = {
      title: title.trim(),
      sourceReferences: mode === "demo" ? [DEMO_SOURCE.reference] : sourceReferences,
      questionCounts: requestedCounts,
      ...(cognitiveLevels.length > 0 ? { cognitiveLevels } : {}),
      ...(targetDifficulty === "" ? {} : { targetDifficulty }),
      ...(parsedDefaultMarks === undefined ? {} : { defaultMarksHundredths: parsedDefaultMarks }),
    };

    setValidation(QuizGenerationConfigSchema.safeParse(config));
  }

  return (
    <Card>
      <CardHeader>
        <h2 id="quiz-configuration-heading" className="text-base font-semibold text-pf-text">
          Quiz configuration
        </h2>
      </CardHeader>

      <CardContent>
        <form
          aria-labelledby="quiz-configuration-heading"
          className="space-y-5"
          noValidate
          onSubmit={validateSettings}
        >
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-pf-text">Generation mode</legend>

            <label className="flex items-center gap-2 text-sm text-pf-text">
              <input
                type="radio"
                name="quiz-generation-mode"
                checked={mode === "demo"}
                onChange={() => updateMode("demo")}
              />
              Demo mode
            </label>

            <label className="flex items-center gap-2 text-sm text-pf-text">
              <input
                type="radio"
                name="quiz-generation-mode"
                checked={mode === "real-source"}
                onChange={() => updateMode("real-source")}
              />
              Real-source mode
            </label>
          </fieldset>

          <fieldset
            className="space-y-2"
            aria-describedby={sourceError ? "quiz-source-error" : undefined}
          >
            <legend className="text-sm font-medium text-pf-text">Instructional sources</legend>

            {mode === "demo" ? (
              <p className="text-sm text-pf-text">
                <strong>Instructional source:</strong> {DEMO_SOURCE.label}
              </p>
            ) : (
              <>
                <p className="text-sm text-pf-muted">
                  {provider.kind === "mock"
                    ? "Generate a deterministic quiz draft from saved native instructional text."
                    : "Generate a quiz draft from saved native instructional text."}{" "}
                  Each request supports up to 32 native-text segments and 24,000 UTF-16 code units
                  across the selected sources. For large documents, choose a smaller set of
                  individual segments.
                </p>

                <QuizSourcePicker references={sourceReferences} onChange={updateSourceReferences} />
              </>
            )}

            {sourceError && (
              <p id="quiz-source-error" className="text-sm text-pf-error">
                {sourceError}
              </p>
            )}
          </fieldset>

          <div className="space-y-1">
            <label htmlFor="quiz-title" className="block text-sm font-medium text-pf-text">
              Quiz title
            </label>

            <Input
              id="quiz-title"
              required
              value={title}
              hasError={Boolean(titleError)}
              aria-describedby={titleError ? "quiz-title-error" : undefined}
              onChange={(event) => {
                setTitle(event.currentTarget.value);
                invalidateSettings();
              }}
            />

            {titleError && (
              <p id="quiz-title-error" className="text-sm text-pf-error">
                {titleError}
              </p>
            )}
          </div>

          <fieldset
            className="space-y-2"
            aria-describedby={
              countsError ? "quiz-counts-hint quiz-counts-error" : "quiz-counts-hint"
            }
          >
            <legend className="text-sm font-medium text-pf-text">Question counts</legend>

            <p id="quiz-counts-hint" className="text-sm text-pf-muted">
              Enter whole numbers greater than zero. Leave a count blank to skip that question type.
            </p>

            {countsError && (
              <p id="quiz-counts-error" className="text-sm text-pf-error">
                {countsError}
              </p>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              {QuizQuestionKindSchema.options.map((kind) => {
                const hasError = issues.some(
                  ({ path }) => path[0] === "questionCounts" && path[1] === kind,
                );

                const errorId = `quiz-count-${kind}-error`;

                return (
                  <div key={kind} className="space-y-1">
                    <label
                      htmlFor={`quiz-count-${kind}`}
                      className="block text-sm font-medium text-pf-text"
                    >
                      {QUIZ_QUESTION_KIND_LABELS[kind]}
                    </label>

                    <Input
                      id={`quiz-count-${kind}`}
                      inputMode="numeric"
                      aria-describedby={
                        hasError ? `quiz-counts-hint ${errorId}` : "quiz-counts-hint"
                      }
                      value={questionCounts[kind]}
                      hasError={hasError}
                      onChange={(event) => updateQuestionCount(kind, event.currentTarget.value)}
                    />

                    {hasError && (
                      <p id={errorId} className="text-sm text-pf-error">
                        Enter a whole number greater than zero within the supported range.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>

          <fieldset
            className="space-y-2"
            aria-describedby={cognitiveLevelsError ? "quiz-cognitive-levels-error" : undefined}
          >
            <legend className="text-sm font-medium text-pf-text">
              Cognitive levels (optional)
            </legend>

            {cognitiveLevelsError && (
              <p id="quiz-cognitive-levels-error" className="text-sm text-pf-error">
                {cognitiveLevelsError}
              </p>
            )}

            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {CognitiveLevelSchema.options.map((level) => (
                <label key={level} className="flex items-center gap-2 text-sm text-pf-text">
                  <input
                    type="checkbox"
                    checked={cognitiveLevels.includes(level)}
                    onChange={(event) => updateCognitiveLevel(level, event.currentTarget.checked)}
                  />
                  <span className="capitalize">{level}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="quiz-difficulty" className="block text-sm font-medium text-pf-text">
                Target difficulty (optional)
              </label>

              <select
                id="quiz-difficulty"
                className={`block w-full rounded-lg border bg-pf-surface px-3 py-2 text-sm text-pf-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary ${difficultyError ? "border-pf-error" : "border-pf-border"}`}
                value={targetDifficulty}
                aria-invalid={difficultyError ? true : undefined}
                aria-describedby={
                  difficultyError
                    ? "quiz-difficulty-hint quiz-difficulty-error"
                    : "quiz-difficulty-hint"
                }
                onChange={(event) => {
                  setTargetDifficulty(event.currentTarget.value);
                  invalidateSettings();
                }}
              >
                <option value="">No preference</option>
                {DifficultyLevelSchema.options.map((level) => (
                  <option key={level} value={level}>
                    {level.charAt(0).toUpperCase() + level.slice(1)}
                  </option>
                ))}
              </select>

              <p id="quiz-difficulty-hint" className="text-sm text-pf-muted">
                {mode === "real-source" && provider.kind === "openai-compatible"
                  ? "Difficulty is advisory."
                  : "Difficulty is advisory. Current deterministic questions use fixed templates and difficulty tags are simulated."}
              </p>

              {difficultyError && (
                <p id="quiz-difficulty-error" className="text-sm text-pf-error">
                  {difficultyError}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quiz-default-marks"
                className="block text-sm font-medium text-pf-text"
              >
                Default marks per question (optional)
              </label>

              <Input
                id="quiz-default-marks"
                inputMode="decimal"
                placeholder="1"
                value={defaultMarksText}
                hasError={Boolean(marksError)}
                aria-describedby={
                  marksError ? "quiz-marks-hint quiz-marks-error" : "quiz-marks-hint"
                }
                onChange={(event) => {
                  setDefaultMarksText(event.currentTarget.value);
                  invalidateSettings();
                }}
              />

              <p id="quiz-marks-hint" className="text-sm text-pf-muted">
                Leave blank to use one mark. Enter a positive value with up to two decimal places.
              </p>

              {marksError && (
                <p id="quiz-marks-error" className="text-sm text-pf-error">
                  {marksError}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">Validate settings</Button>

            {mode === "demo" && onGenerateMockQuiz && (
              <Button
                type="button"
                variant="secondary"
                disabled={validation?.success !== true}
                onClick={() => {
                  if (mode === "demo" && validation?.success === true) {
                    onGenerateMockQuiz(validation.data);
                  }
                }}
              >
                Generate mock quiz
              </Button>
            )}

            {mode === "real-source" && onGenerateRealQuiz && (
              <Button
                type="button"
                variant="secondary"
                disabled={validation?.success !== true || isGeneratingRealQuiz || !canGenerate}
                onClick={() => {
                  if (
                    mode === "real-source" &&
                    validation?.success === true &&
                    !isGeneratingRealQuiz &&
                    canGenerate
                  ) {
                    onGenerateRealQuiz(validation.data);
                  }
                }}
              >
                Generate source-based quiz
              </Button>
            )}

            {mode === "real-source" && isGeneratingRealQuiz && onCancelRealQuiz && (
              <Button type="button" variant="secondary" onClick={onCancelRealQuiz}>
                Cancel generation
              </Button>
            )}
          </div>

          {mode === "real-source" && provider.kind === "openai-compatible" && (
            <p className="text-sm text-pf-muted">
              PaperForge sends the selected source text to your configured AI server (
              {provider.modelId}). Check the questions before you use them.
            </p>
          )}
          {mode === "real-source" && provider.kind === "loading" && (
            <p role="status" className="text-sm text-pf-muted">
              Checking which generator is configured.
            </p>
          )}
          {mode === "real-source" && provider.kind === "failed" && (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-pf-error">
                {GENERATOR_CHECK_FAILED}
              </p>
              <Button type="button" variant="secondary" onClick={onRetryProvider}>
                Retry generator check
              </Button>
            </div>
          )}

          <div aria-live="polite">
            {validation?.success === false && (
              <p className="text-sm font-medium text-pf-error">
                Check the highlighted settings and try again.
              </p>
            )}

            {validation?.success === true && (
              <p className="text-sm font-medium text-pf-success">
                {mode === "demo" ? "Quiz settings are valid." : "Real-source settings are valid."}
              </p>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
