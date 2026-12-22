import { useEntryState } from "../ui/entry";
import { RewriteButton, useProposal, type SlideAction } from "../ui/Rewrite";
import { slideRequest, slideUnavailable, outcomes } from "../ui/instructions";
import type { Refinement } from "./deck";
import { useEffect, useState, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import {
  ArrowLeft,
  ArrowRight,
  Ellipsis,
  Copy,
  Image,
  NotebookText,
  Play,
  Trash2,
} from "lucide-react";
import type { Slide, SlideDeck } from "../types";
import { RewriteNotice } from "../ui/Workflow";
import { outstanding, useDraftEditor, useWorkspace } from "../store";
import { ConfirmDialog, toast, Menu, Button, EditorBar, EmptyState, IconButton } from "../ui";
import {
  changeFigure,
  changedDiagram,
  blankSlide,
  move,
  refine,
  shortenLabel,
  sourceFigure,
  switchLayout,
} from "./deck";
import { Citation, Figures, LayoutMenu, Themes } from "./Tools";
import { DeckExport, Handout, Present } from "./Output";
import { Filmstrip } from "./Filmstrip";
import { SlideView } from "./SlideView";

const refinements: Record<SlideAction, Refinement> = {
  Shorten: "shortened",
  "Simplify language": "simplified",
  "Add an example": "withExample",
  "Turn into a diagram": "diagram",
};
export function SlidesEditor() {
  const { id } = useParams();
  return <Studio key={id} id={id ?? ""} />;
}
function Studio({ id }: { id: string }) {
  const { sources } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const selected = params.get("slide");
  const { key } = useLocation();
  const field = params.get("field");
  useEffect(() => {
    if (field === "deckTitle")
      document.querySelector<HTMLInputElement>('[aria-label="Document title"]')?.focus();
    if (field === "title" || field === "body")
      document
        .querySelector<HTMLElement>(
          field === "title" ? ".pf-head [contenteditable=true]" : ".pf-body [contenteditable=true]",
        )
        ?.focus();
  }, [field, key]);
  function setSelected(id: string) {
    if (selected !== id) setParams({ slide: id }, { replace: true });
  }
  const [panel, setPanel] = useState<"export" | "figure" | "present">();
  const [presenting, setPresenting] = useEntryState<
    { slide: string | null; notes: boolean } | undefined
  >("presenting", undefined);

  const e = useDraftEditor<SlideDeck>(id, !!presenting);
  const fullscreen = useRef<Promise<void> | null>(null);
  const active = !!presenting;
  useLayoutEffect(() => {
    if (!active) return;
    return () => {
      const request = fullscreen.current;
      fullscreen.current = null;
      // Back can unmount the editor before requestFullscreen resolves.
      void request
        ?.then(() => {
          if (document.fullscreenElement === document.documentElement)
            return document.exitFullscreen();
        })
        .catch(() => {});
    };
  }, [active]);
  const back = () => navigate("/prototype/slides");
  const deck = e.doc;
  const slides = deck?.kind === "slides" ? deck.slides : [];
  const index = Math.max(
    0,
    slides.findIndex((s) => s.id === selected),
  );
  const original = slides[index];
  const { busy, start, bar, value, edit, label } = useProposal(id, original, commit);
  const slide = value ?? original;
  const replace = value ? edit : commit;
  function select(n: number) {
    const next = slides[n];
    if (next) {
      setSelected(next.id);
    }
  }
  function reorder(from: number, to: number) {
    if (!slides[to] || !slides[from]) return;
    select(from);
    e.update((d) => {
      d.slides = move(d.slides, from, to);
    });
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        presenting ||
        panel ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          "input,textarea,select,[contenteditable=true],[data-latex],dialog,[role=dialog],[role=menu]",
        )
      )
        return;
      if (busy) return;
      const dir = ["ArrowUp", "ArrowLeft"].includes(event.key)
        ? -1
        : ["ArrowDown", "ArrowRight"].includes(event.key)
          ? 1
          : 0;
      if (!dir || (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key))) return;
      event.preventDefault();
      if (event.altKey) reorder(index, index + dir);
      else select(index + dir);
      if (
        event.target instanceof Element &&
        event.target.closest("nav[aria-label='Slide filmstrip']")
      )
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLButtonElement>("nav[aria-label='Slide filmstrip'] [aria-current]")
            ?.focus(),
        );
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!deck || deck.kind !== "slides" || !slide || !original)
    return (
      <EmptyState
        title="Slide deck not found"
        action={<Button onClick={back}>View slide decks</Button>}
      />
    );
  const source = sources.find((s) => s.id === (slide.citation?.sourceId ?? deck.sourceIds[0]));
  const figure = sourceFigure(source);
  function insert(next: Slide) {
    e.update((d) => {
      d.slides.splice(index + 1, 0, next);
    });
    setSelected(next.id);
  }
  function commit(next: Slide, key?: string) {
    e.update(
      (d) => {
        d.slides[index] = next;
      },
      { coalesceKey: key ? next.id + key : undefined },
    );
  }
  const notesProposal = label === outcomes.discussion;
  const duplicate = () => insert({ ...structuredClone(slide), id: crypto.randomUUID() });
  const remove = () => {
    select(index < slides.length - 1 ? index + 1 : index - 1);
    e.update((d) => {
      d.slides.splice(index, 1);
    });
    toast("Slide removed", () =>
      e.update((d) => {
        if (!d.slides.some((item) => item.id === slide.id)) d.slides.splice(index, 0, original);
      }),
    );
  };
  function present() {
    setPanel(undefined);
    setPresenting({ slide: slides[index]!.id, notes: false });
    if (!document.fullscreenElement && document.fullscreenEnabled) {
      const request = document.documentElement.requestFullscreen();
      fullscreen.current = request;
      void request.catch(() => {
        if (fullscreen.current === request) fullscreen.current = null;
      });
    }
  }
  const close = () => setPanel(undefined);
  return (
    <div
      data-equation-tools
      className="flex min-h-dvh flex-col bg-ed-desk sm:h-dvh [&_header_input]:text-ellipsis"
    >
      <EditorBar
        doc={deck}
        onStatus={(value) =>
          e.update((d) => {
            d.status = value;
          })
        }
        onTitleChange={(title) =>
          e.update(
            (d) => {
              d.title = title;
            },
            { coalesceKey: "title" },
          )
        }
        onBack={back}
        dirty={e.dirty}
        canUndo={e.canUndo}
        canRedo={e.canRedo}
        onUndo={e.undo}
        onRedo={e.redo}
        onSave={e.save}
        onExport={() => setPanel("export")}
        exportDisabled={busy}
      >
        <Button
          title="Present"
          aria-label="Present"
          className="max-sm:w-11 max-sm:border-transparent max-sm:p-0"
          onClick={() =>
            outstanding(deck).some((item) => item.field === "rewrite")
              ? setPanel("present")
              : present()
          }
          disabled={busy}
        >
          <Play />
          <span className="max-sm:hidden">Present</span>
        </Button>
      </EditorBar>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-1 border-b border-ed-line bg-ed-surface px-2 py-1.5 sm:justify-start sm:gap-x-2 sm:px-4">
        <LayoutMenu onChoose={(layout) => insert(blankSlide(layout, figure))} />
        <Menu
          label="Slide actions"
          trigger={
            <IconButton label="Slide actions" className="sm:hidden">
              <Ellipsis />
            </IconButton>
          }
          items={[
            {
              label: "Move slide earlier",
              icon: <ArrowLeft />,
              disabled: !index,
              onSelect: () => reorder(index, index - 1),
            },
            {
              label: "Move slide later",
              icon: <ArrowRight />,
              disabled: index === slides.length - 1,
              onSelect: () => reorder(index, index + 1),
            },
            { label: "Duplicate slide", icon: <Copy />, onSelect: duplicate },
            {
              label: "Delete slide",
              icon: <Trash2 />,
              danger: true,
              disabled: slides.length === 1,
              onSelect: remove,
            },
          ]}
        />
        <IconButton className="max-sm:hidden" label="Duplicate slide" onClick={duplicate}>
          <Copy />
        </IconButton>
        <IconButton
          className="max-sm:hidden"
          label="Delete slide"
          disabled={slides.length === 1}
          onClick={remove}
        >
          <Trash2 />
        </IconButton>
        <span className="mx-1 hidden h-6 w-px bg-ed-line sm:block" />
        <LayoutMenu
          current={slide.layout}
          onChoose={(layout) => replace(switchLayout(slide, layout, figure))}
        />
        <Themes
          slide={slide}
          deck={deck}
          number={index + 1}
          onChange={(id) =>
            e.update((d) => {
              d.themeId = id;
            })
          }
        />
        <RewriteButton
          slide
          canTurnIntoDiagram={
            slide.layout !== "diagram" && !!source?.visuals.some((v) => v.kind === "figure")
          }
          busy={busy || !!value}
          run={(action, hint) => {
            const mode = refinements[action];
            const { intent, multiple } = slideRequest(mode, hint);
            if (multiple) return multiple;
            const next = refine(slide, mode, figure, hint, source);
            if (
              next === slide &&
              ["withExample", "shortened", "simplified", "discussion"].includes(intent) &&
              changedDiagram(slide, source)
            )
              return "This slide's figure has changed, so there's no ready example for it.";
            if (next === slide) return slideUnavailable(intent, hint);
            start(next, intent === "shortened" ? shortenLabel(slide, next) : outcomes[intent]);
          }}
        />

        {slide.layout === "diagram" && (
          <Button
            variant="ghost"
            title="Figure"
            aria-label="Figure"
            className="max-lg:w-11 max-lg:p-0"
            onClick={() => setPanel("figure")}
          >
            <Image />
            <span className="max-lg:hidden">Figure</span>
          </Button>
        )}
        <div className="ed-equations w-11 sm:w-8" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <Filmstrip deck={deck} index={index} select={select} reorder={reorder} />
        <div className="flex min-w-0 flex-1 flex-col sm:overflow-auto">
          <div className="grid place-items-center pt-3 pb-16 sm:min-h-[240px] sm:flex-1 sm:px-5 sm:[container-type:size] sm:max-lg:max-h-[calc(56.25vw+76px)]">
            <div className="relative w-full sm:w-[min(100cqw,177.77cqh)]">
              <div
                inert={busy}
                className={"rounded-ed-paper shadow-ed-paper " + (busy ? "ed-writing" : "")}
              >
                <SlideView
                  key={slide.id + slide.layout}
                  slide={slide}
                  deck={deck}
                  number={index + 1}
                  editable={busy ? undefined : replace}
                  editCourse={(courseCode) =>
                    e.update(
                      (d) => {
                        d.courseCode = courseCode;
                      },
                      { coalesceKey: "course" },
                    )
                  }
                  pickFigure={() => setPanel("figure")}
                />
              </div>
              {!notesProposal &&
                bar("slide", "absolute inset-x-0 top-full z-10 mx-2 mt-1 mb-0 sm:mx-0")}
            </div>
          </div>
          <div className="relative flex flex-col shrink-0 max-lg:flex-1 border-t border-ed-line bg-ed-surface px-4 py-2 sm:px-6">
            <div className="flex min-h-12 sm:min-h-9 items-center justify-between gap-1 sm:gap-2">
              <label
                htmlFor="speaker-notes"
                className="flex shrink-0 items-center gap-2 font-medium"
              >
                <NotebookText size={16} className="max-sm:hidden" />
                <span className="max-sm:hidden">Speaker notes</span>
                <span className="sm:hidden">Notes</span>
              </label>
              {notesProposal && bar("slide", "ml-auto", "Question added")}
              <div className="flex shrink-0 items-center gap-1 text-[13px] whitespace-nowrap text-ed-ink-3 sm:gap-2 max-sm:[&_.ed-button]:px-1">
                <Citation slide={slide} source={source} />
                <span>
                  {index + 1} / {slides.length}
                </span>
              </div>
            </div>
            {slide.layout === "diagram" &&
              slide.notes.trim() &&
              (slide.notesFigure
                ? slide.notesFigure !== slide.figureId
                : changedDiagram(slide, source)) && (
                <div className="flex items-center justify-between gap-2 text-[13px] text-ed-warn">
                  These notes were written for the previous figure.
                  <button
                    type="button"
                    className="min-h-11 underline sm:min-h-8"
                    onClick={() => replace({ ...slide, notesFigure: slide.figureId })}
                  >
                    Dismiss
                  </button>
                </div>
              )}
            <textarea
              id="speaker-notes"
              aria-label="Speaker notes"
              className="block h-24 w-full resize-none rounded-sm py-1 leading-relaxed text-ed-ink-2 sm:h-16 max-lg:flex-1"
              placeholder="Add speaker notes"
              value={slide.notes}
              readOnly={busy}
              onChange={(event) => replace({ ...slide, notes: event.target.value }, "notes")}
            />
          </div>
        </div>
      </div>
      {panel === "figure" && slide.layout === "diagram" && (
        <Figures
          active={slide.figureId}
          close={close}
          choose={(figureId) => {
            replace(changeFigure(slide, figureId, source));
            close();
          }}
        />
      )}
      {panel === "present" && (
        <ConfirmDialog
          open
          title="Present slides"
          onClose={close}
          onConfirm={present}
          confirmLabel="Present"
          danger={false}
        >
          <RewriteNotice doc={deck} close={close} />
        </ConfirmDialog>
      )}
      {presenting && (
        <Present
          deck={deck}
          start={index}
          position={presenting}
          change={setPresenting}
          exit={(n) => {
            setPresenting(undefined);
            select(n);
          }}
        />
      )}
      {panel === "export" && <DeckExport deck={deck} close={close} />}
      <Handout deck={deck} />
    </div>
  );
}
