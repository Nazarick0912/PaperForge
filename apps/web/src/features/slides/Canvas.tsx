import {
  slidePresentation,
  type SlideBoxRole,
  type SlideTextArea,
  type SlidePage,
  type SlideThemeId,
  type SlideParagraph,
  type SlideVisual,
  type SourceDocument,
} from "@paperforge/shared";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { Bold, Italic, List, ListOrdered } from "lucide-react";
import { IconButton } from "../../components/studio";
import { EditableText, scale, type TextTools } from "./EditableText";
import { sameValue, type SlideDoc, type SlidesDoc } from "../../lib/workspace";
import { BoxFrame, Guides, handleHoles, type Drag } from "./BoxFrame";
import { sameBox, withBox } from "./boxes";
import { previewSlide } from "./deck";
import { inRefineArea, refineControls } from "./refineSelection";
import { SlidePreview } from "../../components/studio/SlidePreview";
import { measureEquation } from "../../components/studio/VisualPreview";
import {
  FigureInlinePopover,
  VisualCanvasOverlay,
  VisualMobileSheet,
  VisualToolbar,
  useNarrowViewport,
} from "./VisualEditor";
import {
  addDiagramNode,
  addTableColumn,
  addTableRow,
  applyVisualToSlide,
  ordered,
  validateVisualDraft,
  type CitationFor,
} from "./visualHelpers";

const labels = {
  title: "Slide title",
  subtitle: "Subtitle",
  body: "Slide body",
  leftHeading: "Left heading",
  rightHeading: "Right heading",
  leftColumn: "Left column",
  rightColumn: "Right column",
};
const slideText = "[data-visual-overlay] ~ [contenteditable]";
function focusControl(toolbar: HTMLElement | null, selector: string) {
  const control = toolbar?.parentElement?.querySelector<HTMLElement>(selector);
  control?.focus();
  return !!control;
}

type Field = keyof typeof labels;
type Box = Pick<SlideTextArea, "x" | "width" | "lineHeight" | "pointSize" | "paragraphs">;

function targets(pages: SlidePage[], values: Partial<Record<Field, string>>) {
  const boxes = pages.map((page) => {
    const found = new Map<Field, Box>();
    for (const area of page.areas) {
      if (area.role === "continuation") continue;
      for (const p of area.paragraphs) {
        const key = !p.heading
          ? area.role
          : area.role === "leftColumn"
            ? "leftHeading"
            : "rightHeading";
        if (!found.has(key)) found.set(key, { ...area, paragraphs: [] });
        found.get(key)!.paragraphs.push(p);
      }
    }
    return found;
  });
  // Empty fields borrow space between measured areas without changing the slide.
  for (const [index, page] of boxes.entries()) {
    const header = page.get("subtitle") ?? page.get("title");
    const last = header?.paragraphs.at(-1);
    const bottom = last && header ? last.y + last.lines.length * header.lineHeight : 0;
    const boundary =
      pages[index]!.rules[0]?.y ??
      page.get("body")?.paragraphs[0]?.y ??
      slidePresentation.height - 36;
    const subtitle = values.subtitle === "" && page.has("title") && !boxes[index + 1]?.has("title");
    const headings = (["left", "right"] as const).filter(
      (side) =>
        values[`${side}Heading`] === "" &&
        page.has(`${side}Column`) &&
        !boxes.slice(0, index).some((p) => p.has(`${side}Column`)),
    );
    if (!subtitle && !headings.length) continue;
    const gap = boundary - bottom;
    const both = subtitle && headings.length > 0;
    // On dense pages keep the hints side by side instead of shrinking two rows.
    const shared = both && gap < 46 ? page.get("title") : undefined;
    const space = both && !shared ? gap / 2 : gap;
    const lineHeight = Math.max(16, Math.min(26, space * 0.8));
    const inset = Math.max(0, Math.min(10, (space - lineHeight) / 2));
    function add(key: Field, box: Box, y: number) {
      const empty: SlideParagraph = {
        inlines: [],
        lines: [[]],
        lineStarts: [0],
        indent: 0,
        gapAfter: 0,
        y,
      };
      page.set(key, { ...box, lineHeight, pointSize: lineHeight / 1.2, paragraphs: [empty] });
    }
    if (subtitle) {
      const title = page.get("title")!;
      add(
        "subtitle",
        shared ? { ...title, width: title.width / 3 } : title,
        Math.min(494 - lineHeight, bottom + inset),
      );
    }
    for (const side of headings) {
      const column = page.get(`${side}Column`)!;
      const box = shared
        ? {
            ...column,
            x: shared.x + ((side === "left" ? 1 : 2) * shared.width) / 3,
            width: shared.width / 3,
          }
        : column;
      add(`${side}Heading`, box, Math.max(0, column.paragraphs[0]!.y - 12 - inset - lineHeight));
    }
  }
  return boxes;
}

function fields(slide: SlideDoc): Partial<Record<Field, string>> {
  const common = { title: slide.title, subtitle: slide.subtitle ?? "" };
  if (slide.layout === "titleAndContent") return { ...common, body: slide.body };
  if (slide.layout === "twoColumn")
    return {
      ...common,
      leftHeading: slide.leftColumn.heading ?? "",
      leftColumn: slide.leftColumn.content,
      rightHeading: slide.rightColumn.heading ?? "",
      rightColumn: slide.rightColumn.content,
    };
  return common;
}
function change(slide: SlideDoc, key: Field, value: string): SlideDoc {
  if (key === "title") return { ...slide, title: value };
  if (key === "subtitle")
    return { ...(value ? slide : withBox(slide, "subtitle")), subtitle: value || undefined };
  if (key === "body") return slide.layout === "titleAndContent" ? { ...slide, body: value } : slide;
  if (slide.layout !== "twoColumn") return slide;
  const side = key.startsWith("left") ? "leftColumn" : "rightColumn";
  return {
    ...slide,
    [side]: {
      ...slide[side],
      ...(key.endsWith("Heading") ? { heading: value || undefined } : { content: value }),
    },
  };
}

/** Number diagram labels by reading order everywhere they are listed or moved. */
function readable(visual: SlideVisual): SlideVisual {
  return visual.kind === "diagram" ? ordered(visual) : visual;
}

export function Canvas({
  slide,
  deck,
  theme,
  number,
  footer,
  citationFor,
  onSource,
  update,
  readOnly,
  focus,
  visualFocusToken,
  onSelectionChange,
  onInvalidVisualDraft,
}: {
  slide: SlideDoc;
  deck?: SlidesDoc;
  theme: SlideThemeId;
  number?: number;
  footer?: string;
  citationFor?: CitationFor;
  onSource?: (source: SourceDocument) => void;
  update: (change: (current: SlideDoc) => SlideDoc, key?: string) => void;
  readOnly?: boolean;
  focus?: string;
  visualFocusToken?: number;
  onSelectionChange?: (role: SlideBoxRole | undefined) => void;
  /** Reports whether a visual edit that can't be saved is still open on the slide. */
  onInvalidVisualDraft?: (open: boolean) => void;
}) {
  const [position, setPosition] = useState<
    number | { field: string; at: number } | { page: number; role: SlideBoxRole }
  >(() => (focus ? { field: focus, at: 0 } : 0));
  const [editing, setEditing] = useState<Field>();
  const [editingVisual, setEditingVisual] = useState(false);
  const [figurePopoverOpen, setFigurePopoverOpen] = useState(false);
  const [figureAnchor, setFigureAnchor] = useState<HTMLDivElement | null>(null);
  const [activeCell, setActiveCell] = useState({ row: 0, col: 0 });
  const [activeNode, setActiveNode] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const [draftState, setDraftState] = useState<{
    base: SlideVisual | undefined;
    value: SlideVisual;
    error: string;
  }>();
  const tools = useRef<TextTools | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [gripSlot, setGripSlot] = useState<HTMLSpanElement | null>(null);
  const narrow = useNarrowViewport();
  const values = fields(slide);
  const [citation, setCitation] = useState("");
  const [selected, setSelected] = useState<SlideBoxRole>();
  const [drag, setDrag] = useState<Drag>();
  const savedVisual = slide.layout === "titleAndContent" ? slide.visual : undefined;
  // Every edit and save clones the deck, so only a changed value replaces the draft.
  const activeDraft =
    draftState && sameValue(draftState.base, savedVisual) ? draftState : undefined;
  if (draftState && !activeDraft) setDraftState(undefined);
  const shownVisual = activeDraft?.value ?? savedVisual;
  const displayVisual = shownVisual && readable(shownVisual);
  const isEditingVisual = !readOnly && editingVisual && !!savedVisual;
  const effectiveCitation = citationFor?.(slide) || citation || undefined;
  const citationOf: CitationFor = (next) =>
    citationFor?.(next) ??
    (sameValue(next.sourceReferences, slide.sourceReferences) ? effectiveCitation : undefined);

  const lastVisualToken = useRef(visualFocusToken ?? 0);
  useEffect(() => {
    const token = visualFocusToken ?? 0;
    if (!token || token === lastVisualToken.current || !savedVisual) return;
    lastVisualToken.current = token;
    setEditing(undefined);
    setSelected(undefined);
    setActiveCell({ row: 0, col: 0 });
    setActiveNode(0);
    setEditingVisual(true);
    setFigurePopoverOpen(savedVisual.kind === "figure");
    setFocusRequest((n) => n + 1);
  }, [visualFocusToken, savedVisual]);

  const sheet = useRef<HTMLElement>(null);
  const tap = useRef<HTMLButtonElement>(null);
  const lastSheetFocus = useRef(0);
  useLayoutEffect(() => {
    if (focusRequest === lastSheetFocus.current) return;
    lastSheetFocus.current = focusRequest;
    // Start in the content, past the Remove visual and Done buttons.
    if (narrow)
      sheet.current
        ?.querySelector<HTMLElement>("input:enabled,textarea:enabled,select:enabled")
        ?.focus();
  }, [focusRequest, narrow]);

  useEffect(() => {
    if (!isEditingVisual) return;
    function insideVisual(target: EventTarget | null) {
      if (!(target instanceof Element)) return false;
      // Refine acts on this visual. Closing the phone sheet here would also move Refine away
      // before the tap reaches it.
      if (inRefineArea(target)) return true;
      return Boolean(
        target.closest(
          '[data-visual-overlay],[data-visual-toolbar],[data-visual-panel],[data-visual-grip],.slide-visual-tap,.slide-frame[data-role="visual"]',
        ),
      );
    }
    function outside(e: Event) {
      if (!insideVisual(e.target)) {
        setEditingVisual(false);
        setFigurePopoverOpen(false);
      }
    }
    // Tab goes from the visual to its toolbar and Refine, so the slide text comes after them.
    function tab(e: KeyboardEvent) {
      if (e.key !== "Tab" || e.shiftKey || e.defaultPrevented) return;
      if (
        e.target === refineControls(toolbar.current).at(-1) &&
        focusControl(toolbar.current, slideText)
      )
        e.preventDefault();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    if (!narrow) document.addEventListener("keydown", tab);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", tab);
    };
  }, [isEditingVisual, narrow]);

  const preview = previewSlide(drag ? withBox(slide, drag.role, drag.box) : slide);
  const pages = slidePresentation.layout(preview, theme, measureEquation);
  const boxes = targets(pages, values);
  const requested =
    typeof position === "number"
      ? position
      : "page" in position
        ? position.page
        : boxes.reduce((match, page, i) => {
            const first = page.get(position.field as Field)?.paragraphs[0];
            return first && first.lineStarts[0]! <= position.at ? i : match;
          }, 0);
  // Reflow can leave this page in the deck but move the active column off it.
  // Keep its keyed frame mounted so pointer capture and keyboard focus survive.
  const follow =
    drag?.role ??
    (isEditingVisual ? "visual" : undefined) ??
    (typeof position === "object" && "role" in position ? position.role : undefined);
  let index = Math.min(requested, pages.length - 1);
  if (follow && !slidePresentation.pageBoxes(pages[index]!)[follow]) {
    const candidates = pages.flatMap((p, i) => (slidePresentation.pageBoxes(p)[follow] ? [i] : []));
    index = candidates.filter((i) => i < index).at(-1) ?? candidates[0] ?? index;
  }
  const page = pages[index]!;
  const rects = slidePresentation.pageBoxes(page);
  const active: SlideBoxRole | undefined =
    selected ??
    (isEditingVisual
      ? "visual"
      : editing === "leftHeading"
        ? "leftColumn"
        : editing === "rightHeading"
          ? "rightColumn"
          : editing);
  const current = active && rects[active];
  const visualError = activeDraft?.error ?? page.visual?.error;

  const selectionCallback = useRef(onSelectionChange);
  selectionCallback.current = onSelectionChange;
  const prevActive = useRef<SlideBoxRole | undefined>(undefined);
  useEffect(() => {
    if (prevActive.current !== active) {
      prevActive.current = active;
      selectionCallback.current?.(active);
    }
  }, [active]);
  useEffect(() => () => selectionCallback.current?.(undefined), []);

  const hasInvalidVisualDraft = !readOnly && !!activeDraft;
  const draftCallback = useRef(onInvalidVisualDraft);
  draftCallback.current = onInvalidVisualDraft;
  useEffect(() => {
    if (!hasInvalidVisualDraft) return;
    draftCallback.current?.(true);
    return () => draftCallback.current?.(false);
  }, [hasInvalidVisualDraft]);

  function activateVisual(focusInside = false) {
    setEditing(undefined);
    setSelected(undefined);
    setEditingVisual(true);
    if (savedVisual?.kind === "figure") setFigurePopoverOpen(true);
    if (focusInside) setFocusRequest((n) => n + 1);
  }

  /** Returns to the visual itself without opening the figure options. */
  function focusVisual() {
    setEditing(undefined);
    setSelected(undefined);
    setEditingVisual(true);
    setFocusRequest((n) => n + 1);
  }

  const focusVisualToolbar = () =>
    focusControl(toolbar.current, "[data-visual-toolbar] :is(button, select):enabled");
  /** Refine keeps the visual selected, so its options stay reachable from the keyboard. */
  function leaveVisualToolbar() {
    const [refine] = refineControls(toolbar.current);
    if (!refine) return focusControl(toolbar.current, slideText);
    refine.focus();
    return true;
  }

  function deactivateVisual() {
    setEditingVisual(false);
    setFigurePopoverOpen(false);
  }

  function changeVisual(nextVisual: SlideVisual, coalesceKey?: string) {
    if (slide.layout !== "titleAndContent") return;
    const result = validateVisualDraft(slide, nextVisual, theme, citationOf);
    if (!result.ok) {
      setDraftState({ base: savedVisual, value: nextVisual, error: result.error });
      return;
    }
    setDraftState(undefined);
    update(
      (currentSlide) =>
        currentSlide.layout === "titleAndContent"
          ? applyVisualToSlide(currentSlide, result.visual, theme, citationOf)
          : currentSlide,
      coalesceKey,
    );
  }

  function removeVisual() {
    setDraftState(undefined);
    setEditingVisual(false);
    setFigurePopoverOpen(false);
    setSelected(undefined);
    update((currentSlide) =>
      currentSlide.layout === "titleAndContent"
        ? applyVisualToSlide(currentSlide, undefined, theme)
        : currentSlide,
    );
  }

  const frames = (Object.keys(slidePresentation.boxLimits) as SlideBoxRole[])
    .filter((role) => rects[role])
    .map((role) => (
      <BoxFrame
        key={role}
        role={role}
        boxes={rects}
        label={role === "visual" ? "Visual" : labels[role]}
        active={role === active}
        gripSlot={gripSlot}
        select={(on) => setSelected(on ? role : undefined)}
        preview={setDrag}
        onActivate={role === "visual" ? () => activateVisual(true) : undefined}
        fits={(box) => {
          if (role !== "visual" || !page.visual) return true;
          if (
            page.visual.citation &&
            box.width < page.visual.width &&
            (!effectiveCitation ||
              slidePresentation.wrapCitation(effectiveCitation, box.width, page.body.label).length >
                2)
          )
            return false;
          return !slidePresentation.visualArea(
            page.visual.visual,
            box,
            page.body.label,
            !!page.visual.citation,
            measureEquation,
          ).error;
        }}
        commit={(box, key) => {
          setPosition({ page: index, role });
          update((current) => {
            if (current.boxes?.[role]) {
              const reset = withBox(current, role);
              const automatic = slidePresentation.layout(
                previewSlide(reset),
                theme,
                measureEquation,
              )[index];
              const original = automatic && slidePresentation.pageBoxes(automatic)[role];
              if (original && sameBox(original, box)) return reset;
            }
            return withBox(current, role, box);
          }, key);
        }}
      />
    ));
  const text = (Object.keys(values) as Field[]).map((key) => {
    const box = boxes[index]!.get(key);
    if (!box) return null;
    return (
      <EditableText
        key={key}
        label={labels[key]}
        value={values[key]!}
        paragraphs={box.paragraphs}
        autoFocus={key === focus}
        tools={tools}
        toolbar={toolbar}
        title={key === "title"}
        rich={key === "body" || key.endsWith("Column")}
        holes={current && handleHoles(current, box.x, box.paragraphs[0]!.y)}
        style={{
          left: scale(box.x),
          width: scale(box.width),
          top: scale(box.paragraphs[0]!.y),
          fontFamily: key === "title" ? page.heading.family : page.body.family,
          fontWeight: key === "title" || key.endsWith("Heading") ? 700 : 400,
          fontSize: scale(box.pointSize),
          lineHeight: box.lineHeight / box.pointSize,
        }}
        onActive={(isActive) => {
          if (isActive) deactivateVisual();
          setEditing(isActive ? key : undefined);
        }}
        onChange={(value, at) => {
          setPosition({ field: key, at });
          update((current) => change(current, key, value), key);
        }}
      />
    );
  });

  const visualOverlay =
    !readOnly && page.visual && displayVisual && savedVisual ? (
      <VisualCanvasOverlay
        area={page.visual}
        visual={displayVisual}
        savedVisual={readable(savedVisual)}
        theme={theme}
        active={isEditingVisual}
        narrow={narrow}
        hasError={!!visualError}
        activeCell={activeCell}
        activeNode={activeNode}
        focusRequest={focusRequest}
        onActivate={() =>
          activateVisual(displayVisual.kind === "code" || displayVisual.kind === "maths")
        }
        onDeactivate={deactivateVisual}
        onFocusCell={(row, col) => setActiveCell({ row, col })}
        onFocusNode={(nodeIndex) => setActiveNode(nodeIndex)}
        onChange={changeVisual}
        onAddRow={() => {
          if (displayVisual.kind !== "table" || displayVisual.rows.length >= 8) return;
          const { table, nextRow } = addTableRow(displayVisual);
          changeVisual(table);
          setActiveCell({ row: nextRow, col: Math.min(activeCell.col, table.header.length - 1) });
          setFocusRequest((n) => n + 1);
        }}
        onAddColumn={() => {
          if (displayVisual.kind !== "table" || displayVisual.header.length >= 5) return;
          const { table, nextCol } = addTableColumn(displayVisual);
          changeVisual(table);
          setActiveCell({ row: activeCell.row, col: nextCol });
          setFocusRequest((n) => n + 1);
        }}
        onAddNode={() => {
          if (displayVisual.kind !== "diagram" || displayVisual.labels.length >= 8) return;
          const { diagram, nextIndex } = addDiagramNode(displayVisual, activeNode);
          changeVisual(diagram);
          setActiveNode(nextIndex);
          setFocusRequest((n) => n + 1);
        }}
        onFigureAnchor={setFigureAnchor}
        onOpenSheet={activateVisual}
        onTabOut={focusVisualToolbar}
        tapRef={tap}
      />
    ) : null;

  const showVisualToolbar =
    !readOnly && !narrow && !!displayVisual && (active === "visual" || !!visualError);
  const showMobileSheet =
    !readOnly && narrow && !!displayVisual && (isEditingVisual || !!visualError);

  return (
    <>
      <SlidePreview
        canvas
        slide={preview}
        theme={theme}
        number={number}
        footer={footer}
        editor={
          readOnly
            ? undefined
            : {
                pages,
                index,
                onCitation: setCitation,
                hideVisualPicture: !narrow && !!page.visual,
                onPage: (next) => {
                  if (editing && !boxes[next]?.has(editing)) setEditing(undefined);
                  if (isEditingVisual && !pages[next]?.visual) deactivateVisual();
                  setPosition(next);
                },
                text: (
                  <>
                    {frames}
                    {visualOverlay}
                    {text}
                    {drag && <Guides drag={drag} />}
                  </>
                ),
              }
        }
      />
      {showMobileSheet && displayVisual && (
        <VisualMobileSheet
          ref={sheet}
          visual={displayVisual}
          deck={deck}
          activeCell={activeCell}
          activeNode={activeNode}
          error={visualError}
          hasDraft={!!activeDraft}
          onFocusCell={(row, col) => setActiveCell({ row, col })}
          onFocusNode={(nodeIndex) => setActiveNode(nodeIndex)}
          onChange={changeVisual}
          onSource={onSource}
          onRevertDraft={() => setDraftState(undefined)}
          onRemove={removeVisual}
          onClose={() => {
            tap.current?.focus();
            deactivateVisual();
          }}
        />
      )}
      {!readOnly &&
        !narrow &&
        !drag &&
        isEditingVisual &&
        figurePopoverOpen &&
        figureAnchor &&
        displayVisual?.kind === "figure" && (
          <FigureInlinePopover
            anchor={figureAnchor}
            deck={deck}
            value={displayVisual}
            error={visualError}
            onChange={(fig, coalesceKey) => changeVisual(fig, coalesceKey)}
            onSource={onSource}
            onTabOut={(back) => {
              if (!back) return focusVisualToolbar();
              figureAnchor.focus();
              return true;
            }}
            onClose={() => {
              if (document.activeElement?.closest("[data-visual-panel]")) figureAnchor.focus();
              setFigurePopoverOpen(false);
            }}
          />
        )}
      <div
        ref={toolbar}
        onBlur={(e) => {
          if (
            e.currentTarget.contains(e.relatedTarget) ||
            e.relatedTarget === tools.current?.editor
          )
            return;
          tools.current = null;
          setEditing(undefined);
        }}
        onKeyDown={(e) => {
          const bar = e.currentTarget;
          const activeTool = tools.current;
          if (!activeTool) return;
          if (
            e.key === "Escape" ||
            (e.key === "Tab" && e.shiftKey && e.target === bar.firstElementChild)
          ) {
            e.preventDefault();
            activeTool.restore();
          } else if (e.key === "Tab" && !e.shiftKey && e.target === bar.lastElementChild) {
            const next = activeTool.editor.nextElementSibling;
            if (next instanceof HTMLElement && next.matches("[contenteditable]")) {
              e.preventDefault();
              next.focus();
            }
          }
        }}
        className="row-start-3 flex min-h-11 flex-wrap items-center justify-center gap-1 py-1 text-sm text-ed-ink-2"
      >
        <span className="sr-only" aria-live="polite">
          {selected &&
            current &&
            !drag &&
            `Position ${Math.round(current.x)}, ${Math.round(current.y)}. Width ${Math.round(current.width)}, height ${Math.round(current.height)} points.`}
        </span>
        <span className="contents" ref={setGripSlot} />
        {showVisualToolbar && displayVisual && (
          <VisualToolbar
            visual={displayVisual}
            activeCell={activeCell}
            activeNode={activeNode}
            error={visualError}
            hasDraft={!!activeDraft}
            onChange={changeVisual}
            onSelectCell={(row, col, shouldFocus) => {
              setActiveCell({ row, col });
              if (shouldFocus) setFocusRequest((n) => n + 1);
            }}
            onSelectNode={(nodeIndex, shouldFocus) => {
              setActiveNode(nodeIndex);
              if (shouldFocus) setFocusRequest((n) => n + 1);
            }}
            onToggleFigurePicker={() => {
              setEditingVisual(true);
              setFigurePopoverOpen((open) => !open);
            }}
            onRevertDraft={() => setDraftState(undefined)}
            onRemove={removeVisual}
            onReturn={focusVisual}
            onTabOut={leaveVisualToolbar}
          />
        )}
        {editing === "title" && slide.title === "Untitled" && (
          <span role="status">A title is required. Type to replace “Untitled”.</span>
        )}
        {(editing === "body" || editing?.endsWith("Column")) &&
          (
            [
              ["bold", "Bold", Bold],
              ["italic", "Italic", Italic],
              ["unorderedList", "Bulleted list", List],
              ["orderedList", "Numbered list", ListOrdered],
            ] as const
          ).map(([command, label, Icon]) => (
            <IconButton
              key={command}
              label={label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => tools.current?.run(command)}
            >
              <Icon size={16} />
            </IconButton>
          ))}
      </div>
    </>
  );
}
