import { isEdited } from "../store/authored";
import { questionLabel, request, refusal } from "../ui/instructions";
import { Link } from "react-router";
import { RewriteButton, useProposal } from "../ui/Rewrite";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  GripVertical,
  PenLine,
  Plus,
  ListPlus,
  Trash2,
} from "lucide-react";
import type { ExamQuestion, Source } from "../types";
import { Button, IconButton, Menu, Popover, RichTextView, toast } from "../ui";
import { copyQuestion, modes, rewrite, suggestForSection, uid } from "./generation";
import { Question, type Change } from "./Paper";

interface Context {
  sources: Source[];
  questions: ExamQuestion[];
}
interface Props extends Context {
  docId: string;
  q: ExamQuestion;
  scheme: boolean;
  selected: boolean;
  select: () => void;
  change: Change<ExamQuestion>;
  replace: (next: ExamQuestion) => void;
  move: (from: string, to: string) => void;
  insert: (q: ExamQuestion) => void;
  remove: () => void;
}

function CitationNotes({ q, sources }: { q: ExamQuestion; sources: Source[] }) {
  return (
    <div className="ex-citations">
      {q.citations.map(({ page, sourceId, snippet }, i) => {
        const s = sources.find((x) => x.id === sourceId);
        return (
          <Popover
            label="Source excerpt"
            key={i}
            align="end"
            className="w-80"
            trigger={
              <button type="button" className="ex-cite">
                <span>
                  {s?.format === "pptx" ? "Slide " : "p. "}
                  {page}
                </span>
              </button>
            }
          >
            <p className={"mb-2 wrap-anywhere " + (s ? "font-semibold" : "text-ed-ink-3")}>
              {s?.title ?? "Source removed"}
            </p>
            <RichTextView className="font-ed-paper text-base" value={snippet} />
            {s && (
              <Link
                className="mt-3 block font-medium text-ed-accent underline underline-offset-4"
                to={
                  "/prototype/sources?" +
                  new URLSearchParams({ open: sourceId, page: String(page) })
                }
              >
                Open source
              </Link>
            )}
          </Popover>
        );
      })}
    </div>
  );
}

function revealField(target: EventTarget) {
  if (!(target instanceof Element)) return;
  const field = target.closest("input,[contenteditable=true]");
  if (!field) return;
  requestAnimationFrame(() => {
    const desk = field.closest(".ex-desk");
    if (!desk || field !== document.activeElement) return;
    const bounds = field.getBoundingClientRect();
    const selection = window.getSelection();
    // In a multi-screen answer, keep the caret visible instead of jumping to the field's end.
    const caret =
      bounds.height + 112 >= desk.clientHeight &&
      selection?.rangeCount &&
      field.contains(selection.focusNode)
        ? selection.getRangeAt(0).getBoundingClientRect()
        : bounds;
    const overlap = caret.bottom - desk.getBoundingClientRect().bottom + 88;
    if (overlap > 0) desk.scrollTop += overlap;
  });
}

export function EditableQuestion({
  q: original,
  docId,
  questions,
  sources,
  selected,
  select,
  scheme,
  change: changeOriginal,
  replace,
  move,
  insert,
  remove,
}: Props) {
  const index = questions.indexOf(original);
  const { busy, suggest: propose, bar, value, edit } = useProposal(docId, original, replace);
  const q = value ?? original;
  const change: Change<ExamQuestion> = value
    ? (recipe, key) => {
        const copy = structuredClone(value);
        recipe(copy);
        edit(copy, key);
      }
    : changeOriginal;
  const [target, setTarget] = useState(false);
  const [hovered, setHovered] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tools = toolsRef.current;
    const question = tools?.parentElement;
    const desk = question?.closest(".ex-desk");
    if (!tools || !question || !desk || (!selected && !hovered)) return;

    function position() {
      if (!tools || !question || !desk) return;
      const bounds = desk.getBoundingClientRect();
      const row = question.getBoundingClientRect();
      const height = tools.offsetHeight;
      const ideal = row.top + tools.offsetTop;
      const top = Math.max(bounds.top + 8, Math.min(ideal, bounds.bottom - height - 8));
      const visible = row.top < bounds.bottom && row.bottom > bounds.top;
      tools.style.setProperty("--ex-tools-shift", (visible ? top - ideal : 0) + "px");
    }
    position();
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
    resize?.observe(desk);
    resize?.observe(tools);
    desk.addEventListener("scroll", position);
    return () => {
      resize?.disconnect();
      desk.removeEventListener("scroll", position);
      tools.style.removeProperty("--ex-tools-shift");
    };
  }, [selected, hovered]);
  function addPart() {
    change((item) => {
      if (!item.parts.length) {
        item.parts.push({
          id: uid(),
          stem: item.stem,
          marks: item.marks,
          marking: item.marking,
          answerLines: item.answerLines,
        });
        item.stem = "Answer both parts.";
        item.marking = [];
        item.marks = 0;
        item.answerLines = 0;
      } else if (item.stem === "Answer both parts.") item.stem = "Answer all parts.";
      item.parts.push({ id: uid(), stem: "", marks: 2, marking: [], answerLines: 3 });
    });
    requestAnimationFrame(() =>
      document
        .getElementById("ex-" + q.id)
        ?.querySelector<HTMLElement>(".ex-part:last-child [contenteditable=true]")
        ?.focus(),
    );
  }
  return (
    <section
      className="ex-edit-question"
      id={"ex-" + q.id}
      data-selected={selected}
      aria-label={"Question " + (index + 1) + " and tools"}
      data-target={target}
      onFocus={(e) => {
        select();
        revealField(e.target);
      }}
      onClick={(e) => revealField(e.target)}
      onInput={(e) => revealField(e.target)}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={select}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-exam-question")) {
          e.preventDefault();
          setTarget(true);
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          setTarget(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setTarget(false);
        move(e.dataTransfer.getData("application/x-exam-question"), q.id);
      }}
    >
      <div
        ref={toolsRef}
        className="ex-tools"
        role="group"
        aria-label={"Tools for question " + (index + 1)}
      >
        <div
          className="ex-grip"
          draggable
          title="Drag to move"
          onDragStart={(e) => {
            e.dataTransfer.setData("application/x-exam-question", q.id);
            e.dataTransfer.effectAllowed = "move";
          }}
        >
          <GripVertical size={17} />
        </div>
        <IconButton
          compact
          label="Move up"
          disabled={!index || busy}
          onClick={() => move(q.id, questions[index - 1]!.id)}
        >
          <ArrowUp />
        </IconButton>
        <IconButton
          compact
          label="Move down"
          disabled={index === questions.length - 1 || busy}
          onClick={() => move(q.id, questions[index + 1]!.id)}
        >
          <ArrowDown />
        </IconButton>
        <IconButton compact label="Duplicate question" onClick={() => insert(copyQuestion(q))}>
          <Copy />
        </IconButton>
        <IconButton
          compact
          label="Add part"
          disabled={busy || q.parts.length >= 26}
          onClick={addPart}
        >
          <ListPlus />
          <span className="ex-tool-label">Add part</span>
        </IconButton>
        <RewriteButton
          busy={busy || !!value}
          run={(mode, hint) => {
            const action = request(modes[mode], hint);
            const edited = isEdited(q);
            if (
              !propose(
                (previous) => rewrite(q, mode, hint, sources, questions, previous),
                questionLabel(action, edited),
              )
            )
              return refusal(action, hint, edited, questions, sources, "exam");
          }}
        />
        <IconButton compact className="text-ed-danger" label="Delete question" onClick={remove}>
          <Trash2 />
        </IconButton>
      </div>
      {bar("question", "mt-3")}
      {q.figureId && isEdited(q) && (
        <p role="note" className="mt-2 font-sans text-[13px] text-ed-warn print:hidden">
          Check the question and marking scheme against the figure after your edits.
        </p>
      )}
      <div inert={busy} aria-busy={busy} className={busy ? "ed-writing" : undefined}>
        <Question
          q={q}
          n={index + 1}
          scheme={scheme}
          change={change}
          citations={q.citations.length ? <CitationNotes q={q} sources={sources} /> : null}
        />
      </div>
    </section>
  );
}
export function AddQuestion({
  section,
  questions,
  sources,
  insert,
  show,
}: { section: ExamQuestion[]; insert: (q: ExamQuestion) => void; show: boolean } & Context) {
  return (
    <div className="ex-add" data-empty={show}>
      <Menu
        label="Add question"
        trigger={
          <Button compact variant="ghost">
            <Plus />
            Add question
          </Button>
        }
        items={[
          {
            label: "Write my own",
            icon: <PenLine />,
            onSelect: () =>
              insert({
                id: uid(),
                stem: "",
                parts: [],
                marks: 5,
                marking: [],
                answerLines: 6,
                difficulty: "Medium",
                topic: "",
                citations: [],
              }),
          },
          {
            label: "Suggest from sources",
            icon: <Plus />,
            disabled: !sources.length,
            onSelect: () => {
              const suggestion = suggestForSection(sources, questions, section);
              if (suggestion) insert(suggestion);
              else toast("No unused questions fit this mark value.");
            },
          },
        ]}
      />
    </div>
  );
}
