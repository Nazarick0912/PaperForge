import { isEdited } from "../store/authored";
import { questionLabel, request, refusal } from "../ui/instructions";
import { RewriteButton, useProposal, type QuestionAction } from "../ui/Rewrite";
import { ArrowUp, ArrowDown, ChevronDown, Copy, Ellipsis, Trash2, CircleAlert } from "lucide-react";
import type { Quiz, QuizQuestion } from "../types";
import { useWorkspace } from "../store";
import { Button, IconButton, Menu, RichTextField } from "../ui";
import { AnswerFields, type Change } from "./AnswerFields";
import { CitationPill } from "./Citation";
import { asType, kinds, labels, note } from "./questions";
import { rewrite, type Rewrite } from "./generation";

type Props = {
  q: QuizQuestion;
  doc: Quiz;
  i: number;
  active: boolean;
  select: () => void;
  change: Change;
  move: (to: number) => void;
  duplicate: (visible: QuizQuestion) => void;
  remove: () => void;
};
const modes: Record<QuestionAction, Rewrite> = {
  "Different question": "different",
  "Make it easier": "easier",
  "Make it harder": "harder",
  "Reword more clearly": "reworded",
};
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
}: Props) {
  const { sources } = useWorkspace();
  const { suggest, bar, busy, value, edit } = useProposal(doc.id, original, commit);
  const q = value ?? original;
  const change = value ? edit : commit;
  const warning = note(q);
  return (
    <section
      id={"quiz-" + q.id}
      aria-label={"Question " + (i + 1)}
      className="group/question scroll-mt-4 border-b border-ed-line py-5"
      onFocus={select}
      onPointerDown={select}
    >
      <div className="mb-3 flex items-center gap-1 text-ed-ink-2">
        <span className="mr-1 w-7 shrink-0 font-ed-paper text-xl font-semibold text-ed-ink">
          {i + 1}.
        </span>
        <Menu
          label="Question type"
          trigger={
            <Button variant="ghost" compact className="px-1 text-ed-quiz">
              {labels[q.type]}
              <ChevronDown />
            </Button>
          }
          items={kinds.map((type) => ({
            label: labels[type],
            disabled: type === q.type,
            onSelect: () => change(asType(q, type)),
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
          <RewriteButton
            busy={busy || !!value}
            run={(mode, hint) => {
              const change = request(modes[mode], hint);
              const edited = isEdited(q);
              const scope = sources.filter((s) => doc.sourceIds.includes(s.id));
              if (
                !suggest(
                  (previous) => rewrite(q, modes[mode], scope, doc.questions, hint, previous),
                  questionLabel(change, edited),
                )
              )
                return refusal(change, hint, edited, doc.questions, scope, "quiz");
            }}
          />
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
              { label: "Duplicate", icon: <Copy />, onSelect: () => duplicate(q) },
              { label: "Delete", icon: <Trash2 />, danger: true, onSelect: remove },
            ]}
          />
        </div>
      </div>
      {bar("question")}
      <div
        inert={busy}
        className={
          "min-w-0 font-ed-paper text-[18px] leading-snug sm:ml-9 " + (busy ? "ed-writing" : "")
        }
      >
        <div className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1 text-xl">
            <RichTextField
              label="Question prompt"
              value={q.prompt}
              placeholder={
                q.type === "fillBlank"
                  ? "Write a question with ____ for the blank"
                  : "Write a question"
              }
              onChange={(prompt) => change({ ...q, prompt }, "prompt")}
            />
          </div>
          <label className="inline-flex shrink-0 items-center text-ed-redink">
            [
            <input
              aria-label="Marks"
              type="number"
              min={1}
              max={999}
              className="ed-number ed-inline text-center"
              style={{ width: Math.max(1, String(q.marks).length) + 0.5 + "ch" }}
              value={q.marks}
              onChange={(e) => {
                const marks = Math.min(999, Math.round(Number(e.target.value)));
                if (marks > 0) change({ ...q, marks }, "marks");
              }}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
            ]
          </label>
        </div>
        <AnswerFields q={q} change={change} />
        <div className="mt-4 text-ed-redink">
          <p className="mb-1 font-sans text-[13px] font-medium">Explanation</p>
          <RichTextField
            label="Explanation"
            value={q.explanation}
            placeholder="Explain the answer"
            onChange={(explanation) => change({ ...q, explanation }, "explanation")}
          />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 sm:ml-9">
        <CitationPill citation={q.citation} />
        <span className="text-xs text-ed-ink-3">{q.topic}</span>
        {warning && (
          <span className="inline-flex items-center gap-1 text-[13px] text-ed-warn">
            <CircleAlert size={14} />
            {warning}
          </span>
        )}
      </div>
    </section>
  );
}
