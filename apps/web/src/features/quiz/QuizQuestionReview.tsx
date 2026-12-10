import type { QuizQuestion } from "@paperforge/shared";
import { Badge } from "../../components/ui/Badge";

export interface QuizQuestionReviewProps {
  question: QuizQuestion;
}

export function QuizQuestionReview({ question }: QuizQuestionReviewProps) {
  const explanationBlock = question.explanation.blocks[0];

  const explanationInline =
    explanationBlock?.type === "paragraph" ? explanationBlock.inlines[0] : undefined;

  const explanationText = explanationInline?.type === "text" ? explanationInline.text : "";

  if (question.kind === "fillInBlank") {
    const beforeText = question.blankSentence.before
      .map((node) => (node.type === "text" ? node.text : ""))
      .join("");

    const afterText = question.blankSentence.after
      .map((node) => (node.type === "text" ? node.text : ""))
      .join("");

    return (
      <>
        <p className="mt-2 text-sm text-pf-text">
          {beforeText}
          <strong>[blank]</strong>
          {afterText}
        </p>

        <p className="mt-2 text-sm text-pf-text">
          <strong>Accepted answers</strong> {question.acceptedAnswers.join(", ")}
        </p>

        {explanationText && (
          <p className="mt-3 text-sm text-pf-text">
            <strong>Explanation</strong> {explanationText}
          </p>
        )}
      </>
    );
  }

  if (question.kind === "trueFalse") {
    const block = question.prompt.blocks[0];
    const inline = block?.type === "paragraph" ? block.inlines[0] : undefined;
    const promptText = inline?.type === "text" ? inline.text : "";
    const answerText = question.correctAnswer ? "True" : "False";

    return (
      <>
        {promptText && <p className="mt-2 text-sm text-pf-text">{promptText}</p>}
        <p className="mt-2 text-sm text-pf-text">
          <strong>Correct answer</strong> {answerText}
        </p>

        {explanationText && (
          <p className="mt-3 text-sm text-pf-text">
            <strong>Explanation</strong> {explanationText}
          </p>
        )}
      </>
    );
  }

  if (question.kind === "shortAnswer") {
    const promptBlock = question.prompt.blocks[0];
    const promptInline = promptBlock?.type === "paragraph" ? promptBlock.inlines[0] : undefined;
    const promptText = promptInline?.type === "text" ? promptInline.text : "";

    const answer = question.answer;
    const answerLabel = answer.mode === "exact" ? "Accepted answers" : "Model answer";

    let answerText: string;

    if (answer.mode === "exact") {
      answerText = answer.acceptedAnswers.join(", ");
    } else {
      const block = answer.modelAnswer.blocks[0];
      const inline = block?.type === "paragraph" ? block.inlines[0] : undefined;
      answerText = inline?.type === "text" ? inline.text : "";
    }

    return (
      <>
        {promptText && <p className="mt-2 text-sm text-pf-text">{promptText}</p>}

        {answerText && (
          <p className="mt-2 text-sm text-pf-text">
            <strong>{answerLabel}</strong> {answerText}
          </p>
        )}

        {explanationText && (
          <p className="mt-3 text-sm text-pf-text">
            <strong>Explanation</strong> {explanationText}
          </p>
        )}
      </>
    );
  }

  if (question.kind !== "mcq") {
    return null;
  }

  const block = question.prompt.blocks[0];
  const inline = block?.type === "paragraph" ? block.inlines[0] : undefined;
  const promptText = inline?.type === "text" ? inline.text : "";

  return (
    <>
      {promptText && <p className="mt-2 text-sm text-pf-text">{promptText}</p>}

      <ul className="mt-2 list-disc pl-5 text-sm text-pf-text">
        {question.options.map((option) => {
          const block = option.content.blocks[0];
          const inline = block?.type === "paragraph" ? block.inlines[0] : undefined;
          const optionText = inline?.type === "text" ? inline.text : "";
          const isCorrect = option.id.toLowerCase() === question.correctOptionId.toLowerCase();

          return (
            <li key={option.id}>
              {optionText}
              {isCorrect && (
                <Badge variant="success" className="ml-2">
                  Correct answer
                </Badge>
              )}
            </li>
          );
        })}
      </ul>

      {explanationText && (
        <p className="mt-3 text-sm text-pf-text">
          <strong>Explanation</strong> {explanationText}
        </p>
      )}
    </>
  );
}
