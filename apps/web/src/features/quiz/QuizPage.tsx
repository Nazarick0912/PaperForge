import { ArrowLeft, ListChecks } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { QuizAssessment, QuizGenerationConfig } from "@paperforge/shared";
import { Link } from "react-router";

import { APP_ROUTES } from "../../app/navigation";
import { EmptyState } from "../../components/feedback/EmptyState";
import { ErrorState } from "../../components/feedback/ErrorState";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Card, CardContent, CardHeader } from "../../components/ui/Card";
import { generateMockQuiz, type MockQuizGenerationResult } from "./generateMockQuiz";
import { QuizGenerationForm } from "./QuizGenerationForm";
import { QuizQuestionReview } from "./QuizQuestionReview";
import { validatedSampleQuiz } from "./sampleQuiz";
import { isApiClientError } from "../../lib/api/errors";
import { requestQuizGeneration } from "./quiz-api";

const PLANNED_WORKFLOW_STEPS = [
  "Source-based quiz generation grounded in instructional documents.",
  "Cognitive-level guidance for balancing recall, application, and analysis items.",
  "Suggested answers and concise explanations for formative feedback.",
] as const;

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

export function QuizPage() {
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
    if (activeRequest.current !== null) {
      return;
    }

    const controller = new AbortController();

    activeRequest.current = controller;
    setRealResult({ kind: "loading" });

    try {
      const quiz = await requestQuizGeneration(config, controller.signal);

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
        description="Create formative quizzes grounded in instructional source materials."
        badge={
          <div className="flex items-center gap-2">
            <Badge variant="neutral">Module 2</Badge>
            <Badge variant="warning">Under development</Badge>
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
              <h2 id="mock-quiz-heading" className="text-base font-semibold text-pf-text">
                Mock quiz: {mockResult.quiz.title}
              </h2>
              <p className="mt-1 text-sm text-pf-muted">
                Last generated demo using synthetic questions and simulated cognitive tags. No
                documents were processed and no AI service was used.
              </p>
            </CardHeader>

            <CardContent className="space-y-4">
              <p className="text-sm text-pf-text">
                Number of questions: {mockResult.quiz.questions.length}
              </p>

              {mockResult.quiz.questions.map((question) => (
                <div key={question.id} className="border-t border-pf-border pt-3">
                  <QuizQuestionReview question={question} />
                </div>
              ))}
            </CardContent>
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
            Source-based quiz generated: {realResult.quiz.questions.length} questions.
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
              <h2 id="source-quiz-heading" className="text-base font-semibold text-pf-text">
                Source-based quiz: {realResult.quiz.title}
              </h2>

              <p className="mt-1 text-sm text-pf-muted">
                Deterministic backend draft generated from saved instructional text using fixed
                templates. Review the questions, answers and citations before use.
              </p>
            </CardHeader>

            <CardContent className="space-y-4">
              <p className="text-sm text-pf-text">
                Number of questions: {realResult.quiz.questions.length}
              </p>

              {realResult.quiz.questions.map((question) => (
                <div key={question.id} className="border-t border-pf-border pt-3">
                  <QuizQuestionReview question={question} />
                </div>
              ))}
            </CardContent>
          </Card>
        </section>
      )}

      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold text-pf-text">
            Sample Quiz: {validatedSampleQuiz.title}
          </h2>
          <p className="mt-1 text-sm text-pf-muted">
            Example content for educator review — not AI-generated.
          </p>
        </CardHeader>

        <CardContent>
          <p className="text-sm text-pf-text">
            Number of questions: {validatedSampleQuiz.questions.length}
          </p>

          {validatedSampleQuiz.questions.map((question) => (
            <QuizQuestionReview key={question.id} question={question} />
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <h2 id="quiz-planned-workflow" className="text-base font-semibold text-pf-text">
            Planned workflow
          </h2>

          <p className="mt-1 text-sm text-pf-muted">
            These planned capabilities describe the workflow for generating quizzes from real
            instructional materials.
          </p>
        </CardHeader>
        <CardContent className="pt-2 pb-6">
          <ul
            aria-labelledby="quiz-planned-workflow"
            className="list-disc space-y-2 pl-5 text-sm leading-6 text-pf-text"
          >
            {PLANNED_WORKFLOW_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <EmptyState
        icon={ListChecks}
        title="Quiz generation is under development"
        description="Use demo mode to try synthetic Biology questions, or real-source mode to generate deterministic drafts from saved instructional text."
      />
    </div>
  );
}
