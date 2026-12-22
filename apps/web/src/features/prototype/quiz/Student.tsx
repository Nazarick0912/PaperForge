import { RewriteNotice } from "../ui/Workflow";
import { count as describeCount } from "../documents";
import { durationText, Metadata } from "../ui";
import { useRef, useLayoutEffect } from "react";
import { ArrowRight, Check, CircleCheck, CircleX, RotateCcw, ChevronLeft } from "lucide-react";
import { Button, RichTextView, TextArea, TextField } from "../ui";
import type { Quiz, QuizQuestion } from "../types";
import { quizMarks } from "../store";
import { hasSeparateExplanation, answer, correct, score, response, type Attempt } from "./scoring";
import { CitationPill } from "./Citation";
import { useAttempt } from "./useAttempt";
import { labels, letter } from "./questions";

function Feedback({ q, a }: { q: QuizQuestion; a: Attempt }) {
  const result = correct(q, a);
  return (
    <div role="status" className="ed-enter mt-5 grid gap-2 rounded-ed-control bg-ed-canvas p-4">
      {result !== undefined &&
        (result ? (
          <div className="flex items-center gap-2 font-semibold text-ed-accent">
            <CircleCheck size={18} />
            Correct
          </div>
        ) : (
          <div className="flex items-center gap-2 font-semibold text-ed-redink">
            <CircleX size={18} />
            Incorrect
          </div>
        ))}
      {(!result || q.type === "shortAnswer") && (
        <p>
          <span className="mb-1 block text-[13px] font-medium text-ed-ink-3">
            {q.type === "shortAnswer" ? "Model answer" : "Correct answer"}
          </span>
          <RichTextView className="font-ed-paper text-[18px]" value={answer(q)} />
        </p>
      )}
      {hasSeparateExplanation(q) && (
        <RichTextView className="font-ed-paper text-[18px]" value={q.explanation} />
      )}
      <div>
        <CitationPill citation={q.citation} />
      </div>
    </div>
  );
}
export function Student({
  doc,
  leave,
  initial,
  onSelect,
}: {
  doc: Quiz;
  leave: () => void;
  initial?: string | null;
  onSelect?: (id: string) => void;
}) {
  const { index, set, attempts, record, results, finish } = useAttempt(doc, initial);
  const top = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const revealFeedback = useRef(false);
  const { checked, earned } = score(doc.questions, attempts);
  const count = doc.questions.length;
  const q = doc.questions[index]!;
  const a = attempts[q.id] ?? { value: "", checked: false };
  const focusNext = useRef(false);
  useLayoutEffect(() => {
    if (!revealFeedback.current) return;
    revealFeedback.current = false;
    const panel = feedback.current;
    if (!panel || window.innerWidth >= 640) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    panel.scrollIntoView?.({
      block: panel.offsetHeight > window.innerHeight * 0.9 ? "start" : "nearest",
      behavior: reduceMotion ? "instant" : "smooth",
    });
  }, [a.checked, a.self]);
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    heading.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [index, results]);
  function jump(i: number) {
    focusNext.current = true;
    set(i);
    onSelect?.(doc.questions[i]!.id);
  }
  function update(patch: Partial<Attempt>) {
    record({ ...attempts, [q.id]: { ...a, ...patch } });
  }
  function next() {
    if (checked === count) {
      finish(true);
      focusNext.current = true;
      return;
    }
    for (let step = 1; step <= count; step++) {
      const i = (index + step) % count;
      const item = doc.questions[i]!;
      if (correct(item, attempts[item.id]) === undefined) {
        jump(i);
        return;
      }
    }
  }
  const options =
    q.type === "mcq"
      ? q.choices
      : [
          { id: "true", text: "True" },
          { id: "false", text: "False" },
        ];
  return (
    <div ref={top} className="mx-auto max-w-[744px] px-4 py-5 sm:px-8 sm:py-9">
      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={leave}>
          <ChevronLeft />
          Back to editor
        </Button>
        <span className="text-[13px] text-ed-ink-2">Student preview</span>
      </div>
      <RewriteNotice doc={doc} />
      <h1 className="mt-6 font-ed-paper text-[28px] leading-tight font-semibold wrap-anywhere">
        {doc.title}
      </h1>
      <Metadata
        className="mt-1 mb-6 text-ed-ink-2"
        items={[
          doc.courseCode,
          describeCount(count, "question"),
          describeCount(quizMarks(doc), "mark"),
          doc.timeLimitMinutes && "Time limit: " + durationText(doc.timeLimitMinutes),
        ]}
      />
      {results ? (
        <section className="rounded-ed-panel border border-ed-line bg-ed-surface p-5 sm:p-8">
          <h2 className="text-xl font-semibold" tabIndex={-1} ref={heading}>
            Results
          </h2>
          <div className="my-4 flex flex-wrap items-center justify-between gap-3">
            <p
              className={
                earned * 2 < quizMarks(doc)
                  ? "font-medium text-ed-ink"
                  : "font-medium text-ed-accent"
              }
            >
              Score: {earned} of {describeCount(quizMarks(doc), "mark")} (
              {Math.round((100 * earned) / quizMarks(doc))}%)
            </p>
            <Button
              variant="primary"
              onClick={() => {
                record({});
                finish(false);
                jump(0);
              }}
            >
              <RotateCcw />
              Retry quiz
            </Button>
          </div>
          <h3 className="mt-6 mb-3 font-semibold">Review your answers</h3>
          {doc.questions.map((item, i) => {
            const attempt = attempts[item.id]!;
            return (
              <article key={item.id} className="border-t border-ed-line py-5">
                <p className="mb-3 flex justify-between font-medium">
                  Question {i + 1}
                  <span>
                    {correct(item, attempt) ? item.marks : 0} / {item.marks}
                  </span>
                </p>
                <RichTextView className="font-ed-paper text-xl" value={item.prompt} />
                <p className="mt-3 wrap-anywhere">
                  Your answer:{" "}
                  {item.type === "mcq" ? (
                    <RichTextView value={response(item, attempt.value)} />
                  ) : (
                    response(item, attempt.value)
                  )}
                </p>
                <Feedback q={item} a={attempt} />
              </article>
            );
          })}
        </section>
      ) : (
        <>
          <div className="mb-2 flex justify-between text-[13px] text-ed-ink-2">
            <span>
              Question {index + 1} of {count}
            </span>
            <span>{checked} checked</span>
          </div>
          <progress
            className="mb-5 h-1.5 w-full"
            aria-label="Questions checked"
            value={checked}
            max={count}
          />
          <form
            key={q.id}
            className="ed-enter rounded-ed-panel border border-ed-line bg-ed-surface p-5 sm:p-8"
            onSubmit={(e) => {
              e.preventDefault();
              if (!a.checked && a.value.trim()) {
                revealFeedback.current = true;
                update({ checked: true });
              } else if (correct(q, a) !== undefined) next();
            }}
          >
            <div className="mb-3 flex justify-between text-[13px] font-medium text-ed-ink-2">
              {labels[q.type]}
              <span>
                {q.marks} {q.marks === 1 ? "mark" : "marks"}
              </span>
            </div>
            <h2 className="mb-6 font-ed-paper text-[22px] leading-snug" tabIndex={-1} ref={heading}>
              <RichTextView value={q.prompt} />
            </h2>
            {q.type === "shortAnswer" ? (
              <TextArea
                label="Your answer"
                rows={5}
                value={a.value}
                readOnly={a.checked}
                onChange={(e) => update({ value: e.target.value })}
              />
            ) : q.type === "fillBlank" ? (
              <TextField
                label="Your answer"
                value={a.value}
                readOnly={a.checked}
                onChange={(e) => update({ value: e.target.value })}
              />
            ) : (
              <fieldset disabled={a.checked} className="grid min-w-0 gap-2">
                <legend className="sr-only">Choose one answer</legend>
                {options.map((c, j) => {
                  const selected = a.value === c.id;
                  const right = a.checked && correct(q, { checked: true, value: c.id });
                  const wrong = a.checked && selected && !right;
                  return (
                    <label
                      key={c.id}
                      className={
                        "flex min-h-12 items-center gap-3 rounded-ed-control border px-3 py-2 " +
                        (wrong
                          ? "border-ed-danger bg-ed-danger-soft text-ed-danger"
                          : right || selected
                            ? "border-ed-accent bg-ed-accent-soft text-ed-accent"
                            : "border-ed-line text-ed-ink ") +
                        (a.checked ? " cursor-default" : " cursor-pointer hover:border-ed-accent")
                      }
                    >
                      <input
                        className="size-5 shrink-0 appearance-none rounded-full border-2 border-ed-ink-3 bg-clip-content p-[3px] checked:border-current checked:bg-current disabled:opacity-100"
                        type="radio"
                        name="answer"
                        checked={selected}
                        onChange={() => update({ value: c.id })}
                      />
                      {q.type === "mcq" && (
                        <span className="text-[13px] font-medium text-ed-ink-2">{letter(j)}.</span>
                      )}
                      <RichTextView value={c.text} className="min-w-0 font-ed-paper text-[18px]" />
                      {right ? (
                        <CircleCheck
                          className="ml-auto shrink-0"
                          size={22}
                          aria-label="Correct option"
                        />
                      ) : wrong ? (
                        <CircleX
                          className="ml-auto shrink-0"
                          size={22}
                          aria-label="Incorrect option"
                        />
                      ) : null}
                    </label>
                  );
                })}
              </fieldset>
            )}
            <div ref={feedback} className="flow-root scroll-my-4">
              {a.checked && <Feedback q={q} a={a} />}
              {a.checked && q.type === "shortAnswer" && a.self === undefined ? (
                <div className="mt-5">
                  <p className="mb-3 font-medium">Did your answer cover the key points?</p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      onClick={() => {
                        revealFeedback.current = true;
                        update({ self: false });
                      }}
                    >
                      Not yet
                    </Button>
                    <Button
                      variant="primary"
                      onClick={() => {
                        revealFeedback.current = true;
                        update({ self: true });
                      }}
                    >
                      <Check />
                      Yes, it did
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-6 flex justify-end">
                  <Button variant="primary" type="submit" disabled={!a.value.trim()}>
                    {a.checked ? (
                      <>
                        {checked === count ? "View results" : "Next question"}
                        <ArrowRight />
                      </>
                    ) : (
                      "Check answer"
                    )}
                  </Button>
                </div>
              )}
            </div>
          </form>
          <nav aria-label="Question navigator" className="mt-6 flex flex-wrap justify-center gap-2">
            {doc.questions.map((item, i) => {
              const result = correct(item, attempts[item.id]);
              return (
                <button
                  type="button"
                  key={item.id}
                  className={
                    "size-11 rounded-ed-control border font-medium aria-[current=step]:ring-2 aria-[current=step]:ring-ed-accent aria-[current=step]:ring-offset-2 sm:size-9 " +
                    (result === undefined
                      ? "border-ed-line-strong bg-ed-surface hover:bg-ed-sunken"
                      : result
                        ? "border-transparent bg-ed-accent-soft text-ed-accent"
                        : "border-transparent bg-ed-danger-soft text-ed-redink")
                  }
                  aria-label={
                    "Question " +
                    (i + 1) +
                    (result === undefined ? "" : result ? ", correct" : ", incorrect")
                  }
                  aria-current={i === index ? "step" : undefined}
                  onClick={() => jump(i)}
                >
                  {i + 1}
                </button>
              );
            })}
          </nav>
        </>
      )}
    </div>
  );
}
