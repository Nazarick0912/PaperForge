import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, NotebookText, RotateCw, X } from "lucide-react";
import type { SlideDeck } from "../types";
import { Button, ExportDialog, IconButton } from "../ui";
import { SlideView, SlidesCover } from "./SlideView";
import "./output.css";

const rotateHintKey = "paperforge:present-rotate-hint";
let sawRotateHint = false;

function shouldShowRotateHint() {
  if (
    sawRotateHint ||
    !window.matchMedia?.("(max-width: 639px) and (orientation: portrait)").matches
  )
    return false;
  try {
    return !sessionStorage.getItem(rotateHintKey);
  } catch {
    return true;
  }
}

export function Present({
  deck,
  start,
  position,
  change,
  exit,
}: {
  deck: SlideDeck;
  start: number;
  position: { slide: string | null; notes: boolean };
  change: (next: { slide: string | null; notes: boolean }) => void;
  exit: (index: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [idle, setIdle] = useState(false);
  const [rotateHint, setRotateHint] = useState(shouldShowRotateHint);
  useLayoutEffect(() => {
    if (!rotateHint) return;
    sawRotateHint = true;
    try {
      sessionStorage.setItem(rotateHintKey, "1");
    } catch {
      // The in-memory flag covers subsequent presentations in this page.
    }
  }, [rotateHint]);
  function wake() {
    clearTimeout(timer.current);
    setIdle(false);
    timer.current = setTimeout(() => setIdle(true), 2600);
  }
  const { slide, notes } = position;
  const found = deck.slides.findIndex((s) => s.id === slide);
  const index = slide === null ? deck.slides.length : found < 0 ? start : found;
  const setIndex = (n: number) => change({ slide: deck.slides[n]?.id ?? null, notes });

  const current = deck.slides[index];
  const next = deck.slides[index + 1];
  const count = deck.slides.length;
  function close() {
    exit(Math.min(index, count - 1));
  }
  function advance() {
    if (current) setIndex(index + 1);
    else close();
  }
  function previous() {
    setIndex(Math.max(index - 1, 0));
  }
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.focus();
    timer.current = setTimeout(() => setIdle(true), 2600);
    return () => {
      clearTimeout(timer.current);
      dialog?.close();
    };
  }, []);
  useLayoutEffect(() => {
    function changed() {
      if (!document.fullscreenElement) close();
    }
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  });
  return (
    <dialog
      ref={ref}
      aria-label="Presentation"
      className="pf-present"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerMove={wake}
      onPointerDown={wake}
      onKeyDown={(e) => {
        wake();
        if (e.key === " " && e.target instanceof HTMLButtonElement) return;
        if (e.altKey || e.metaKey || e.ctrlKey) return;
        switch (e.key) {
          case "ArrowRight":
          case "ArrowDown":
          case "PageDown":
          case " ":
            advance();
            break;
          case "ArrowLeft":
          case "ArrowUp":
          case "PageUp":
            previous();
            break;
          case "Home":
            setIndex(0);
            break;
          case "End":
            setIndex(count - 1);
            break;
          case "Escape":
            close();
            break;
          default:
            return;
        }
        e.preventDefault();
      }}
    >
      {rotateHint && (
        <p className="pf-rotate-hint" role="status">
          <RotateCw size={14} aria-hidden /> Turn your phone sideways
        </p>
      )}
      {current ? (
        <div
          className={
            "flex min-h-0 flex-1 items-stretch " + (notes ? "pf-with-notes gap-4 p-4 pb-20" : "")
          }
        >
          <div className="pf-stage">
            <div>
              <SlideView slide={current} deck={deck} number={index + 1} />
            </div>
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              aria-label="Previous slide"
              onClick={previous}
              className="absolute inset-y-0 left-0 w-1/3"
            />
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              aria-label="Next slide"
              onClick={advance}
              className="absolute inset-y-0 right-0 w-2/3"
            />
          </div>
          {notes && (
            <aside className="min-h-0 overflow-auto">
              <h2 className="mb-2 text-base font-semibold">Speaker notes</h2>
              <p className="text-base sm:text-lg wrap-anywhere whitespace-pre-wrap text-ed-board-ink-2">
                {current.notes || "No speaker notes"}
              </p>
              <h2 className="mt-5 mb-3 text-base font-semibold">
                {next ? "Up next" : "Last slide"}
              </h2>
              {next && (
                <div className="w-full">
                  <SlideView deck={deck} slide={next} number={index + 2} />
                </div>
              )}
            </aside>
          )}
        </div>
      ) : (
        <div className="grid flex-1 place-content-center justify-items-center gap-5">
          <p className="text-2xl">End of presentation</p>
          <Button onClick={() => setIndex(0)}>Start again</Button>
        </div>
      )}
      <div
        onFocus={wake}
        data-idle={idle}
        className="pf-present-controls absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center justify-center gap-1 rounded-xl px-2 py-1.5 sm:gap-2"
      >
        <IconButton variant="ghost" label="Previous" disabled={!index} onClick={previous}>
          <ChevronLeft />
        </IconButton>
        <span aria-live="polite" className="min-w-16 text-center">
          {Math.min(count, index + 1)} / {count}
        </span>
        <IconButton variant="ghost" label="Next" onClick={advance}>
          <ChevronRight />
        </IconButton>
        <Button
          variant="ghost"
          className="whitespace-nowrap"
          aria-pressed={notes}
          disabled={!current}
          onClick={() => {
            setRotateHint(false);
            change({ slide, notes: !notes });
          }}
        >
          <NotebookText />
          {notes ? "Hide notes" : "Notes"}
        </Button>
        <IconButton variant="ghost" label="Exit presentation" onClick={close}>
          <X />
        </IconButton>
      </div>
    </dialog>
  );
}

export function DeckExport({ deck, close }: { deck: SlideDeck; close: () => void }) {
  const filename = deck.title.trim() || "Untitled";
  const count = deck.slides.length;
  return (
    <ExportDialog
      open
      doc={deck}
      onClose={close}
      formats={[
        {
          id: "pptx",
          label: "PowerPoint",
          hint: "Editable 16:9 slides with speaker notes.",
          prepared: "Prepared with speaker notes.",
          filename: filename + ".pptx",
          count,
          unit: "slide",
        },
        {
          id: "pdf",
          label: "PDF handout",
          hint: "One slide per page. Choose Save as PDF when printing.",
          filename: filename + ".pdf",
          count,
          actionLabel: "Print",
        },
      ]}
      render={() => <SlidesCover doc={deck} className="w-full" />}
      perform={(id) => {
        if (id === "pdf") window.print();
      }}
    />
  );
}

export function Handout({ deck }: { deck: SlideDeck }) {
  return createPortal(
    <div className="pf-handout ed-root">
      {deck.slides.map((s, i) => (
        <SlideView key={s.id} slide={s} deck={deck} number={i + 1} />
      ))}
    </div>,
    document.body,
  );
}
