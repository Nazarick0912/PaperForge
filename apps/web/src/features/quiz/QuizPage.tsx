import { ArrowLeft, SquarePen } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Link } from "react-router";

import {
  calculateQuizAssessmentMarks,
  formatMarkUnits,
  type QuizAssessment,
  type QuizGenerationConfig,
} from "@paperforge/shared";

import { APP_ROUTES } from "../../app/navigation";
import { ErrorState } from "../../components/feedback/ErrorState";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { useGenerationProvider } from "../../lib/api/use-generation-provider";
import { isApiClientError } from "../../lib/api/errors";
import { generateMockQuiz, type MockQuizGenerationResult } from "./generateMockQuiz";
import { QuizGenerationForm } from "./QuizGenerationForm";
import { QuizQuestionReview } from "./QuizQuestionReview";
import { requestQuizGeneration } from "./quiz-api";
import { validatedSampleQuiz } from "./sampleQuiz";

type RealGenerationState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "cancelled" }
  | { kind: "error"; message: string }
  | { kind: "success"; quiz: QuizAssessment };

function describeGenerationError(error: unknown): string {
  if (isApiClientError(error)) {
    if (error.status === 422) {
      return `${error.message} Check your selected sources. For a large document, remove the whole-document selection, choose fewer individual native-text segments, and validate again.`;
    }

    return error.message;
  }

  return "Could not generate the quiz. Try again.";
}

function QuizReviewBody({ quiz }: { quiz: QuizAssessment }) {
  const summary = calculateQuizAssessmentMarks(quiz);

  return (
    <CardContent className="space-y-4">
      <div className="space-y-1 text-sm text-pf-text">
        <p>Number of questions: {summary.questionCount}</p>
        <p>Total marks: {formatMarkUnits(summary.totalMarksHundredths)}</p>
      </div>

      {quiz.questions.map((question, index) => (
        <div key={question.id} className="border-t border-pf-border pt-3">
          <QuizQuestionReview question={question} questionNumber={index + 1} />
        </div>
      ))}
    </CardContent>
  );
}

export function QuizPage() {
  const { provider, retry } = useGenerationProvider();
  const modelId = provider.kind === "openai-compatible" ? provider.modelId : undefined;
  const [mockResult, setMockResult] = useState<MockQuizGenerationResult | null>(null);

  const [realResult, setRealResult] = useState<RealGenerationState>({
    kind: "idle",
  });

  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      const controller = activeRequest.current;
      activeRequest.current = null;
      controller?.abort();
    };
  }, []);

  function resetRealGeneration() {
    const controller = activeRequest.current;

    activeRequest.current = null;

    controller?.abort();

    setRealResult({ kind: "idle" });
  }

  function cancelRealGeneration() {
    resetRealGeneration();

    setRealResult({ kind: "cancelled" });
  }

  async function generateRealQuiz(config: QuizGenerationConfig) {
    if (
      activeRequest.current !== null ||
      provider.kind === "loading" ||
      provider.kind === "failed"
    ) {
      return;
    }

    const controller = new AbortController();

    activeRequest.current = controller;
    setRealResult({ kind: "loading" });

    try {
      const quiz = await requestQuizGeneration(
        config,
        controller.signal,
        provider.kind === "openai-compatible",
      );

      if (activeRequest.current === controller) {
        setRealResult({ kind: "success", quiz });
      }
    } catch (error) {
      if (activeRequest.current === controller) {
        setRealResult({
          kind: "error",
          message: describeGenerationError(error),
        });
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
      }
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Interactive Source-Based Quiz Generator"
        description="Create formative quizzes grounded in saved instructional source materials and refine them in the Unified Assessment Editor."
        badge={
          <div className="flex items-center gap-2">
            <Badge variant="neutral">Module 2</Badge>
            {modelId ? (
              <Badge variant="primary">{modelId}</Badge>
            ) : (
              provider.kind === "mock" && <Badge variant="primary">Offline deterministic</Badge>
            )}
          </div>
        }
        action={
          <Link
            to={APP_ROUTES.dashboard}
            className="inline-flex items-center gap-2 rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to Dashboard</span>
          </Link>
        }
      />

      <QuizGenerationForm
        provider={provider}
        onRetryProvider={retry}
        onGenerateMockQuiz={(config) => setMockResult(generateMockQuiz(config))}
        onModeChange={() => {
          setMockResult(null);
          resetRealGeneration();
        }}
        onGenerateRealQuiz={(config) => void generateRealQuiz(config)}
        onRealSettingsChange={resetRealGeneration}
        isGeneratingRealQuiz={realResult.kind === "loading"}
        onCancelRealQuiz={cancelRealGeneration}
      />

      <div aria-live="polite" className="sr-only">
        {mockResult?.ok === true &&
          `Mock quiz generated: ${mockResult.quiz.title}, ${mockResult.quiz.questions.length} questions.`}
      </div>

      {mockResult?.ok === false && (
        <ErrorState title="Mock quiz could not be generated" message={mockResult.message} />
      )}

      {mockResult?.ok === true && (
        <section aria-labelledby="mock-quiz-heading">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="mock-quiz-heading" className="text-base font-semibold text-pf-text">
                  Mock quiz: {mockResult.quiz.title}
                </h2>
                <Badge variant="neutral">Synthetic demo · not saved</Badge>
              </div>
              <p className="mt-1 text-sm text-pf-muted">
                Last generated demo using synthetic questions and simulated cognitive tags. No
                documents were processed and no AI service was used. This demo is not saved.
              </p>
            </CardHeader>

            <QuizReviewBody quiz={mockResult.quiz} />
          </Card>
        </section>
      )}

      <div aria-live="polite">
        {realResult.kind === "loading" && (
          <p className="text-sm text-pf-muted">Generating source-based quiz…</p>
        )}

        {realResult.kind === "cancelled" && (
          <p className="text-sm text-pf-muted">Quiz generation cancelled.</p>
        )}

        {realResult.kind === "success" && (
          <p className="sr-only">
            Source-based quiz generated and saved: {realResult.quiz.questions.length} questions.
          </p>
        )}
      </div>

      {realResult.kind === "error" && (
        <ErrorState title="Source-based quiz could not be generated" message={realResult.message} />
      )}

      {realResult.kind === "success" && (
        <section aria-labelledby="source-quiz-heading">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 id="source-quiz-heading" className="text-base font-semibold text-pf-text">
                      Source-based quiz: {realResult.quiz.title}
                    </h2>
                    <Badge variant="primary">Saved to local storage</Badge>
                  </div>

                  <p className="text-sm text-pf-muted">
                    {modelId
                      ? "AI generated draft. Check the questions before you use them."
                      : "Deterministic backend draft generated from saved instructional text using fixed templates (not live AI generation)."}{" "}
                    Saved as canonical assessment{" "}
                    <span className="font-mono text-xs text-pf-text">{realResult.quiz.id}</span>.
                    Review the questions, answers and citations or open it in the Assessment Editor
                    to refine and export.
                  </p>
                </div>

                <Link
                  to={`${APP_ROUTES.editor}/${encodeURIComponent(realResult.quiz.id)}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-pf-primary px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-pf-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
                >
                  <SquarePen aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Open in Assessment Editor</span>
                </Link>
              </div>
            </CardHeader>

            <QuizReviewBody quiz={realResult.quiz} />
          </Card>
        </section>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-pf-text">
              Sample Quiz: {validatedSampleQuiz.title}
            </h2>
            <Badge variant="neutral">Static example · not saved</Badge>
          </div>
          <p className="mt-1 text-sm text-pf-muted">
            Example content for educator review — not AI-generated and not stored in the database.
          </p>
        </CardHeader>

        <QuizReviewBody quiz={validatedSampleQuiz} />
      </Card>
    </div>
  );
}
