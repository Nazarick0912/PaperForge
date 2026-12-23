import { useState } from "react";
import { ArrowUp, ArrowDown, ChevronDown, Copy, Ellipsis, Trash2 } from "lucide-react";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  QuestionRewriteRequestSchema,
  type CognitiveLevel,
  type DifficultyLevel,
} from "@paperforge/shared";
import {
  Button,
  ConfirmDialog,
  IconButton,
  Menu,
  RichTextField,
  RichTextView,
  RewriteButton,
  useProposal,
  Select,
  type QuestionAction,
} from "../../components/studio";
import { rewriteQuizQuestion } from "../../lib/api/rewrites";
import {
  draftDoc,
  formatMarks,
  getWorkspace,
  toDoc,
  type QuizDoc,
  type QuizQuestionDoc,
} from "../../lib/workspace";
import { AnswerFields, type Change } from "./AnswerFields";
import { Citation } from "./Citation";
import {
  asType,
  capitalise,
  discardedAnswerFields,
  kinds,
  labels,
  readMarks,
  savedQuiz,
} from "./questions";
import { answer, modelResponse } from "./scoring";

type Props = {
  q: QuizQuestionDoc;
  doc: QuizDoc;
  i: number;
  active: boolean;
  select: () => void;
  change: Change;
  move: (to: number) => void;
  duplicate: () => void;
  remove: () => void;
  save: () => Promise<boolean>;
};

function Marks({
  value,
  change,
}: {
  value: QuizQuestionDoc["marksHundredths"];
  change: (value: QuizQuestionDoc["marksHundredths"]) => void;
}) {
  const [entry, setEntry] = useState<string>();
  const text =
    entry !== undefined && readMarks(entry) === value
      ? entry
      : value === ""
        ? ""
        : formatMarks(value);
  return (
    <label className="inline-flex shrink-0 items-center text-ed-redink">
      [
      <input
        aria-label="Marks"
        data-quiz-field="score"
        inputMode="decimal"
        className="ed-inline ed-number max-w-20 text-center"
        style={{ width: Math.max(1, text.length) + 0.5 + "ch" }}
        value={text}
        onChange={(event) => {
          setEntry(event.target.value);
          change(readMarks(event.target.value));
        }}
        onFocus={(event) => event.target.select()}
        onBlur={() => setEntry(undefined)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      ]
    </label>
  );
}

function Before({ original, proposal }: { original: QuizQuestionDoc; proposal: QuizQuestionDoc }) {
  const previousAnswer = answer(original);
  const context = original.kind === "fillInBlank" ? original.context : undefined;
  const guidance = modelResponse(original)?.guidance;
  const differentOptions =
    original.kind === "mcq" &&
    proposal.kind === "mcq" &&
    JSON.stringify(original.options) !== JSON.stringify(proposal.options);
  return (
    <details className="mb-3 rounded-ed-control bg-ed-canvas px-3 py-2 text-sm" open>
      <summary className="cursor-pointer font-medium">Before rewrite</summary>
      <div className="mt-2 grid gap-2">
        {original.prompt !== proposal.prompt && <RichTextView value={original.prompt} />}
        {context && proposal.kind === "fillInBlank" && context !== proposal.context && (
          <div>
            <strong>Context</strong> <RichTextView value={context} />
          </div>
        )}
        {differentOptions && original.kind === "mcq" && (
          <ul className="list-disc pl-5">
            {original.options.map((option) => (
              <li key={option.id}>
                <RichTextView value={option.content} />
              </li>
            ))}
          </ul>
        )}
        {(differentOptions || previousAnswer !== answer(proposal)) && (
          <div>
            <strong>Answer</strong>{" "}
            {original.kind === "fillInBlank" ||
            (original.kind === "shortAnswer" && original.answer.mode === "exact") ? (
              <p className="whitespace-pre-wrap">{previousAnswer}</p>
            ) : (
              <RichTextView value={previousAnswer} />
            )}
          </div>
        )}
        {original.explanation !== proposal.explanation && (
          <div>
            <strong>Explanation</strong> <RichTextView value={original.explanation} />
          </div>
        )}
        {guidance && guidance !== modelResponse(proposal)?.guidance && (
          <div>
            <strong>Marking guidance</strong> <RichTextView value={guidance} />
          </div>
        )}
      </div>
    </details>
  );
}

export function Question({
  q: original,
  doc,
  i,
  active,
  select,
  change: commit,
  move,
  duplicate,
  remove,
  save,
}: Props) {
  const { suggest, bar, busy, value, edit } = useProposal(doc.id, original, commit);
  const q = value ?? original;
  const change = value ? edit : commit;
  const currentActions = !!value || busy;
  const [pendingChange, setPendingChange] = useState<{
    from: QuizQuestionDoc;
    next: QuizQuestionDoc;
    title: string;
    label: string;
    fields: string[];
  }>();
  const confirmation = pendingChange?.from === q ? pendingChange : undefined;

  function changeAnswer(next: QuizQuestionDoc, title: string, label: string) {
    const fields = discardedAnswerFields(q);
    if (fields.length) setPendingChange({ from: q, next, title, label, fields });
    else change(next);
  }

  function rewrite(action: QuestionAction, hint: string) {
    const input = QuestionRewriteRequestSchema.safeParse({
      instruction: hint ? action + ". " + hint : action,
    });
    if (!input.success) return "Use a shorter rewrite instruction.";
    void suggest(async (signal) => {
      const base = await savedQuiz(doc.id, save);
      signal.throwIfAborted();
      const saved = base.questions.find((item) => item.id === q.id);
      if (!saved) throw new Error("This question is no longer in the saved quiz.");
      const result = await rewriteQuizQuestion(doc.id, q.id, input.data, signal);
      const current = draftDoc(getWorkspace(), doc.id);
      const item = current?.kind === "quiz" && current.questions.find((item) => item.id === q.id);
      const proposed = result.proposedQuestion;
      if (
        JSON.stringify(item) !== JSON.stringify(original) ||
        JSON.stringify(result.originalQuestion) !== JSON.stringify(saved)
      )
        throw new Error("The question changed during the rewrite. Try again.");
      return toDoc({ ...base, questions: [proposed] }).questions[0]!;
    }, action);
  }

  return (
    <section
      id={"quiz-" + q.id}
      aria-label={"Question " + (i + 1)}
      tabIndex={-1}
      className="group/question scroll-mt-4 border-b border-ed-line py-5"
      onFocus={select}
      onPointerDown={select}
    >
      <div className="mb-3 flex flex-wrap items-center gap-1 text-ed-ink-2">
        <span className="mr-1 w-7 shrink-0 font-ed-paper text-xl font-semibold text-ed-ink">
          {i + 1}.
        </span>
        <Menu
          label="Question type"
          trigger={
            <Button variant="ghost" compact className="px-1 text-ed-quiz" disabled={busy}>
              {labels[q.kind]} <ChevronDown />
            </Button>
          }
          items={kinds.map((kind) => ({
            label: labels[kind],
            disabled: kind === q.kind,
            onSelect: () =>
              changeAnswer(
                asType(q, kind),
                "Change to " + (kind === "trueFalse" ? "True or false" : labels[kind]) + "?",
                "Change type",
              ),
          }))}
        />
        <div
          className={
            "ml-auto flex items-center transition-opacity duration-150 " +
            (active
              ? ""
              : "sm:opacity-0 sm:group-hover/question:opacity-100 sm:group-focus-within/question:opacity-100")
          }
        >
          <div data-quiz-field="rewrite" tabIndex={-1}>
            <RewriteButton busy={currentActions} run={rewrite} />
          </div>
          <IconButton
            className="max-md:hidden"
            label="Move question up"
            compact
            disabled={i === 0}
            onClick={() => move(i - 1)}
          >
            <ArrowUp />
          </IconButton>
          <IconButton
            className="max-md:hidden"
            label="Move question down"
            compact
            disabled={i === doc.questions.length - 1}
            onClick={() => move(i + 1)}
          >
            <ArrowDown />
          </IconButton>
          <Menu
            align="end"
            label="Question actions"
            notice={value ? () => "Decide on the suggestion first" : undefined}
            trigger={
              <IconButton compact label="Question actions">
                <Ellipsis />
              </IconButton>
            }
            items={[
              { label: "Move up", icon: <ArrowUp />, disabled: !i, onSelect: () => move(i - 1) },
              {
                label: "Move down",
                icon: <ArrowDown />,
                disabled: i === doc.questions.length - 1,
                onSelect: () => move(i + 1),
              },
              { label: "Duplicate", icon: <Copy />, disabled: currentActions, onSelect: duplicate },
              {
                label: "Delete",
                icon: <Trash2 />,
                danger: true,
                disabled: currentActions,
                onSelect: remove,
              },
            ]}
          />
        </div>
      </div>
      {bar("question")}
      {value && <Before original={original} proposal={value} />}
      <div
        inert={busy}
        className={
          "min-w-0 font-ed-paper text-[18px] leading-snug sm:ml-9 " + (busy ? "ed-writing" : "")
        }
      >
        {q.kind === "fillInBlank" && (
          <div className="mb-3" data-quiz-field="context">
            <p className="mb-1 font-sans text-[13px] font-medium">Context</p>
            <RichTextField
              label="Context"
              value={q.context ?? ""}
              placeholder="Optional"
              onChange={(context) => {
                const next = { ...q };
                if (context) next.context = context;
                else delete next.context;
                change(next, "context");
              }}
            />
          </div>
        )}
        <div className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1 text-xl" data-quiz-field="prompt">
            <RichTextField
              label="Question prompt"
              starterField={q.kind === "fillInBlank" ? undefined : "prompt"}
              value={q.prompt}
              placeholder={
                q.kind === "fillInBlank"
                  ? "Write a question with ____ for the blank"
                  : "Write a question"
              }
              onChange={(prompt) => change({ ...q, prompt }, "prompt")}
            />
          </div>
          <Marks
            value={q.marksHundredths}
            change={(marksHundredths) => change({ ...q, marksHundredths }, "score")}
          />
        </div>
        <AnswerFields
          q={q}
          change={change}
          changeMarking={(next, label) =>
            changeAnswer(next, "Change to " + label + "?", "Change marking")
          }
        />
        <div className="mt-4 text-ed-redink" data-quiz-field="explanation">
          <p className="mb-1 font-sans text-[13px] font-medium">Explanation</p>
          <RichTextField
            label="Explanation"
            starterField="explanation"
            value={q.explanation}
            placeholder="Explain the answer"
            onChange={(explanation) => change({ ...q, explanation }, "explanation")}
          />
        </div>
        <div className="mt-4 grid gap-2 font-sans text-sm sm:grid-cols-2">
          <Select
            label="Difficulty"
            value={q.difficulty ?? ""}
            onChange={(e) => {
              const next = { ...q };
              if (e.target.value) next.difficulty = e.target.value as DifficultyLevel;
              else delete next.difficulty;
              change(next);
            }}
          >
            <option value="">Unspecified</option>
            {DifficultyLevelSchema.options.map((level) => (
              <option key={level} value={level}>
                {capitalise(level)}
              </option>
            ))}
          </Select>
          <Select
            label="Cognitive level"
            value={q.cognitiveLevel ?? ""}
            onChange={(e) => {
              const next = { ...q };
              if (e.target.value) next.cognitiveLevel = e.target.value as CognitiveLevel;
              else delete next.cognitiveLevel;
              change(next);
            }}
          >
            <option value="">Unspecified</option>
            {CognitiveLevelSchema.options.map((level) => (
              <option key={level} value={level}>
                {capitalise(level)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="mt-3 sm:ml-9">
        <Citation references={q.sourceReferences} />
      </div>
      {confirmation && (
        <ConfirmDialog
          open
          title={confirmation.title}
          confirmLabel={confirmation.label}
          onClose={() => setPendingChange(undefined)}
          onConfirm={() => change(confirmation.next)}
        >
          This removes {new Intl.ListFormat("en").format(confirmation.fields)}. The question, marks
          and explanation stay. You can undo this change.
        </ConfirmDialog>
      )}
    </section>
  );
}
