import { useEntryState } from "../ui/entry";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Check } from "lucide-react";
import { addDoc } from "../store";
import { count } from "../documents";
import {
  Composer,
  SourceField,
  Details,
  MiniSheet,
  Metadata,
  useSourceDetails,
  durationText,
  Button,
  Checkbox,
  GenerationProgress,
  SegmentedControl,
  Stepper,
} from "../ui";
import { hub } from "./Hub";
import { defaults, estimate, generate, pool, type Counts } from "./generation";
import { fresh, kinds, labels } from "./questions";
import type { Difficulty, Quiz } from "../types";

export function QuizComposer() {
  const go = useNavigate();
  const details = useSourceDetails("quiz");
  const { selected, setIds, title, courseCode } = details;
  const topics = [...new Set(selected.flatMap((s) => s.topics))];
  const [excluded, omit] = useEntryState<string[]>("excluded", []);
  const included = topics.filter((t) => !excluded.includes(t));
  const [customCounts, setCounts] = useEntryState<Counts | undefined>("customCounts", undefined);
  const [difficulty, setDifficulty] = useEntryState<Difficulty | "Mixed">("difficulty", "Mixed");
  const [limit, setLimit] = useEntryState<number | null>("limit", null);
  const [creating, start] = useState(false);
  const candidates = pool(selected, included, difficulty);
  const questions = generate(candidates, customCounts ?? defaults);
  const available: Counts = { mcq: 0, trueFalse: 0, fillBlank: 0, shortAnswer: 0 };
  for (const question of questions) available[question.type]++;
  const counts = customCounts ?? (selected.length ? available : defaults);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const short = kinds.filter((type) => available[type] < counts[type]);
  const problem = !selected.length
    ? "Choose at least one source."
    : !included.length
      ? "Choose at least one topic."
      : !title.trim()
        ? "Give your quiz a title."
        : !total
          ? customCounts
            ? "Add at least one question."
            : "Select more topics or sources to find questions."
          : short.length
            ? "Choose more topics or reduce the question counts."
            : "";
  function finish() {
    const now = new Date().toISOString();
    const doc: Quiz = {
      id: crypto.randomUUID(),
      kind: "quiz",
      title: title.trim(),
      courseCode: courseCode.trim(),
      createdAt: now,
      updatedAt: now,
      status: "draft",
      sourceIds: selected.map((s) => s.id),
      questions: questions.map(fresh),
      timeLimitMinutes: limit,
    };
    addDoc(doc);
    go(hub + "/" + doc.id, { replace: true });
  }
  return (
    <>
      <Composer
        title="New quiz"
        backLabel="quizzes"
        back={() => go(hub)}
        preview={
          <MiniSheet title={title || "Untitled quiz"} course={courseCode}>
            <Metadata
              className="mt-3 justify-center text-[13px] text-ed-ink-2"
              items={[
                count(selected.length, "source"),
                count(included.length, "topic"),
                difficulty,
              ]}
            />
            <div className="my-5 grid gap-2 border-y py-4">
              {kinds.map((t) => (
                <div className="flex justify-between text-ed-ink-2" key={t}>
                  {labels[t]}
                  <span>{counts[t]}</span>
                </div>
              ))}
              <p className="mt-1 flex justify-between font-semibold">
                Total questions <span>{total}</span>
              </p>
            </div>
            <Metadata
              className="justify-center text-[13px]"
              items={[
                "About " + durationText(estimate(counts)),
                limit !== null && durationText(limit) + " limit",
              ]}
            />
          </MiniSheet>
        }
        action={
          <Button variant="primary" onClick={() => start(true)} disabled={!!problem}>
            Generate {count(total, "question")}
          </Button>
        }
        problem={
          problem && (
            <div className="mt-2 text-[13px] text-ed-ink-2">
              {problem}
              {short.length > 0 && questions.length > 0 && (
                <Button compact className="mt-3 w-full" onClick={() => setCounts(available)}>
                  Use {questions.length} available{" "}
                  {questions.length === 1 ? "question" : "questions"}
                </Button>
              )}
            </div>
          )
        }
      >
        <SourceField selected={selected} onChange={setIds}>
          {topics.length > 0 && (
            <fieldset className="mt-5">
              <legend className="mb-2 font-medium">Topics</legend>
              <div className="flex flex-wrap gap-2">
                {topics.map((t) => (
                  <button
                    key={t}
                    aria-pressed={included.includes(t)}
                    className="flex min-h-11 items-center gap-1 rounded-full border border-ed-line-strong px-3 text-[13px] hover:bg-ed-canvas aria-pressed:border-ed-accent/30 aria-pressed:bg-ed-accent-soft aria-pressed:text-ed-accent sm:min-h-8"
                    onClick={() =>
                      omit(
                        included.includes(t) ? [...excluded, t] : excluded.filter((x) => x !== t),
                      )
                    }
                  >
                    {included.includes(t) && <Check size={14} />}
                    {t}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </SourceField>
        <Details kind="Quiz" details={details} />
        <section className="border-t border-ed-line pt-5">
          <h2 className="mb-3 text-xl font-semibold">Question types</h2>
          {kinds.map((type) => (
            <div key={type} className="flex min-h-14 items-center justify-between gap-2">
              <div>
                {labels[type]}
                {included.length > 0 && short.includes(type) && (
                  <p className="text-[13px] text-ed-warn">
                    {available[type]
                      ? `Up to ${available[type]} available`
                      : "None available for these topics"}
                  </p>
                )}
              </div>
              <Stepper
                label={labels[type]}
                value={counts[type]}
                onChange={(n) => setCounts({ ...counts, [type]: n })}
              />
            </div>
          ))}
        </section>
        <section className="grid gap-5 border-t border-ed-line pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="font-medium">Difficulty</span>
            <SegmentedControl
              label="Difficulty"
              value={difficulty}
              onChange={setDifficulty}
              options={(["Mixed", "Easy", "Medium", "Hard"] as const).map((value) => ({
                value,
                label: value,
              }))}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Checkbox
              label="Set a time limit"
              checked={limit !== null}
              onChange={() => setLimit(limit === null ? Math.max(1, estimate(counts)) : null)}
            />
            {limit !== null && (
              <div className="flex items-center gap-2">
                <Stepper min={1} value={limit} label="Time limit in minutes" onChange={setLimit} />{" "}
                min
              </div>
            )}
          </div>
        </section>
      </Composer>{" "}
      {creating && (
        <GenerationProgress
          title="Creating quiz"
          steps={[
            "Reading selected topics",
            "Choosing questions",
            "Checking answers",
            "Linking sources",
          ]}
          onCancel={() => start(false)}
          onComplete={finish}
        />
      )}
    </>
  );
}
