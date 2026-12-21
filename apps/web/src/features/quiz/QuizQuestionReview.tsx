import { formatMarkUnits, type QuizQuestion } from "@paperforge/shared";

import { Badge } from "../../components/ui/Badge";
import { QuizContentView, QuizInlineContent } from "./QuizContentView";
import { QUIZ_QUESTION_KIND_LABELS } from "./quizQuestionLabels";

export interface QuizQuestionReviewProps {
  question: QuizQuestion;
  questionNumber: number;
}

function capitalizeLevel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export function QuizQuestionReview({ question, questionNumber }: QuizQuestionReviewProps) {
  return (
    <div className="mt-2 space-y-2 text-sm text-pf-text">
      <h3 className="font-semibold text-pf-text">
        Question {questionNumber} — {QUIZ_QUESTION_KIND_LABELS[question.kind]}
      </h3>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-pf-muted">
        {question.cognitiveLevel !== undefined && (
          <span>Cognitive level: {capitalizeLevel(question.cognitiveLevel)}</span>
        )}

        {question.difficulty !== undefined && (
          <span>Difficulty: {capitalizeLevel(question.difficulty)}</span>
        )}

        <span>Marks: {formatMarkUnits(question.marksHundredths)}</span>
      </div>

      {question.kind === "fillInBlank" ? (
        <>
          {question.context && <QuizContentView content={question.context} />}

          <p className="whitespace-pre-wrap">
            <QuizInlineContent nodes={question.blankSentence.before} />
            <strong>[blank]</strong>
            <QuizInlineContent nodes={question.blankSentence.after} />
          </p>

          <p>
            <strong>Accepted answers</strong> {question.acceptedAnswers.join(", ")}
          </p>
        </>
      ) : (
        <QuizContentView content={question.prompt} />
      )}

      {question.kind === "mcq" && (
        <ul className="list-disc space-y-1 pl-5">
          {question.options.map((option) => {
            const isCorrect = option.id.toLowerCase() === question.correctOptionId.toLowerCase();

            return (
              <li key={option.id}>
                <div className="flex flex-wrap items-start gap-x-2">
                  <QuizContentView content={option.content} />
                  {isCorrect && <Badge variant="success">Correct answer</Badge>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {question.kind === "trueFalse" && (
        <p>
          <strong>Correct answer</strong> {question.correctAnswer ? "True" : "False"}
        </p>
      )}

      {question.kind === "shortAnswer" &&
        (question.answer.mode === "exact" ? (
          <p>
            <strong>Accepted answers</strong> {question.answer.acceptedAnswers.join(", ")}
          </p>
        ) : (
          <>
            <div className="space-y-1">
              <strong>Model answer</strong>
              <QuizContentView content={question.answer.modelAnswer} />
            </div>

            {question.answer.guidance && (
              <div className="space-y-1">
                <strong>Guidance</strong>
                <QuizContentView content={question.answer.guidance} />
              </div>
            )}
          </>
        ))}

      <div className="space-y-1">
        <strong>Explanation</strong>
        <QuizContentView content={question.explanation} />
      </div>

      {question.sourceReferences.length > 0 && (
        <div className="space-y-1 text-xs text-pf-muted">
          <strong>Source references</strong>

          <ul aria-label="Source references" className="list-disc space-y-1 pl-5">
            {question.sourceReferences.map((reference) => (
              <li
                key={`${reference.documentId}:${reference.segmentId ?? ""}`}
                className="wrap-break-word"
              >
                <div>Document ID: {reference.documentId}</div>

                {reference.segmentId && <div>Segment ID: {reference.segmentId}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
