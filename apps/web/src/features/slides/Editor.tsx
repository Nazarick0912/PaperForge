import { fitVisualBox, useBoxCitations } from "./visualBoxes";
import { unique } from "./writeDeck";
import { applyVisualToSlide, starterVisual, withVisual, type VisualKind } from "./visualHelpers";
import { AnchoredPanel, Figures } from "./FigurePicker";
import { measureEquation } from "../../components/studio/VisualPreview";
import { DraftConflict, EditorLoadError } from "../../components/studio/DraftConflict";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";
import {
  ArrowLeft,
  ArrowRight,
  ChartColumn,
  Check,
  ChevronDown,
  Code2,
  Image,
  ImagePlus,
  Copy,
  Ellipsis,
  Network,
  NotebookText,
  Plus,
  Sigma,
  Table2,
  Trash2,
} from "lucide-react";
import {
  MAX_DECK_SLIDES,
  slidePresentation,
  slideVisual,
  type SlideLayoutKind,
  type SlideVisual,
} from "@paperforge/shared";
import {
  Button,
  ConfirmDialog,
  EditorBar,
  useEditorBack,
  IconButton,
  InlineText,
  Menu,
  Popover,
  useProposal,
  ReviewSurface,
} from "../../components/studio";
import {
  newSlide,
  newSlideSection,
  useDraftEditor,
  type SlideDoc,
  type SlidesDoc,
} from "../../lib/workspace";
import { Citation } from "../../components/studio/Citation";
import { Canvas } from "./Canvas";
import { changeLayout, holdsVisual, moveSlide, positions, previewSlide } from "./deck";
import { Filmstrip } from "./Filmstrip";
import { FooterMenu, LayoutMenu, Themes } from "./Tools";
import { SlideStrip } from "./SlideStrip";
import { useRefineSelection } from "./refineSelection";
import { DeckExport } from "./Export";

function refreshReferences(deck: SlidesDoc) {
  for (const section of deck.sections)
    section.sourceReferences = unique(section.slides.flatMap((slide) => slide.sourceReferences));
  deck.sourceReferences = unique(deck.sections.flatMap((section) => section.sourceReferences));
}

/** What changing to a title or section layout takes off the slide. */
function removedContent(slide: SlideDoc) {
  const content = {
    twoColumn: "both columns and their headings",
    titleAndContent: "the slide body",
    callout: "the statement and its explanation",
  };
  return holdsVisual(slide)
    ? `This removes ${content[slide.layout]}${slide.visual ? ", and the visual" : ""}. `
    : null;
}

function VisualNotice({ missing, dismiss }: { missing: unknown; dismiss: () => void }) {
  if (typeof missing !== "string" || missing.length > MAX_DECK_SLIDES * 5) return null;
  const slides = missing.split(", ").map(Number);
  if (
    slides.join(", ") !== missing ||
    slides.some((n, i) => !Number.isInteger(n) || n <= (slides[i - 1] ?? 0) || n > MAX_DECK_SLIDES)
  )
    return null;
  const many = slides.length > 3;
  const which = many
    ? `${slides.length} slides`
    : "slides " + slides.slice(0, -1).join(", ") + " and " + slides.at(-1);
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-2 bg-ed-surface px-4 py-1 text-sm text-ed-ink"
    >
      <div>
        {slides.length === 1
          ? `The planned visual on slide ${missing} was left out because it didn't pass our checks.`
          : `Planned visuals on ${which} were left out because they didn't pass our checks.`}{" "}
        The slide text is unchanged.
        {many && (
          <Popover
            label="Slides without planned visuals"
            className="w-72 text-sm"
            trigger={
              <Button compact variant="ghost">
                Show slides
              </Button>
            }
          >
            <p>Slides {missing}</p>
          </Popover>
        )}
      </div>
      <Button compact variant="ghost" onClick={dismiss}>
        Dismiss
      </Button>
    </div>
  );
}

export function SlidesEditor() {
  const { id = "" } = useParams();
  return <Studio key={id} id={id} />;
}

function Studio({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const { key, state } = useLocation();
  const selected = params.get("slide"),
    field = params.get("field");
  const [pickingFigureSlide, setPickingFigureSlide] = useState<string>();
  const [visualFocusToken, setVisualFocusToken] = useState(0);
  const visualTriggerRef = useRef<HTMLButtonElement>(null);
  const [exporting, setExporting] = useState(false);
  const [hasInvalidVisualDraft, setHasInvalidVisualDraft] = useState(false);
  const [layout, setLayout] = useState<SlideLayoutKind>();
  const editor = useDraftEditor<SlidesDoc>("slides", id);
  const scrollPane = useRef<HTMLDivElement>(null);
  const [pageSlot, setPageSlot] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const pane = scrollPane.current;
    const viewport = window.visualViewport;
    if (!pane || !viewport) return;
    // Mobile keyboards can cover the bottom of the pane without changing its layout height.
    const resize = () => {
      pane.style.paddingBottom =
        Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px";
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, [editor.status, editor.conflict]);
  const deck = editor.doc;
  const rows = positions(deck?.sections ?? []);
  const index = Math.max(
    0,
    rows.findIndex((r) => r.slide.id === selected || deck?.sections[r.s]?.id === selected),
  );
  const row = rows[index];
  const section = row && deck?.sections[row.s];
  const numbers = useMemo(() => {
    if (!deck) return;
    const slides = positions(deck.sections).map((row) => previewSlide(row.slide));
    const laidOut = slidePresentation.layoutDeck(
      { sections: [{ slides }], theme: deck.theme },
      measureEquation,
    );
    return new Map(laidOut.map(({ slide, number }) => [slide.id, number]));
  }, [deck]);
  const credits = useBoxCitations(rows.map((r) => r.slide));
  const original = row?.slide;
  const [selectedRole, setSelectedRole] = useRefineSelection(original?.id);
  function commit(slideId: string, change: (current: SlideDoc) => SlideDoc, field?: string) {
    editor.update(
      (d) => {
        const found = positions(d.sections).find((r) => r.slide.id === slideId);
        if (!found) return;
        const next = change(found.slide);
        d.sections[found.s]!.slides[found.i] = next;
        const before = slideVisual(found.slide);
        const after = slideVisual(next);
        if ((before || after) && before !== after) refreshReferences(d);
      },
      { coalesceKey: field && slideId + field },
    );
  }
  const proposal = useProposal(
    deck?.id ?? id,
    original,
    (next) =>
      commit(next.id, () => (deck ? fitVisualBox(next, deck.theme, credits.citation(next)) : next)),
    "refine",
  );
  const { value } = proposal;
  const busy = proposal.phase === "writing";
  const comparing = proposal.view === "original";
  const showing = comparing ? original : (value ?? original);
  const slide = value && deck ? fitVisualBox(value, deck.theme, credits.citation(value)) : original;
  function updateSlide(change: (current: SlideDoc) => SlideDoc, field?: string) {
    if (value) proposal.edit(change(value), field);
    else if (original) commit(original.id, change, field);
  }
  function selectId(next: string) {
    if (next !== selected || field) setParams({ slide: next }, { replace: true, state });
  }
  function select(n: number) {
    if (rows[n]) selectId(rows[n].slide.id);
  }
  function reorder(from: number, to: number) {
    if (!rows[from] || !rows[to]) return;
    select(from);
    editor.update((d) => {
      moveSlide(d.sections, from, to);
      refreshReferences(d);
    });
  }
  const focusSection = selected === section?.id;
  useEffect(() => {
    if (editor.status !== "ready" || !field) return;
    const label =
      field === "deckTitle"
        ? "Document title"
        : focusSection
          ? "Section title"
          : field === "speakerNotes"
            ? "Speaker notes"
            : null;
    if (field === "rewrite")
      document.querySelector<HTMLElement>('.ed-item-pill [aria-checked="true"]')?.focus();
    else if (label)
      document
        .querySelector<HTMLElement>('[aria-label="' + label + '"]:not([inert] *, .ed-original *)')
        ?.focus();
  }, [field, focusSection, key, editor.status]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        busy ||
        (comparing && e.altKey) ||
        layout ||
        exporting ||
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey
      )
        return;
      if (
        e.target instanceof Element &&
        e.target.closest(
          "input,textarea,select,[contenteditable=true],dialog,[role=dialog],[role=menu],[data-visual-panel],[data-visual-toolbar],[data-visual-overlay]",
        )
      )
        return;
      const direction = ["ArrowUp", "ArrowLeft"].includes(e.key)
        ? -1
        : ["ArrowDown", "ArrowRight"].includes(e.key)
          ? 1
          : 0;
      if (!direction || (e.altKey && ["ArrowLeft", "ArrowRight"].includes(e.key))) return;
      e.preventDefault();
      if (e.altKey) reorder(index, index + direction);
      else select(index + direction);
      if (e.target instanceof Element && e.target.closest("nav[aria-label='Slide filmstrip']"))
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLButtonElement>("nav[aria-label='Slide filmstrip'] [aria-current]")
            ?.focus(),
        );
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  const back = useEditorBack("/slides");
  if (editor.status === "loading")
    return (
      <p role="status" className="p-8">
        Loading slides…
      </p>
    );
  if (!deck || !row || !slide || !section || !showing || !original)
    return (
      <EditorLoadError
        label="slide deck"
        error={editor.error}
        onBack={back}
        retry={editor.status === "error" ? editor.retry : undefined}
      />
    );

  if (editor.conflict)
    return (
      <DraftConflict
        onBack={back}
        saved={editor.conflict}
        draft={deck}
        onDiscard={editor.discard}
        onKeep={editor.keepDraft}
      />
    );
  const { s, i } = row;
  function insert(next: SlideDoc) {
    editor.update((d) => {
      d.sections[s]!.slides.splice(i + 1, 0, next);
      refreshReferences(d);
    });
    selectId(next.id);
  }
  function addSection() {
    const next = newSlideSection();
    editor.update((d) => {
      d.sections.splice(s + 1, 0, next);
      refreshReferences(d);
    });
    selectId(next.slides[0]!.id);
  }
  const duplicate = () => {
    const copy = structuredClone(slide);
    copy.id = crypto.randomUUID();
    delete copy.outlineSlideId;
    insert(copy);
  };
  const removeSection = () => {
    const next = deck.sections[s + 1] ?? deck.sections[s - 1];
    if (!next) return;
    selectId(next.slides[0]!.id);
    editor.removeItem("Section", (d) => d.sections, section.id, refreshReferences);
  };
  const remove = () => {
    if (section.slides.length === 1) return removeSection();
    select(index === rows.length - 1 ? index - 1 : index + 1);
    editor.removeItem(
      "Slide",
      (d) => d.sections.find((item) => item.id === section.id)?.slides,
      slide.id,
      refreshReferences,
    );
  };
  const locked = busy || !!value;
  const currentVisual = slideVisual(slide);
  const hasVisual = !!currentVisual;
  const currentVisualKind = currentVisual?.kind;
  const removesContent = layout === "title" || layout === "sectionDivider";
  const full = rows.length >= MAX_DECK_SLIDES;
  const pickingFigure = pickingFigureSlide === slide.id;
  const theme = deck.theme;
  function insertVisual(visual: SlideVisual) {
    updateSlide((current) =>
      holdsVisual(current) ? applyVisualToSlide(current, visual, theme, credits.citation) : current,
    );
    setVisualFocusToken((n) => n + 1);
  }
  function chooseVisual(kind: VisualKind) {
    const existing = kind === currentVisualKind;
    setPickingFigureSlide(kind === "figure" && !existing ? slide?.id : undefined);
    // Choosing the checked type goes to that visual. Replacing it would erase its content.
    if (existing) setVisualFocusToken((n) => n + 1);
    else if (kind !== "figure") insertVisual(starterVisual(kind));
  }
  function removeVisual() {
    setPickingFigureSlide(undefined);
    updateSlide((current) =>
      holdsVisual(current) ? applyVisualToSlide(current, undefined, theme) : current,
    );
  }
  return (
    <div className="flex min-h-dvh [@media(min-height:480px)]:h-dvh flex-col bg-ed-desk [&_header_input]:text-ellipsis">
      <VisualNotice
        missing={state?.missingVisuals}
        dismiss={() =>
          setParams(params, { replace: true, state: { ...state, missingVisuals: undefined } })
        }
      />
      <EditorBar
        doc={deck}
        onStatus={(status) =>
          editor.update((d) => {
            d.status = status;
          })
        }
        onCourseChange={(course) =>
          editor.update((d) => {
            if (d.footer === d.courseCode) d.footer = course || undefined;
            d.courseCode = course;
          })
        }
        onTitleChange={(title) =>
          editor.update(
            (d) => {
              d.title = title;
            },
            { coalesceKey: "title" },
          )
        }
        onBack={back}
        dirty={editor.dirty}
        pending={editor.pending}
        saving={editor.saving}
        saveError={editor.saveError}
        canUndo={editor.canUndo}
        canRedo={editor.canRedo}
        onUndo={editor.undo}
        onRedo={editor.redo}
        onSave={editor.save}
        onExport={() => setExporting(true)}
        exportDisabled={busy || editor.saving}
      />
      <div
        inert={busy || comparing}
        className="flex shrink-0 flex-wrap items-center justify-center gap-x-1 border-b border-ed-line bg-ed-surface px-2 py-1.5 sm:justify-start sm:gap-x-2 sm:px-4"
      >
        <LayoutMenu full={full} onChoose={(kind) => insert(newSlide(kind))} />
        <Menu
          label="Slide actions"
          trigger={
            <IconButton label="Slide actions">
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
              disabled: index === rows.length - 1,
              onSelect: () => reorder(index, index + 1),
            },
            { label: "Add section", icon: <Plus />, disabled: full, onSelect: addSection },
            {
              label: "Duplicate slide",
              icon: <Copy />,
              disabled: locked || full,
              onSelect: duplicate,
            },
            {
              label: "Delete slide",
              icon: <Trash2 />,
              danger: true,
              disabled: locked || rows.length === 1,
              onSelect: remove,
            },
            {
              label: "Delete section",
              icon: <Trash2 />,
              danger: true,
              disabled: locked || deck.sections.length === 1,
              onSelect: removeSection,
            },
          ]}
        />
        <IconButton
          className="max-sm:hidden"
          label="Duplicate slide"
          disabled={locked || full}
          onClick={duplicate}
        >
          <Copy />
        </IconButton>
        <IconButton
          className="max-sm:hidden"
          label="Delete slide"
          disabled={locked || rows.length === 1}
          onClick={remove}
        >
          <Trash2 />
        </IconButton>
        <span className="mx-1 hidden h-6 w-px bg-ed-line sm:block" />
        <LayoutMenu
          current={slide.layout}
          reset={
            slide.boxes
              ? () =>
                  updateSlide((current) => {
                    const next = { ...current };
                    delete next.boxes;
                    return next;
                  })
              : undefined
          }
          onChoose={(kind) => {
            if (
              (slide.boxes && kind !== slide.layout) ||
              ((kind === "title" || kind === "sectionDivider") && holdsVisual(slide))
            )
              setLayout(kind);
            else updateSlide((current) => changeLayout(current, kind));
          }}
        />
        {holdsVisual(slide) && (
          <Menu
            label={hasVisual ? "Visual" : "Add visual"}
            trigger={
              <Button
                ref={visualTriggerRef}
                variant="ghost"
                className="max-lg:w-11 max-lg:p-0"
                title={hasVisual ? "Visual" : "Add visual"}
                aria-label={hasVisual ? "Visual" : "Add visual"}
              >
                <ImagePlus />
                <span className="max-lg:hidden">{hasVisual ? "Visual" : "Add visual"}</span>
                <ChevronDown className="max-lg:hidden" />
              </Button>
            }
            items={[
              {
                label: "Chart",
                icon: currentVisualKind === "chart" ? <Check /> : <ChartColumn />,
                onSelect: () => chooseVisual("chart"),
              },
              {
                label: "Table",
                icon: currentVisualKind === "table" ? <Check /> : <Table2 />,
                onSelect: () => chooseVisual("table"),
              },
              {
                label: "Diagram",
                icon: currentVisualKind === "diagram" ? <Check /> : <Network />,
                onSelect: () => chooseVisual("diagram"),
              },
              {
                label: "Code",
                icon: currentVisualKind === "code" ? <Check /> : <Code2 />,
                onSelect: () => chooseVisual("code"),
              },
              {
                label: "Maths",
                icon: currentVisualKind === "maths" ? <Check /> : <Sigma />,
                onSelect: () => chooseVisual("maths"),
              },
              {
                label: "Figure",
                icon: currentVisualKind === "figure" ? <Check /> : <Image />,
                onSelect: () => chooseVisual("figure"),
              },
              ...(hasVisual
                ? [
                    {
                      label: "Remove visual",
                      icon: <Trash2 />,
                      danger: true,
                      onSelect: removeVisual,
                    },
                  ]
                : []),
            ]}
          />
        )}
        <Themes
          disabled={credits.pending}
          slide={(theme) => previewSlide(fitVisualBox(slide, theme, credits.citation(slide)))}
          theme={deck.theme}
          onChange={(theme) =>
            editor.update((d) => {
              d.theme = theme;
              for (const section of d.sections)
                section.slides = section.slides.map((s) =>
                  fitVisualBox(s, theme, credits.citation(s)),
                );
            })
          }
        />
        <FooterMenu
          value={deck.footer}
          onChange={(footer) =>
            editor.update(
              (d) => {
                d.footer = footer;
              },
              { coalesceKey: "footer" },
            )
          }
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <Filmstrip deck={deck} index={index} select={select} reorder={reorder} />
        <div
          ref={scrollPane}
          className="ed-slide-scroll flex min-w-0 flex-1 flex-col overflow-auto"
        >
          <div className="flex h-11 shrink-0 items-center gap-1 px-2 text-sm text-ed-ink-2 sm:h-10 sm:gap-2 sm:px-4">
            <span className="shrink-0 text-ed-ink-3">Section {s + 1}</span>
            <InlineText
              label="Section title"
              className="truncate font-semibold"
              value={section.title}
              placeholder="Section title"
              onChange={(title) =>
                editor.update(
                  (d) => {
                    d.sections[s]!.title = title;
                  },
                  { coalesceKey: section.id },
                )
              }
            />
            <div ref={setPageSlot} inert={busy} className="shrink-0" />
          </div>
          <div className="ed-slide-stage px-2 py-2 sm:min-h-[280px] sm:flex-1 sm:px-5 sm:max-lg:max-h-[calc(56.25vw+104px)]">
            <ReviewSurface
              phase={proposal.phase}
              view={proposal.view}
              tone={
                deck.theme === "deep-navy" || slide.layout === "sectionDivider" ? "dark" : "light"
              }
              original={
                <Canvas
                  slide={original}
                  pageSlot={comparing ? pageSlot : null}
                  theme={deck.theme}
                  number={numbers?.get(original.id)}
                  footer={deck.footer}
                  readOnly
                  update={() => {}}
                />
              }
            >
              <Canvas
                key={slide.id + slide.layout + key}
                pageSlot={comparing ? null : pageSlot}
                slide={slide}
                deck={deck}
                theme={deck.theme}
                number={numbers?.get(original.id)}
                footer={deck.footer}
                citationFor={credits.citation}
                onSource={credits.addSource}
                update={updateSlide}
                focus={focusSection ? undefined : (field ?? undefined)}
                visualFocusToken={visualFocusToken}
                onSelectionChange={setSelectedRole}
                onInvalidVisualDraft={setHasInvalidVisualDraft}
              />
            </ReviewSurface>
            <SlideStrip
              slide={original}
              theme={deck.theme}
              selectedRole={selectedRole}
              hasInvalidVisualDraft={hasInvalidVisualDraft}
              proposal={proposal}
            />
          </div>
          <div className="relative flex shrink-0 flex-col border-t border-ed-line bg-ed-surface px-4 py-2 max-lg:flex-1 sm:px-6">
            <div className="flex flex-wrap min-h-12 items-center justify-between gap-2 sm:min-h-9">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="speaker-notes"
                  className="flex shrink-0 items-center gap-2 font-medium"
                >
                  <NotebookText size={16} className="max-sm:hidden" />
                  Speaker notes
                </label>
                {value && value.speakerNotes !== original.speakerNotes && (
                  <span className="text-xs font-semibold text-ed-accent">Changed</span>
                )}
              </div>
              <Citation references={showing.sourceReferences} />
              <span className="shrink-0 text-[13px] text-ed-ink-3">
                {index + 1} / {rows.length}
              </span>
            </div>
            <textarea
              id="speaker-notes"
              className="block max-lg:min-h-32 aria-busy:opacity-60 w-full resize-none rounded-sm py-1 leading-relaxed text-ed-ink-2 max-lg:flex-1 lg:h-30 lg:max-h-[50dvh] lg:min-h-16 lg:resize-y"
              placeholder="Add speaker notes"
              value={showing.speakerNotes ?? ""}
              aria-label="Speaker notes"
              readOnly={busy || comparing}
              aria-busy={busy}
              onChange={(e) => {
                const speakerNotes = e.target.value || undefined;
                updateSlide((current) => ({ ...current, speakerNotes }), "speakerNotes");
              }}
            />
          </div>
        </div>
      </div>
      {pickingFigure && holdsVisual(slide) && visualTriggerRef.current && (
        <AnchoredPanel
          anchor={visualTriggerRef.current}
          label="Choose a figure"
          placement="below"
          className="w-[380px] max-w-[calc(100vw-1rem)]"
          onClose={() => setPickingFigureSlide(undefined)}
        >
          <Figures
            deck={deck}
            value={currentVisual?.kind === "figure" ? currentVisual : undefined}
            hideAltText
            onSource={credits.addSource}
            onChange={(figure) => {
              insertVisual(figure);
              setPickingFigureSlide(undefined);
            }}
          />
        </AnchoredPanel>
      )}
      {layout && (
        <ConfirmDialog
          open
          title="Change layout?"
          confirmLabel="Change layout"
          onClose={() => setLayout(undefined)}
          onConfirm={() =>
            updateSlide((current) =>
              // A figure takes the citation it added with it.
              changeLayout(
                removesContent && holdsVisual(current) ? withVisual(current) : current,
                layout,
              ),
            )
          }
        >
          {slide.boxes && "This resets the positions and sizes of all boxes. "}
          {removesContent && removedContent(slide)}
          The title, subtitle and notes stay. You can undo this change.
        </ConfirmDialog>
      )}
      {exporting && <DeckExport deck={deck} save={editor.save} close={() => setExporting(false)} />}
    </div>
  );
}
