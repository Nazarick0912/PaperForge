import { ArrowDown, ArrowUp, Check, Ellipsis, Plus, Trash2 } from "lucide-react";
import {
  Button,
  Checkbox,
  IconButton,
  Menu,
  RichTextField,
  Select,
  TextField,
} from "../../components/studio";
import type { QuizTextMatchingPolicy } from "@paperforge/shared";
import type { QuizQuestionDoc } from "../../lib/workspace";
import { defaultMatchingPolicy, letter, move } from "./questions";
import { comparisonKey } from "./scoring";

export type Change = (next: QuizQuestionDoc, field?: string) => void;

function Accepted({
  acceptedAnswers,
  matchingPolicy,
  onChange,
}: {
  acceptedAnswers: string[];
  matchingPolicy: QuizTextMatchingPolicy;
  onChange: (answers: string[], policy: QuizTextMatchingPolicy, field?: string) => void;
}) {
  const keys = acceptedAnswers.map((answer) => comparisonKey(answer, matchingPolicy));
  const empty = acceptedAnswers.findIndex((answer) => !answer.trim());
  const issue = empty >= 0 ? empty : keys.findIndex((key, index) => keys.indexOf(key) < index);
  return (
    <fieldset className="grid gap-2 font-sans text-[13px]">
      <legend className="mb-1 font-medium text-ed-ink-2">Accepted answers</legend>
      {acceptedAnswers.map((answer, index) => (
        <div className="flex items-end gap-2" key={index}>
          <div
            className="min-w-0 flex-1"
            data-quiz-field="accepted"
            data-quiz-invalid={index === issue || undefined}
          >
            <TextField
              label={<span className="sr-only">{"Accepted answer " + (index + 1)}</span>}
              value={answer}
              placeholder="Enter an accepted answer"
              onChange={(event) =>
                onChange(
                  acceptedAnswers.map((entry, i) => (i === index ? event.target.value : entry)),
                  matchingPolicy,
                  "accepted-" + index,
                )
              }
            />
          </div>
          <IconButton
            label={"Remove accepted answer " + (index + 1)}
            onClick={() =>
              onChange(
                acceptedAnswers.filter((_, i) => i !== index),
                matchingPolicy,
              )
            }
          >
            <Trash2 />
          </IconButton>
        </div>
      ))}
      <Button
        compact
        className="justify-self-start"
        data-quiz-field="accepted"
        onClick={() => onChange([...acceptedAnswers, ""], matchingPolicy)}
      >
        <Plus /> Add accepted answer
      </Button>
      <div className="flex flex-wrap gap-x-4">
        <Checkbox
          label="Case-sensitive"
          checked={matchingPolicy.caseSensitive}
          onChange={(e) =>
            onChange(acceptedAnswers, { ...matchingPolicy, caseSensitive: e.target.checked })
          }
        />
        <Checkbox
          label="Trim whitespace"
          checked={matchingPolicy.trimWhitespace}
          onChange={(e) =>
            onChange(acceptedAnswers, { ...matchingPolicy, trimWhitespace: e.target.checked })
          }
        />
      </div>
    </fieldset>
  );
}

export function AnswerFields({
  q,
  change,
  changeMarking,
}: {
  q: QuizQuestionDoc;
  change: Change;
  changeMarking: (next: QuizQuestionDoc, label: string) => void;
}) {
  switch (q.kind) {
    case "trueFalse":
      return (
        <div className="flex gap-3" data-quiz-field="correct">
          {[true, false].map((value) => (
            <button
              key={String(value)}
              aria-pressed={q.correctAnswer === value}
              className="inline-flex min-h-11 min-w-24 items-center justify-center gap-1 rounded-ed-control border border-ed-line hover:bg-ed-canvas aria-pressed:border-ed-accent/40 aria-pressed:bg-ed-accent-soft aria-pressed:text-ed-accent sm:min-h-9"
              onClick={() => change({ ...q, correctAnswer: value })}
            >
              {q.correctAnswer === value && <Check size={16} />}
              {value ? "True" : "False"}
            </button>
          ))}
        </div>
      );
    case "fillInBlank":
      return (
        <Accepted
          {...q}
          onChange={(acceptedAnswers, matchingPolicy, field) =>
            change({ ...q, acceptedAnswers, matchingPolicy }, field)
          }
        />
      );
    case "shortAnswer": {
      const { answer } = q;
      return (
        <div className="grid gap-3">
          <div className="max-w-64 font-sans">
            <Select
              label="Answer type"
              value={answer.mode}
              onChange={(e) => {
                const exact = e.target.value === "exact";
                changeMarking(
                  {
                    ...q,
                    answer: exact
                      ? {
                          mode: "exact",
                          acceptedAnswers: [""],
                          matchingPolicy: defaultMatchingPolicy,
                        }
                      : { mode: "modelAnswer", modelAnswer: "" },
                  },
                  exact ? "exact answers" : "model answer",
                );
              }}
            >
              <option value="exact">Exact answers</option>
              <option value="modelAnswer">Model answer</option>
            </Select>
          </div>
          {answer.mode === "exact" ? (
            <Accepted
              {...answer}
              onChange={(acceptedAnswers, matchingPolicy, field) =>
                change({ ...q, answer: { ...answer, acceptedAnswers, matchingPolicy } }, field)
              }
            />
          ) : (
            <div className="grid gap-3 text-ed-redink">
              <div data-quiz-field="model">
                <p className="mb-1 font-sans text-[13px] font-medium">Model answer</p>
                <RichTextField
                  label="Model answer"
                  starterField="modelAnswer"
                  value={answer.modelAnswer}
                  onChange={(modelAnswer) =>
                    change({ ...q, answer: { ...answer, modelAnswer } }, "model")
                  }
                  placeholder="Write the model answer"
                />
              </div>
              <div data-quiz-field="guidance">
                <p className="mb-1 font-sans text-[13px] font-medium">Marking guidance</p>
                <RichTextField
                  label="Marking guidance"
                  starterField="guidance"
                  value={answer.guidance ?? ""}
                  onChange={(guidance) => {
                    const next = { ...answer };
                    if (guidance) next.guidance = guidance;
                    else delete next.guidance;
                    change({ ...q, answer: next }, "guidance");
                  }}
                  placeholder="Optional"
                />
              </div>
            </div>
          )}
        </div>
      );
    }
    case "mcq":
      return (
        <div className="grid gap-1">
          {q.options.map((option, index) => {
            const selected = option.id.toLowerCase() === q.correctOptionId.toLowerCase();
            const name = letter(index);
            return (
              <div className="group/choice flex items-center gap-2 sm:gap-3" key={option.id}>
                <button
                  title={"Mark " + name + " as correct"}
                  aria-label={"Mark " + name + " as correct"}
                  data-quiz-field="correct"
                  aria-pressed={selected}
                  className="group/letter grid size-11 shrink-0 place-items-center rounded-full sm:size-7"
                  onClick={() => change({ ...q, correctOptionId: option.id })}
                >
                  <span className="grid size-[30px] place-items-center rounded-full border border-ed-line-strong font-sans text-[13px] font-medium group-hover/letter:border-ed-accent group-aria-pressed/letter:border-ed-accent group-aria-pressed/letter:bg-ed-accent group-aria-pressed/letter:text-ed-on-accent sm:size-7">
                    {name}
                  </span>
                </button>
                <div
                  className="min-w-0 flex-1"
                  data-quiz-field="choices"
                  data-quiz-invalid={!option.content.trim() || undefined}
                >
                  <RichTextField
                    label={"Choice " + name}
                    value={option.content}
                    placeholder={"Write choice " + name}
                    onChange={(content) =>
                      change(
                        {
                          ...q,
                          options: q.options.map((item) =>
                            item.id === option.id ? { ...item, content } : item,
                          ),
                        },
                        option.id,
                      )
                    }
                  />
                </div>
                <Menu
                  align="end"
                  label={"Choice " + name + " actions"}
                  trigger={
                    <IconButton compact label={"Choice " + name + " actions"}>
                      <Ellipsis />
                    </IconButton>
                  }
                  items={[
                    {
                      label: "Move up",
                      icon: <ArrowUp />,
                      disabled: index === 0,
                      onSelect: () => change({ ...q, options: move(q.options, index, index - 1) }),
                    },
                    {
                      label: "Move down",
                      icon: <ArrowDown />,
                      disabled: index === q.options.length - 1,
                      onSelect: () => change({ ...q, options: move(q.options, index, index + 1) }),
                    },
                    {
                      label: "Remove choice",
                      icon: <Trash2 />,
                      danger: true,
                      disabled: q.options.length <= 2,
                      onSelect: () =>
                        change({
                          ...q,
                          options: q.options.filter((item) => item.id !== option.id),
                          correctOptionId: selected ? "" : q.correctOptionId,
                        }),
                    },
                  ]}
                />
              </div>
            );
          })}
          <Button
            compact
            variant="ghost"
            className="mt-1 justify-self-start"
            onClick={() =>
              change({ ...q, options: [...q.options, { id: crypto.randomUUID(), content: "" }] })
            }
          >
            <Plus /> Add choice
          </Button>
        </div>
      );
  }
}
