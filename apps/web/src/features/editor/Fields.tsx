import { useState } from "react";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  formatMarkUnits,
  parseMarkUnits,
  letters,
  type ExamLeafQuestion,
  type QuizQuestion,
  type QuizTextMatchingPolicy,
} from "@paperforge/shared";
import { Content, ContentEditor, OptionalContent, InlineEditor, Controls } from "./ContentEditor";
import { type EditNode, content, id, newExact, replace } from "./model";

function Marks({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [raw, setRaw] = useState<string>();
  return (
    <label>
      Marks
      <input
        inputMode="decimal"
        className="w-24"
        aria-invalid={!value}
        value={raw ?? (value ? formatMarkUnits(value) : "")}
        onChange={(e) => {
          setRaw(e.target.value);
          onChange(parseMarkUnits(e.target.value) ?? 0);
        }}
        onBlur={() => setRaw(undefined)}
      />
    </label>
  );
}

function Rubric({ q, change }: { q: ExamLeafQuestion; change: (v: ExamLeafQuestion) => void }) {
  const m = q.marking;
  const set = (marking: ExamLeafQuestion["marking"]) => change({ ...q, marking });
  return (
    <>
      <ContentEditor
        label="Model answer"
        value={m.modelAnswer}
        onChange={(modelAnswer) => set({ ...m, modelAnswer })}
      />
      {m.mode === "descriptive" ? (
        <>
          <ContentEditor
            label="Marking guidance"
            value={m.guidance}
            onChange={(guidance) => set({ ...m, guidance })}
          />
          <button
            onClick={() =>
              set({
                mode: "criteria",
                modelAnswer: m.modelAnswer,
                criteria: [
                  { id: id(), description: m.guidance, marksHundredths: q.marksHundredths },
                ],
              })
            }
          >
            Convert guidance to criteria
          </button>
        </>
      ) : (
        <>
          <p>Allocate the full question mark across the criteria.</p>
          {m.criteria.map((c, i) => (
            <div key={c.id} className="space-y-2">
              <div className="bar">
                <Marks
                  value={c.marksHundredths}
                  onChange={(marksHundredths) =>
                    set({ ...m, criteria: replace(m.criteria, i, { ...c, marksHundredths }) })
                  }
                />
                <Controls
                  label="criterion"
                  items={m.criteria}
                  index={i}
                  onChange={(criteria) => set({ ...m, criteria })}
                />
              </div>
              <ContentEditor
                label={"Criterion " + (i + 1)}
                value={c.description}
                onChange={(description) =>
                  set({ ...m, criteria: replace(m.criteria, i, { ...c, description }) })
                }
              />
            </div>
          ))}
          <div className="tools">
            <button
              onClick={() =>
                set({
                  ...m,
                  criteria: [
                    ...m.criteria,
                    { id: id(), description: content(), marksHundredths: 100 },
                  ],
                })
              }
            >
              + Criterion
            </button>
            <button
              onClick={() => {
                if (
                  window.confirm(
                    "Combine criteria and notes into guidance? This removes individual mark allocations.",
                  )
                )
                  set({
                    mode: "descriptive",
                    modelAnswer: m.modelAnswer,
                    guidance: {
                      blocks: [
                        ...m.criteria.flatMap((c) => c.description.blocks),
                        ...(m.notes?.blocks ?? []),
                      ],
                    },
                  });
              }}
            >
              Combine as guidance
            </button>
          </div>
          <OptionalContent
            value={m.notes}
            label="Notes"
            onChange={(notes) => set({ ...m, notes })}
          />
        </>
      )}
    </>
  );
}

type Exact = { acceptedAnswers: string[]; matchingPolicy: QuizTextMatchingPolicy };
function ExactFields({ value, onChange }: { value: Exact; onChange: (v: Exact) => void }) {
  const { acceptedAnswers, matchingPolicy } = value;
  return (
    <>
      {acceptedAnswers.map((text, i) => (
        <div key={i} className="bar">
          <label className="flex-1">
            Accepted answer {i + 1}
            <textarea
              rows={1}
              value={text}
              onChange={(e) =>
                onChange({
                  matchingPolicy,
                  acceptedAnswers: replace(acceptedAnswers, i, e.target.value),
                })
              }
            />
          </label>
          <Controls
            items={acceptedAnswers}
            index={i}
            label="answer"
            onChange={(answers) => onChange({ matchingPolicy, acceptedAnswers: answers })}
          />
        </div>
      ))}
      <button
        onClick={() => onChange({ matchingPolicy, acceptedAnswers: [...acceptedAnswers, ""] })}
      >
        + Accepted answer
      </button>
      <div className="tools">
        {(["caseSensitive", "trimWhitespace"] as const).map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={matchingPolicy[k]}
              onChange={(e) =>
                onChange({
                  acceptedAnswers,
                  matchingPolicy: { ...matchingPolicy, [k]: e.target.checked },
                })
              }
            />
            {k === "caseSensitive" ? "Case sensitive" : "Trim whitespace"}
          </label>
        ))}
      </div>
    </>
  );
}
function QuizFields({
  q,
  answers,
  change,
}: {
  q: QuizQuestion;
  answers: boolean;
  change: (q: QuizQuestion) => void;
}) {
  const short = q.kind === "shortAnswer" ? q.answer : null;
  return (
    <>
      {q.kind === "fillInBlank" && !answers && (
        <>
          <OptionalContent
            value={q.context}
            label="Context"
            onChange={(context) => change({ ...q, context })}
          />
          {(["before", "after"] as const).map((key) => (
            <div key={key} className="rich">
              <strong>{key === "before" ? "Before blank" : "After blank"}</strong>
              <InlineEditor
                label={key}
                nodes={q.blankSentence[key]}
                min={0}
                onChange={(nodes) =>
                  change({ ...q, blankSentence: { ...q.blankSentence, [key]: nodes } })
                }
              />
            </div>
          ))}
        </>
      )}
      {q.kind === "mcq" && (
        <>
          {q.options.map((option, i) => {
            const correct = q.correctOptionId.toLowerCase() === option.id.toLowerCase();
            return (
              <div key={option.id} className="space-y-2">
                <div className="bar">
                  <label>
                    <input
                      type="radio"
                      name={q.id}
                      checked={correct}
                      onChange={() => change({ ...q, correctOptionId: option.id })}
                    />
                    Correct answer {letters(i)}
                  </label>
                  <Controls
                    items={q.options}
                    label="option"
                    min={correct ? q.options.length : 2}
                    index={i}
                    onChange={(options) => change({ ...q, options })}
                  />
                </div>
                {answers ? (
                  <Content value={option.content} />
                ) : (
                  <ContentEditor
                    label={"Option " + letters(i)}
                    value={option.content}
                    onChange={(value) =>
                      change({
                        ...q,
                        options: replace(q.options, i, { ...option, content: value }),
                      })
                    }
                  />
                )}
              </div>
            );
          })}
          {!answers && (
            <button
              onClick={() =>
                change({ ...q, options: [...q.options, { id: id(), content: content() }] })
              }
            >
              + Option
            </button>
          )}
        </>
      )}
      {q.kind === "trueFalse" && (
        <label>
          Correct answer
          <select
            value={String(q.correctAnswer)}
            onChange={(e) => change({ ...q, correctAnswer: e.target.value === "true" })}
          >
            <option value="true">True</option>
            <option value="false">False</option>
          </select>
        </label>
      )}
      {answers && (
        <>
          {q.kind === "fillInBlank" && (
            <ExactFields value={q} onChange={(v) => change({ ...q, ...v })} />
          )}
          {q.kind === "shortAnswer" && short && (
            <>
              {short.mode === "exact" ? (
                <ExactFields
                  value={short}
                  onChange={(v) => change({ ...q, answer: { mode: "exact", ...v } })}
                />
              ) : (
                <>
                  <ContentEditor
                    label="Model answer"
                    value={short.modelAnswer}
                    onChange={(modelAnswer) => change({ ...q, answer: { ...short, modelAnswer } })}
                  />
                  <OptionalContent
                    label="Guidance"
                    value={short.guidance}
                    onChange={(guidance) => change({ ...q, answer: { ...short, guidance } })}
                  />
                </>
              )}
              <button
                onClick={() => {
                  if (
                    window.confirm(
                      "Replace the existing answer with a blank response in the other mode?",
                    )
                  )
                    change({
                      ...q,
                      answer:
                        short.mode === "exact"
                          ? { mode: "modelAnswer", modelAnswer: content() }
                          : newExact(),
                    });
                }}
              >
                Switch to {short.mode === "exact" ? "model answer" : "exact answers"}
              </button>
            </>
          )}
          <ContentEditor
            label="Explanation"
            value={q.explanation}
            onChange={(explanation) => change({ ...q, explanation })}
          />
        </>
      )}
    </>
  );
}

export function Fields({
  node: q,
  answers,
  change,
}: {
  node: EditNode;
  answers: boolean;
  change: (node: EditNode) => void;
}) {
  if ("items" in q)
    return (
      <>
        <label>
          Section title
          <input value={q.title} onChange={(e) => change({ ...q, title: e.target.value })} />
        </label>
        <label>
          Answering policy
          <select
            value={q.answeringPolicy.mode}
            onChange={(e) =>
              change({
                ...q,
                answeringPolicy:
                  e.target.value === "all" ? { mode: "all" } : { mode: "choose", requiredCount: 1 },
              })
            }
          >
            <option value="all">Answer all</option>
            <option value="choose" disabled={q.items.length < 2}>
              Choose equal-mark questions
            </option>
          </select>
        </label>
        {q.answeringPolicy.mode === "choose" && (
          <label>
            Required count
            <input
              type="number"
              min={1}
              max={q.items.length - 1}
              value={q.answeringPolicy.requiredCount || ""}
              onChange={(e) =>
                change({
                  ...q,
                  answeringPolicy: { mode: "choose", requiredCount: Number(e.target.value) },
                })
              }
            />
          </label>
        )}
        <OptionalContent
          label="Instructions"
          value={q.instructions}
          onChange={(instructions) => change({ ...q, instructions })}
        />
      </>
    );
  if (q.kind === "group")
    return (
      <OptionalContent
        label="Group prompt"
        value={q.prompt}
        onChange={(prompt) => change({ ...q, prompt })}
      />
    );
  return (
    <>
      <div className="tools">
        <Marks
          value={q.marksHundredths}
          onChange={(marksHundredths) => change({ ...q, marksHundredths })}
        />
        <label>
          Cognitive level
          <select
            value={q.cognitiveLevel ?? ""}
            onChange={(e) =>
              change({
                ...q,
                cognitiveLevel: e.target.value
                  ? CognitiveLevelSchema.parse(e.target.value)
                  : undefined,
              })
            }
          >
            <option value="">Unspecified</option>
            {CognitiveLevelSchema.options.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          Difficulty
          <select
            value={q.difficulty ?? ""}
            onChange={(e) =>
              change({
                ...q,
                difficulty: e.target.value
                  ? DifficultyLevelSchema.parse(e.target.value)
                  : undefined,
              })
            }
          >
            <option value="">Unspecified</option>
            {DifficultyLevelSchema.options.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
      </div>
      {q.kind === "fillInBlank" ? (
        <>
          <Content value={q.context} />
          <Content
            value={{
              blocks: [
                {
                  type: "paragraph",
                  inlines: [
                    ...q.blankSentence.before,
                    { type: "text", text: " ______ " },
                    ...q.blankSentence.after,
                  ],
                },
              ],
            }}
          />
        </>
      ) : answers ? (
        <Content value={q.prompt} />
      ) : (
        <ContentEditor
          label="Prompt"
          value={q.prompt}
          onChange={(prompt) => change({ ...q, prompt })}
        />
      )}
      {q.kind === "question" ? (
        answers && <Rubric q={q} change={change} />
      ) : (
        <QuizFields q={q} change={change} answers={answers} />
      )}
    </>
  );
}
