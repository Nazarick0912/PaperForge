import { DraftConflict, EditorLoadError } from "../../components/studio/DraftConflict";
import { useEffect, useLayoutEffect, useState, useRef, type ComponentProps } from "react";
import { printedCourseCode } from "@paperforge/shared";
import { flushSync } from "react-dom";
import { PaperFormat, useFormatPanel } from "../../components/studio/PaperFormat";
import { count as describeCount } from "../../components/studio/documents";
import { useLocation, useParams, useSearchParams } from "react-router";
import {
  CircleAlert,
  Eye,
  GripVertical,
  List,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  useWorkspace,
  isStarterText,
  newQuizQuestion,
  outstanding,
  quizMarks,
  toCanonical,
  useDraftEditor,
  type Issue,
  type QuizDoc,
  type QuizQuestionDoc,
} from "../../lib/workspace";
import {
  Button,
  Drawer,
  EditorBar,
  useEditorBack,
  IconButton,
  Menu,
  Metadata,
  OutlineItem,
  SuggestionWaiting,
  RichTextView,
  Skeleton,
  outlineText,
  toastWarning,
  useEntryState,
  useEntryScroll,
} from "../../components/studio";
import { Question } from "./Question";
import { copyQuestion, kinds, labels, letter, move, savedQuiz } from "./questions";
import { hub } from "./Hub";
import { Student } from "./Student";
import { QuizExport } from "./Export";

const fields = new Set([
  "explanation",
  "prompt",
  "model",
  "accepted",
  "choices",
  "correct",
  "context",
  "guidance",
  "score",
  "rewrite",
]);
const focusable = 'input,textarea,button:enabled,[contenteditable="true"]';
function reveal(root: HTMLElement | null, id?: string, field?: string | null) {
  if (!root) return;
  let target: HTMLElement | null = null;
  if (id) {
    const section = document.getElementById("quiz-" + id);
    const choiceCode = /^choice-(\d+)-code-(\d+)$/.exec(field ?? "");
    const name = choiceCode ? "choices" : field;
    const selector =
      name && fields.has(name)
        ? '[data-quiz-field="' + name + '"]:not([inert] *, .ed-original *)'
        : null;
    let wrapper: HTMLElement | undefined | null;
    if (selector && choiceCode) {
      const choice = section?.querySelectorAll(selector).item(Number(choiceCode[1]));
      wrapper = choice?.querySelectorAll("textarea").item(Number(choiceCode[2]));
    } else if (selector) {
      wrapper =
        section?.querySelector<HTMLElement>(selector + "[data-quiz-invalid]") ??
        section?.querySelector<HTMLElement>(selector);
    }
    target =
      field === "rewrite"
        ? (section?.querySelector<HTMLElement>('.ed-item-pill [aria-checked="true"]') ?? section)
        : wrapper?.matches(focusable)
          ? wrapper
          : (wrapper?.querySelector<HTMLElement>(focusable) ?? section);
  } else if (field === "documentTitle") {
    target = root.querySelector('[aria-label="Document title"]');
  } else if (field === "add") {
    target = root.querySelector("[data-quiz-add] button");
  } else if (field === "score") {
    target = root.querySelector('[aria-label="Marks"]:not([inert] *, .ed-original *)');
  }
  target?.focus({ preventScroll: true });
  target?.scrollIntoView?.({ block: field ? "center" : "start" });
}

function QuizPaper({ doc }: { doc: QuizDoc }) {
  const [printing, setPrinting] = useState(false);
  useLayoutEffect(() => {
    // The browser snapshots the page before React's normal event batch would commit.
    const start = () => flushSync(() => setPrinting(true));
    const stop = () => setPrinting(false);
    window.addEventListener("beforeprint", start);
    window.addEventListener("afterprint", stop);
    return () => {
      window.removeEventListener("beforeprint", start);
      window.removeEventListener("afterprint", stop);
    };
  }, []);
  if (!printing) return null;

  return (
    <article className="hidden font-ed-paper print:block" aria-label="Quiz question paper">
      <header className="border-b pb-4 text-center">
        <p>{printedCourseCode(doc.presentationProfile, doc.courseCode)}</p>
        <h1 className="text-2xl font-semibold">{doc.title || "Untitled quiz"}</h1>
        <p>
          {describeCount(doc.questions.length, "question")} ·{" "}
          {describeCount(quizMarks(doc), "mark")}
        </p>
      </header>
      <ol className="list-decimal pl-6">
        {doc.questions.map((question) => (
          <li key={question.id} className="break-inside-avoid py-3 pl-2">
            {question.kind === "fillInBlank" && question.context && (
              <p className="mb-2">
                <RichTextView value={question.context} />
              </p>
            )}
            <div className="flex items-start justify-between gap-4">
              <RichTextView
                className="min-w-0"
                value={
                  question.kind !== "fillInBlank" && isStarterText(question.prompt, "prompt")
                    ? ""
                    : question.prompt
                }
              />
              <span className="shrink-0">
                [{describeCount((question.marksHundredths || 0) / 100, "mark")}]
              </span>
            </div>
            {question.kind === "mcq" ? (
              <ul className="mt-2 space-y-1">
                {question.options.map((choice, index) => (
                  <li key={choice.id}>
                    {letter(index)}. <RichTextView value={choice.content} />
                  </li>
                ))}
              </ul>
            ) : question.kind === "trueFalse" ? (
              <p className="mt-2">A. True &emsp; B. False</p>
            ) : (
              <div className="mt-3 space-y-3" aria-hidden="true">
                <div className="h-5 border-b" />
                {question.kind === "shortAnswer" && <div className="h-5 border-b" />}
              </div>
            )}
          </li>
        ))}
      </ol>
    </article>
  );
}

export function QuizEditor() {
  const { id } = useParams();
  return <Editor key={id} id={id ?? ""} />;
}
function Editor({ id }: { id: string }) {
  const back = useEditorBack(hub);
  const [params, set] = useSearchParams();
  const selected = params.get("q");
  const preview = params.get("view") === "student";
  const e = useDraftEditor<QuizDoc>("quiz", id, preview);
  const { reviews } = useWorkspace();
  const doc = e.doc;
  const field = params.get("field");
  const { key, state } = useLocation();
  const issues = doc ? outstanding(doc, reviews).filter((item) => item.field !== "rewrite") : [];
  const starter = issues.find((item) => item.starter);
  const unavailablePreview = preview && !!starter;
  useEffect(() => {
    if (!unavailablePreview) return;
    const next = new URLSearchParams(params);
    next.delete("view");
    set(next, { replace: true, state });
  }, [unavailablePreview, params, set, state]);
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<{ key: string; id: string }>();
  const explicitScroll = useRef<number | undefined>(undefined);
  const directSelection = useRef<string>(null);
  const editing = useRef<string>(undefined);
  const restore = useEntryScroll("quiz-editor");
  const ready = !!doc;
  useLayoutEffect(() => {
    if (sheet.current && !preview && !field && !selected) return restore(sheet.current);
  }, [restore, preview, field, selected, ready]);
  useLayoutEffect(() => {
    if (!preview && ready && selected !== directSelection.current) {
      reveal(root.current, selected ?? undefined, field);
    } else if (!preview && ready && !selected && field) {
      reveal(root.current, undefined, field);
    }
    // The scroll event from an explicit jump arrives after the layout effect.
    explicitScroll.current = selected || field ? sheet.current?.scrollTop : undefined;
    directSelection.current = null;
  }, [preview, selected, field, key, ready]);
  const [exporting, setExporting] = useState(false);
  const panel = useFormatPanel();
  const [wide, setWide] = useState(() => window.innerWidth >= 1024);
  useLayoutEffect(() => {
    const resize = () => setWide(window.innerWidth >= 1024);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const [drawer, toggle] = useState(false);
  const [outline, show] = useEntryState("outline", true);
  const [over, hover] = useState<number>();
  const current = visible?.key === key ? visible.id : selected;
  const active = doc?.questions.find((q) => q.id === current)?.id ?? doc?.questions[0]?.id;
  useLayoutEffect(() => {
    const button = root.current?.querySelector<HTMLElement>(".ed-quiz-outline [aria-current]");
    if (button?.offsetHeight) button.scrollIntoView?.({ block: "nearest" });
  }, [active, outline, preview]);
  if (!doc) {
    if (e.status === "loading")
      return (
        <div role="status" className="p-8">
          <Skeleton className="h-80" />
          <span className="sr-only">Loading quiz</span>
        </div>
      );
    return (
      <EditorLoadError
        label="quiz"
        error={e.error}
        onBack={back}
        retry={e.status === "error" ? e.retry : undefined}
      />
    );
  }
  if (e.conflict)
    return (
      <DraftConflict
        onBack={back}
        saved={e.conflict}
        draft={doc}
        onDiscard={e.discard}
        onKeep={e.keepDraft}
      />
    );
  const { questions } = doc;

  function followScroll(container: HTMLElement) {
    if (explicitScroll.current === container.scrollTop) return;
    explicitScroll.current = undefined;
    const line = container.getBoundingClientRect().top + container.clientHeight / 3;
    const bottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
    const next = bottom
      ? questions.at(-1)
      : questions.find((q) => {
          const box = document.getElementById("quiz-" + q.id)?.getBoundingClientRect();
          return box && box.bottom > line;
        });
    if (next && next.id !== active) setVisible({ key, id: next.id });
  }
  const currentDoc = doc;
  const onlyQuestions = new Map(
    issues.flatMap((item) => (item.itemId ? [[item.itemId, item.text]] : [])),
  );
  const result = preview ? toCanonical(doc, e.base) : undefined;

  function select(id?: string, field?: string) {
    const next = new URLSearchParams(params);
    if (id) next.set("q", id);
    else next.delete("q");
    if (field) next.set("field", field);
    else next.delete("field");
    if (next.toString() !== params.toString()) set(next, { replace: true, state });
  }
  function view(student: boolean) {
    const next = new URLSearchParams(params);
    if (student) {
      e.suspendShortcuts();
      // A fresh attempt starts at question 1, wherever the editor was.
      editing.current = active;
      next.set("view", "student");
      next.delete("q");
      next.delete("field");
    } else {
      next.delete("view");
      if (!selected && editing.current) next.set("q", editing.current);
    }
    set(next, { replace: true, state });
  }
  if (preview && !starter && result?.ok)
    return <Student doc={doc} leave={() => view(false)} initial={selected} onSelect={select} />;

  function jump(item: Pick<Issue, "itemId" | "field">) {
    toggle(false);
    setVisible(undefined);
    select(item.itemId, item.field);
    if ((item.itemId ?? null) === selected && (item.field ?? null) === field)
      requestAnimationFrame(() => {
        reveal(root.current, item.itemId, item.field);
        explicitScroll.current = sheet.current?.scrollTop;
      });
  }
  function reorder(from: number, to: number) {
    if (!questions[from] || !questions[to] || from === to) return;
    e.update((d) => {
      d.questions = move(d.questions, from, to);
    });
    jump({ itemId: questions[from].id });
  }
  function insert(next: QuizQuestionDoc, at = questions.length) {
    e.update((d) => {
      d.questions.splice(at, 0, next);
    });
    jump({ itemId: next.id });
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
        onSelect: () => insert(newQuizQuestion(type)),
      }))}
    />
  );
  const changeFormat: ComponentProps<typeof PaperFormat>["onChange"] = (profile, options) =>
    e.update((d) => {
      d.presentationProfile = profile;
    }, options);
  const format = (
    <PaperFormat
      key={panel.headerRequest}
      startAtHeader={panel.headerRequest > 0}
      quiz
      value={doc.presentationProfile}
      courseCode={doc.courseCode}
      onChange={changeFormat}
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
          onClick={() => jump({ itemId: q.id })}
        >
          <GripVertical
            size={15}
            className="shrink-0 cursor-grab text-ed-line-strong group-hover:text-ed-ink-2"
          />
          <OutlineItem number={i + 1} text={q.prompt} topic="" detail={labels[q.kind]} />
          {reviews[doc.id]?.[q.id]?.pending && <SuggestionWaiting />}
          {onlyQuestions.has(q.id) && (
            <CircleAlert
              aria-label={onlyQuestions.get(q.id)}
              className="ml-auto shrink-0 text-ed-warn"
              size={15}
            />
          )}
        </button>
      ))}
    </div>
  );
  function revealStarter() {
    if (!starter) return false;
    jump(starter);
    toastWarning(starter.text);
    return true;
  }
  function tryQuiz() {
    if (revealStarter()) return;
    const result = toCanonical(currentDoc, e.base);
    if (result.ok) view(true);
    else {
      const first = result.issues[0];
      if (first) {
        jump(first);
        toastWarning(first.text);
      }
    }
  }
  return (
    <>
      <div ref={root} data-equation-tools className="flex h-dvh flex-col print:hidden">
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
          onCourseChange={(code) =>
            e.update((d) => {
              d.courseCode = code;
            })
          }
          saving={e.saving}
          saveError={e.saveError}
          onBack={back}
          dirty={e.dirty}
          pending={e.pending}
          canUndo={e.canUndo}
          canRedo={e.canRedo}
          onUndo={e.undo}
          onRedo={e.redo}
          onSave={e.save}
          onExport={() => setExporting(true)}
          exportDisabled={e.saving}
        >
          <div className="ed-equations w-11 sm:w-8" />
          {!outline && (
            <IconButton label="Show outline" className="max-md:hidden" onClick={() => show(true)}>
              <PanelLeftOpen />
            </IconButton>
          )}
          <Button
            title="Try quiz"
            aria-label="Try quiz"
            className="max-sm:w-11 max-sm:border-transparent max-sm:p-0"
            onClick={tryQuiz}
          >
            <Eye />
            <span className="max-sm:hidden">Try quiz</span>
          </Button>
        </EditorBar>
        <div className="flex flex-wrap items-center gap-2 border-b border-ed-line bg-ed-surface px-3 py-1">
          <Button
            compact
            variant="ghost"
            aria-expanded={panel.open}
            className="aria-expanded:bg-ed-sunken aria-expanded:text-ed-ink"
            onClick={panel.toggle}
          >
            <SlidersHorizontal className="max-sm:hidden" />
            Paper format
          </Button>
          <div className="ml-auto flex items-center gap-2 md:hidden">
            <Button
              variant="ghost"
              aria-label="Question list"
              className="max-sm:w-11 max-sm:p-0"
              onClick={() => toggle(true)}
            >
              <List />
              <span className="max-sm:hidden">Question list</span>
            </Button>
            {add}
          </div>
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
              <div className="mt-3 grid gap-3 p-1">{add}</div>
            </aside>
          )}
          <Drawer title="Questions" open={drawer} onClose={() => toggle(false)} footer={add}>
            {list}
          </Drawer>
          <div
            ref={sheet}
            onScroll={(event) => followScroll(event.currentTarget)}
            // A suggestion can change the height of a question above the viewport.
            style={{ overflowAnchor: e.pending ? "none" : undefined }}
            className="ed-quiz-sheet relative min-w-0 flex-1 overflow-y-auto p-2 lg:p-7"
          >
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
                    setVisible(undefined);
                    if (selected !== q.id) {
                      directSelection.current = q.id;
                      select(q.id);
                    }
                  }}
                  move={(to) => reorder(i, to)}
                  duplicate={() => insert(copyQuestion(doc, q), i + 1)}
                  save={e.save}
                  remove={() => {
                    const following = questions[i + 1]?.id;
                    select(following ?? questions[i - 1]?.id);
                    e.removeItem("Question", (d) => d.questions, q.id);
                  }}
                  change={(next, field) =>
                    e.update(
                      (d) => {
                        const index = d.questions.findIndex((item) => item.id === q.id);
                        if (index >= 0) d.questions[index] = next;
                      },
                      { coalesceKey: field ? q.id + field : undefined },
                    )
                  }
                />
              ))}
              <div className="mt-6 flex justify-center" data-quiz-add>
                {add}
              </div>
            </article>
          </div>
          {panel.open &&
            (wide ? (
              <aside
                aria-label="Paper format"
                className="w-80 shrink-0 overflow-y-auto overscroll-contain border-l border-ed-line bg-ed-surface p-4"
              >
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-base font-semibold">Paper format</h2>
                  <IconButton label="Close paper format" onClick={panel.close}>
                    <X />
                  </IconButton>
                </div>
                {format}
              </aside>
            ) : (
              <Drawer title="Paper format" open onClose={panel.close}>
                {format}
              </Drawer>
            ))}
        </div>
      </div>
      <QuizPaper doc={doc} />
      {exporting && (
        <QuizExport
          doc={doc}
          dirty={e.dirty}
          blocked={issues.length > 0 || !!e.pending}
          save={(signal) => savedQuiz(currentDoc.id, () => e.save(signal))}
          close={() => setExporting(false)}
          changeFormat={changeFormat}
          editHeader={panel.editHeader}
          jump={(itemId) => jump({ itemId })}
        />
      )}
    </>
  );
}
