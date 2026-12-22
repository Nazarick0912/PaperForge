import { useEntryState, useEntryScroll } from "../ui/entry";
import { count as describeCount } from "../documents";
import { durationText, Metadata } from "../ui";
import { OutlineItem, outlineText } from "../ui/OutlineItem";
import { useLayoutEffect, useState, useRef } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import {
  CircleAlert,
  Eye,
  GripVertical,
  List,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useDraftEditor, quizMarks } from "../store";
import { Button, Drawer, EditorBar, EmptyState, IconButton, Menu, toast } from "../ui";
import type { Quiz, QuizQuestion } from "../types";
import { Question } from "./Question";
import { asType, fresh, kinds, labels, note, issue, move } from "./questions";
import { hub } from "./Hub";
import { Student } from "./Student";
import { QuizExport } from "./Export";

const targets: Record<string, string> = {
  explanation: '[aria-label="Explanation"]',
  prompt: '[aria-label="Question prompt"]',
  model: '[aria-label="Model answer"]',
  accepted: '[aria-label="Add accepted answers"]',
  choices: '[aria-label^="Choice "][contenteditable=true]:empty',
  correct: '[aria-label^="Mark "][aria-label$=" as correct"]',
};
function revealQuestion(id: string, field?: string | null) {
  const target = document.getElementById("quiz-" + id);
  const selector = field && Object.hasOwn(targets, field) && targets[field];
  const control =
    selector &&
    (target?.querySelector<HTMLElement>(selector) ??
      target?.querySelector<HTMLElement>('[aria-label="Choice A"]'));
  if (control) {
    control.focus({ preventScroll: true });
    control.scrollIntoView?.({ block: "center" });
  } else target?.scrollIntoView?.({ block: "start" });
}

export function QuizEditor() {
  const { id } = useParams();
  return <Editor key={id} id={id ?? ""} />;
}
function Editor({ id }: { id: string }) {
  const go = useNavigate();
  const [params, set] = useSearchParams();
  const selected = params.get("q");
  const preview = params.get("view") === "student";
  const e = useDraftEditor<Quiz>(id, preview);
  const field = params.get("field");
  const { key } = useLocation();
  const explanation = field === "explanation";
  const directSelection = useRef<string>(null);
  useLayoutEffect(() => {
    if (!preview && selected && selected !== directSelection.current)
      revealQuestion(selected, field);
    if (field === "documentTitle")
      document.querySelector<HTMLInputElement>('[aria-label="Document title"]')?.focus();
    if (field === "add")
      document.querySelector<HTMLElement>("article > div:last-child button")?.focus();
    directSelection.current = null;
  }, [preview, selected, field, key]);
  const restore = useEntryScroll("quiz-editor-" + (selected ?? ""));
  useLayoutEffect(() => {
    const sheet = document.querySelector<HTMLElement>(".ed-quiz-sheet");
    if (sheet && !preview && !field) return restore(sheet);
  }, [restore, preview, field]);
  const [open, exporting] = useState(false);
  const [drawer, toggle] = useState(false);
  const [outline, show] = useEntryState("outline", true);
  const [over, hover] = useState<number>();
  const doc = e.doc;
  if (doc?.kind !== "quiz")
    return (
      <EmptyState
        title="Quiz not found"
        action={<Button onClick={() => go(hub)}>View quizzes</Button>}
      >
        This quiz is no longer available.
      </EmptyState>
    );
  const { questions } = doc;
  const active = questions.find((q) => q.id === selected)?.id ?? questions[0]?.id;
  const invalid = questions.find((q) => issue(q));
  const missing = questions.filter((q) => note(q));
  const valid = !!questions.length && !invalid;
  function select(id?: string, field = false) {
    if (id === selected && (!field || explanation)) return;
    const next = new URLSearchParams(params);
    if (id) next.set("q", id);
    else next.delete("q");
    if (field) next.set("field", "explanation");
    else next.delete("field");
    set(next, { replace: true });
  }
  function view(student: boolean) {
    const next = new URLSearchParams(params);
    if (student) {
      e.suspendShortcuts();
      next.set("view", "student");
    } else next.delete("view");
    set(next, { replace: true });
  }
  if (preview && valid)
    return <Student doc={doc} leave={() => view(false)} initial={selected} onSelect={select} />;
  function jump(id: string, field = false) {
    select(id, field);
    toggle(false);
    if (id === selected)
      requestAnimationFrame(() => revealQuestion(id, field ? "explanation" : null));
  }
  const incomplete = missing.length > 0 && (
    <button
      className="inline-flex min-h-11 items-center justify-center gap-1 text-[13px] text-ed-warn hover:underline sm:min-h-8"
      onClick={() => {
        const next = missing[(missing.findIndex((q) => q.id === active) + 1) % missing.length]!;
        jump(next.id, !issue(next));
      }}
    >
      <CircleAlert size={15} />
      {missing.length} incomplete
    </button>
  );
  function reorder(from: number, to: number) {
    if (!questions[from] || !questions[to] || from === to) return;
    e.update((d) => {
      d.questions = move(d.questions, from, to);
    });
    jump(questions[from].id);
  }
  function insert(next: QuizQuestion, at = questions.length) {
    e.update((d) => {
      d.questions.splice(at, 0, next);
    });
    jump(next.id);
  }
  const add = (
    <Menu
      label="Add question"
      trigger={
        <Button>
          <Plus />
          Add question
        </Button>
      }
      items={kinds.map((type) => ({
        label: labels[type],
        onSelect: () =>
          insert(
            asType(
              {
                id: crypto.randomUUID(),
                prompt: "",
                marks: 1,
                difficulty: "Medium",
                topic: "",
                explanation: "",
              },
              type,
            ),
          ),
      }))}
    />
  );
  const list = (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1 p-1">
      {questions.map((q, i) => (
        <button
          className={
            "group flex min-h-11 w-full items-center gap-2 rounded-ed-control px-2 text-left text-[13px] hover:bg-ed-sunken aria-[current=step]:bg-ed-accent-soft aria-[current=step]:text-ed-accent " +
            (over === i ? "ring-2 ring-ed-accent" : "")
          }
          key={q.id}
          draggable
          aria-current={active === q.id ? "step" : undefined}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          title={outlineText(q.prompt)}
          aria-description="Drag or press Alt + Up or Down to reorder"
          onDragStart={(ev) => ev.dataTransfer.setData("application/x-quiz", String(i))}
          onDragOver={(ev) => {
            ev.preventDefault();
            hover(i);
          }}
          onDragEnd={() => hover(undefined)}
          onDrop={(ev) => {
            ev.preventDefault();
            hover(undefined);
            const from = ev.dataTransfer.getData("application/x-quiz");
            if (from) reorder(Number(from), i);
          }}
          onKeyDown={(ev) => {
            if (ev.altKey && ["ArrowDown", "ArrowUp"].includes(ev.key)) {
              ev.preventDefault();
              reorder(i, i + (ev.key === "ArrowDown" ? 1 : -1));
            }
          }}
          onClick={() => jump(q.id)}
        >
          <GripVertical
            size={15}
            className="shrink-0 cursor-grab text-ed-line-strong group-hover:text-ed-ink-2"
          />
          <OutlineItem number={i + 1} text={q.prompt} topic={q.topic} detail={labels[q.type]} />
          {note(q) && (
            <CircleAlert aria-label={note(q)} className="ml-auto shrink-0 text-ed-warn" size={15} />
          )}
        </button>
      ))}
    </div>
  );
  function check(action: () => void) {
    if (valid) action();
    else if (invalid) {
      jump(invalid.id);
      toast(issue(invalid)!);
    } else toast("Add a question first");
  }
  return (
    <>
      <div data-equation-tools className="flex h-dvh flex-col print:hidden">
        <EditorBar
          doc={doc}
          onStatus={(value) =>
            e.update((d) => {
              d.status = value;
            })
          }
          onTitleChange={(t) =>
            e.update(
              (d) => {
                d.title = t;
              },
              { coalesceKey: "title" },
            )
          }
          onBack={() => go(hub)}
          dirty={e.dirty}
          canUndo={e.canUndo}
          canRedo={e.canRedo}
          onUndo={e.undo}
          onRedo={e.redo}
          onSave={e.save}
          onExport={() => exporting(true)}
        >
          <div className="ed-equations w-11 sm:w-8" />
          {!outline && (
            <IconButton label="Show outline" className="max-md:hidden" onClick={() => show(true)}>
              <PanelLeftOpen />
            </IconButton>
          )}
          <Button
            title="Student preview"
            aria-label="Student preview"
            className="max-sm:w-11 max-sm:border-transparent max-sm:p-0"
            onClick={() => check(() => view(true))}
          >
            <Eye />
            <span className="max-sm:hidden">Student preview</span>
          </Button>
        </EditorBar>
        <div className="flex items-center justify-between border-b border-ed-line bg-ed-surface px-3 py-1 md:hidden">
          <Button
            variant="ghost"
            aria-label="Question list"
            className="max-sm:w-11 max-sm:p-0"
            onClick={() => toggle(true)}
          >
            <List />
            <span className="max-sm:hidden">Question list</span>
          </Button>
          {incomplete}
          {add}
        </div>
        <div className="flex min-h-0 flex-1 bg-ed-desk">
          {outline && (
            <aside className="ed-quiz-outline hidden w-[208px] lg:w-[264px] shrink-0 flex-col border-r border-ed-line bg-ed-surface p-3 md:flex">
              <div className="mb-3 flex items-center justify-between pl-3">
                <h2 className="font-semibold">Questions ({questions.length})</h2>
                <IconButton label="Hide outline" onClick={() => show(false)}>
                  <PanelLeftClose />
                </IconButton>
              </div>
              <div className="min-h-0 overflow-y-auto">{list}</div>
              <div className="mt-3 grid gap-3 p-1">
                {add}
                {incomplete}
              </div>
            </aside>
          )}
          <Drawer title="Questions" open={drawer} onClose={() => toggle(false)} footer={add}>
            {list}
          </Drawer>
          <div className="ed-quiz-sheet min-w-0 flex-1 overflow-y-auto p-2 lg:p-7">
            <article className="mx-auto max-w-[810px] rounded-ed-paper bg-ed-surface px-4 py-6 shadow-ed-paper sm:px-6 sm:py-10 lg:px-14">
              <header className="border-b border-ed-line-strong pb-6 text-center">
                <Metadata
                  className="justify-center font-medium text-ed-quiz"
                  items={[doc.courseCode, "Quiz"]}
                />
                <h1 className="my-2 font-ed-paper text-[28px] leading-tight font-semibold wrap-anywhere">
                  {doc.title || "Untitled quiz"}
                </h1>
                <Metadata
                  className="justify-center text-[13px] text-ed-ink-2"
                  items={[
                    describeCount(questions.length, "question"),
                    describeCount(quizMarks(doc), "mark"),
                    doc.timeLimitMinutes ? durationText(doc.timeLimitMinutes) : "No time limit",
                  ]}
                />
              </header>
              {questions.map((q, i) => (
                <Question
                  q={q}
                  key={q.id}
                  doc={doc}
                  i={i}
                  active={active === q.id}
                  select={() => {
                    if (selected !== q.id) directSelection.current = q.id;
                    select(q.id);
                  }}
                  move={(to) => reorder(i, to)}
                  duplicate={(visible) => insert(fresh(visible), i + 1)}
                  remove={() => {
                    select((questions[i + 1] ?? questions[i - 1])?.id);
                    toast("Question removed", () =>
                      e.update((d) => {
                        if (!d.questions.some((item) => item.id === q.id))
                          d.questions.splice(i, 0, q);
                      }),
                    );
                    e.update((d) => {
                      d.questions.splice(i, 1);
                    });
                  }}
                  change={(next, field) =>
                    e.update(
                      (d) => {
                        d.questions[i] = next;
                      },
                      { coalesceKey: field ? q.id + field : undefined },
                    )
                  }
                />
              ))}
              <div className="mt-6 flex justify-center">{add}</div>
            </article>
          </div>
        </div>
      </div>
      <QuizExport open={open} close={() => exporting(false)} doc={doc} />
    </>
  );
}
