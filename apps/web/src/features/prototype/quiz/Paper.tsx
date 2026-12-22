import { count as describeCount } from "../documents";
import { hasSeparateExplanation } from "./scoring";
import { durationText, Metadata } from "../ui";
import type { Quiz } from "../types";
import { quizMarks } from "../store";
import { DocThumb, RichTextView } from "../ui";

export function QuizCover({
  doc,
  className,
  answers = false,
}: {
  doc: Quiz;
  className?: string;
  answers?: boolean;
}) {
  return (
    <DocThumb className={className}>
      <div className="p-[68px]">
        <Paper doc={doc} answers={answers} cover />
      </div>
    </DocThumb>
  );
}
export function Paper({
  doc,
  answers,
  cover = false,
}: {
  doc: Quiz;
  answers: boolean;
  cover?: boolean;
}) {
  return (
    <div className="font-ed-paper text-[18px] leading-snug wrap-anywhere">
      <header className="break-after-avoid border-b border-ed-ink pb-5 text-center">
        <Metadata
          className="justify-center font-semibold tracking-wider"
          items={[doc.courseCode, answers ? "Answer key" : "Quiz"]}
        />
        <p className="my-2 text-[30px] font-semibold">{doc.title}</p>
        <Metadata
          className="justify-center"
          items={[
            describeCount(doc.questions.length, "question"),
            describeCount(quizMarks(doc), "mark"),
            doc.timeLimitMinutes && durationText(doc.timeLimitMinutes),
          ]}
        />
        {!answers && (
          <p className="mt-7 flex gap-2 text-left">
            Name <span className="flex-1 border-b border-ed-line-strong" /> Student number{" "}
            <span className="w-1/4 border-b border-ed-line-strong" />
          </p>
        )}
      </header>
      {doc.questions.slice(0, cover ? 8 : undefined).map((q, i) => (
        <section key={q.id} className="break-inside-avoid border-b border-ed-line py-5">
          <div className="flex gap-3">
            <b>{i + 1}.</b>
            <RichTextView value={q.prompt} className="min-w-0 flex-1" />
            <span>[{q.marks}]</span>
          </div>
          <div className="mt-2 ml-7">
            {q.type === "mcq" ? (
              q.choices.map((c, j) => (
                <div
                  key={c.id}
                  className={
                    "flex gap-3 " +
                    (answers && q.correctChoiceId === c.id ? "font-semibold text-ed-redink" : "")
                  }
                >
                  <span>{String.fromCharCode(65 + j)}.</span>
                  <RichTextView value={c.text} />
                </div>
              ))
            ) : answers ? (
              <RichTextView
                className="text-ed-redink font-semibold"
                value={
                  q.type === "trueFalse"
                    ? q.answer
                      ? "True"
                      : "False"
                    : q.type === "fillBlank"
                      ? q.answers.join(" / ")
                      : q.modelAnswer
                }
              />
            ) : q.type === "trueFalse" ? (
              <p>True / False</p>
            ) : (
              Array.from({ length: q.type === "shortAnswer" ? 4 : 1 }, (_, j) => (
                <div key={j} className="h-8 border-b border-ed-line-strong" />
              ))
            )}
            {answers && hasSeparateExplanation(q) && (
              <RichTextView className="mt-2 block text-ed-redink" value={q.explanation} />
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
