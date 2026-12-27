import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Image,
  Plus,
  RotateCcw,
  Trash2,
  Unlink,
} from "lucide-react";
import {
  diagramLayout,
  slidePresentation,
  tableLayout,
  type SlideDiagram,
  type SlideFigure,
  type SlidePage,
  type SlideTable,
  type SlideThemeId,
  type SlideVisual,
  type SourceDocument,
  type VisualRect,
} from "@paperforge/shared";
import { Button, IconButton, Select, TextArea, TextField } from "../../components/studio";
import { EquationPreview } from "../../components/studio/VisualPreview";
import { SourceFigure } from "../../components/studio/SourceFigure";
import { box, DiagramLines, pt } from "../../components/studio/DrawnVisual";
import type { SlidesDoc } from "../../lib/workspace";
import { ChartControls, ChartOverlay, MobileChartEditor, SheetDetails } from "./ChartEditor";
import { AnchoredPanel, Figures } from "./FigurePicker";
import {
  addDiagramNode,
  addTableColumn,
  addTableRow,
  canAddLink,
  canAddNode,
  canRemoveLink,
  canRemoveNode,
  diagramAncestor,
  diagramMoves,
  diagramParent,
  diagramRoot,
  moveTableColumn,
  moveTableRow,
  removeDiagramLink,
  removeTableColumn,
  removeTableRow,
  reorderDiagram,
  setArrows,
  setDiagramParent,
  setDiagramStructure,
  setLinkLabel,
  singleLine,
  unlinkedLabels,
  updateTableCell,
} from "./visualHelpers";

type Area = NonNullable<SlidePage["visual"]>;

export function useNarrowViewport() {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 639px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 639px)");
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);
  return narrow;
}

/** Shows a diagram that doesn't fit yet as a plain grid, so it can still be edited. */
function fallbackDiagram({ labels, links, directed }: SlideDiagram, area: VisualRect) {
  const boxes = fallbackDiagramBoxes(labels.length, area);
  const edges = links.flatMap(({ from, to }) => {
    const [a, b] = [boxes[from], boxes[to]];
    return a && b
      ? [{ ...slidePresentation.connection(a, b), from, to, arrow: directed !== false }]
      : [];
  });
  return { size: 12, boxes, edges, dots: [], stems: [], groups: [] };
}

function sameLinks(a: SlideDiagram, b: SlideDiagram) {
  return (
    a.structure === b.structure &&
    a.labels.length === b.labels.length &&
    a.links.length === b.links.length &&
    a.links.every(({ from, to }, i) => from === b.links[i]!.from && to === b.links[i]!.to)
  );
}

function fallbackDiagramBoxes(count: number, area: VisualRect): VisualRect[] {
  const cols = Math.max(1, Math.min(4, count));
  const rows = Math.ceil(count / cols);
  const gap = 12;
  const w = (area.width - gap * (cols - 1)) / cols;
  const h = (area.height - gap * (rows - 1)) / rows;
  return Array.from({ length: count }, (_, i) => ({
    x: area.x + (i % cols) * (w + gap),
    y: area.y + Math.floor(i / cols) * (h + gap),
    width: w,
    height: h,
  }));
}

const FOCUSABLE = "button:enabled,input:enabled,select:enabled,textarea:enabled,[tabindex='0']";

const structureNames: Record<SlideDiagram["structure"], string> = {
  process: "Process",
  hierarchy: "Hierarchy",
  cycle: "Cycle",
  network: "Network",
  timeline: "Timeline",
  comparison: "Comparison",
};
function StructureOptions() {
  return Object.entries(structureNames).map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));
}

export function VisualCanvasOverlay({
  area,
  visual,
  savedVisual,
  theme,
  active,
  narrow,
  hasError,
  activeCell,
  activeNode,
  focusRequest,
  onActivate,
  onDeactivate,
  onFocusCell,
  onFocusNode,
  onChange,
  onAddRow,
  onAddColumn,
  onAddNode,
  onPickCell,
  onPickLink,
  onFigureAnchor,
  onOpenSheet,
  onTabOut,
  tapRef,
}: {
  area: Area;
  visual: SlideVisual;
  savedVisual: SlideVisual;
  theme: SlideThemeId;
  active: boolean;
  narrow: boolean;
  hasError: boolean;
  activeCell: { row: number; col: number };
  activeNode: number;
  focusRequest: number;
  onActivate: () => void;
  onDeactivate: () => void;
  onFocusCell: (row: number, col: number) => void;
  onFocusNode: (index: number) => void;
  onChange: (next: SlideVisual, coalesceKey?: string) => void;
  onAddRow: () => void;
  onAddColumn: () => void;
  onAddNode: () => void;
  /** Selects a chart value and moves the cursor into it. */
  onPickCell: (row: number, col: number) => void;
  /** Selects a diagram link and moves the cursor to its label field. */
  onPickLink: (index: number) => void;
  onFigureAnchor: (el: HTMLDivElement | null) => void;
  /** Opens the phone sheet. Keyboard users also move into it. */
  onOpenSheet: (focusInside: boolean) => void;
  /** Moves focus past the visual and reports whether there was a control to take it. */
  onTabOut: () => boolean;
  tapRef: RefObject<HTMLButtonElement | null>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const lastFocusRequest = useRef(0);
  const { accent, tint, background, foreground, body } = slidePresentation.themes[theme];

  useLayoutEffect(() => {
    if (!focusRequest || focusRequest === lastFocusRequest.current) return;
    lastFocusRequest.current = focusRequest;
    if (narrow) return;
    const target = root.current?.querySelector<HTMLElement>("[data-visual-focus]");
    if (target) {
      target.focus({ preventScroll: true });
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        target.select();
      }
    }
  }, [focusRequest, narrow, active, visual.kind, activeCell.row, activeCell.col, activeNode]);

  if (narrow) {
    const labelMap: Record<SlideVisual["kind"], string> = {
      table: "Edit table",
      chart: "Edit chart",
      diagram: "Edit diagram",
      code: "Edit code",
      maths: "Edit equation",
      figure: "Edit figure",
    };
    return (
      <button
        ref={tapRef}
        type="button"
        className="slide-visual-tap"
        data-active={active || undefined}
        aria-label={labelMap[visual.kind]}
        aria-pressed={active}
        style={{
          ...box(area),
          zIndex: 5,
          background: "transparent",
          // The selected frame draws the outline outside the visual, clear of its labels.
          border: "none",
          cursor: "pointer",
        }}
        // A click from the keyboard or a screen reader has no click count.
        onClick={(e) => onOpenSheet(e.detail === 0)}
        onKeyDown={(e) => {
          if (e.key !== "Tab" || e.shiftKey || !active) return;
          e.preventDefault();
          onOpenSheet(true);
        }}
      />
    );
  }

  const centered: CSSProperties = {
    ...box(area),
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: pt(16),
    lineHeight: 1.25,
    zIndex: 5,
  };

  function handleEscape(e: KeyboardEvent<HTMLElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      onDeactivate();
    }
  }

  // The toolbar sits after the whole slide, so Tab from the visual's last control
  // would otherwise reach the slide title and close the toolbar first.
  const overlay = {
    ref: root,
    className: "contents",
    "data-visual-overlay": "",
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== "Tab" || e.shiftKey) return;
      // The insert buttons stay in the DOM on a small slide, where CSS hides them.
      const last = Array.from(e.currentTarget.querySelectorAll(FOCUSABLE))
        .filter((el) => {
          const { display, visibility } = getComputedStyle(el);
          return display !== "none" && visibility !== "hidden";
        })
        .at(-1);
      if (e.target === last && onTabOut()) e.preventDefault();
    },
  };

  switch (visual.kind) {
    case "table": {
      const layout =
        tableLayout(visual, area, body.label) ??
        (savedVisual.kind === "table" ? tableLayout(savedVisual, area, body.label) : undefined);
      const rows = [visual.header, ...visual.rows];
      const tableRect = layout ? { ...area, y: layout.y, height: layout.height } : area;
      const fontSize = layout ? layout.size : 12;
      const padX = layout ? layout.padX : 6;
      return (
        <div {...overlay}>
          <table
            className="slide-visual-table"
            style={{
              ...box(tableRect),
              tableLayout: "fixed",
              fontSize: pt(fontSize),
              lineHeight: 1.2,
              borderCollapse: "collapse",
              zIndex: 5,
              outline: hasError ? "2px solid var(--color-ed-danger)" : undefined,
            }}
          >
            <tbody>
              {rows.map((row, i) => {
                const Cell = i ? "td" : "th";
                return (
                  <tr
                    key={i}
                    style={layout?.heights[i] ? { height: pt(layout.heights[i]!) } : undefined}
                  >
                    {row.map((cell, j) => {
                      const isCurrent = active && activeCell.row === i && activeCell.col === j;
                      return (
                        <Cell
                          key={j}
                          // The field is one line tall, so most of a cell is padding around it.
                          onClick={(e) => e.currentTarget.querySelector("textarea")?.focus()}
                          style={{
                            cursor: "text",
                            background: i ? tint : accent,
                            color: i ? foreground : background,
                            paddingInline: pt(padX),
                            border: pt(1) + " solid " + background,
                            textAlign: "left",
                            verticalAlign: "middle",
                            boxShadow: isCurrent ? "inset 0 0 0 2px #2563eb" : undefined,
                          }}
                        >
                          <div className="grid w-full items-center">
                            <span
                              aria-hidden="true"
                              className="invisible col-start-1 row-start-1 whitespace-pre-wrap wrap-anywhere"
                            >
                              {cell || "\u00a0"}
                            </span>
                            <textarea
                              rows={1}
                              maxLength={80}
                              aria-label={i ? `Row ${i}, column ${j + 1}` : `Header ${j + 1}`}
                              placeholder={i ? undefined : "Header"}
                              data-cell={`${i}:${j}`}
                              data-visual-focus={
                                i === activeCell.row && j === activeCell.col ? "" : undefined
                              }
                              value={cell}
                              className="col-start-1 row-start-1 m-0 block h-full w-full resize-none wrap-anywhere overflow-hidden border-0 bg-transparent p-0 text-left font-inherit text-inherit outline-none placeholder:text-current placeholder:opacity-55"
                              style={{ fontWeight: i ? 400 : 700, lineHeight: "inherit" }}
                              onFocus={() => {
                                onFocusCell(i, j);
                                onActivate();
                              }}
                              onClick={() => {
                                onFocusCell(i, j);
                                onActivate();
                              }}
                              onChange={(e) =>
                                onChange(
                                  updateTableCell(visual, i, j, e.target.value),
                                  `visual:table:${i}:${j}`,
                                )
                              }
                              onKeyDown={(e) => {
                                handleEscape(e);
                                if (
                                  e.key === "Enter" &&
                                  !e.shiftKey &&
                                  !e.nativeEvent.isComposing
                                ) {
                                  e.preventDefault();
                                  const nextRow = i + 1 < rows.length ? i + 1 : 0;
                                  const nextCol = i + 1 < rows.length ? j : (j + 1) % row.length;
                                  const next = root.current?.querySelector<HTMLElement>(
                                    `[data-cell="${nextRow}:${nextCol}"]`,
                                  );
                                  next?.focus();
                                }
                              }}
                            />
                          </div>
                        </Cell>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {active && visual.header.length < 5 && (
            <button
              type="button"
              className="slide-visual-edge"
              aria-label="Insert column at right edge"
              title="Add column"
              // Above the last column, clear of the handles on the frame's sides and corners.
              style={{
                left: pt(tableRect.x + tableRect.width),
                top: pt(tableRect.y),
                transform: "translate(-100%, -100%)",
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onAddColumn}
            >
              <Plus size={12} />
            </button>
          )}
          {active && visual.rows.length < 8 && (
            <button
              type="button"
              className="slide-visual-edge"
              aria-label="Insert row at bottom edge"
              title="Add row"
              style={{
                left: pt(tableRect.x),
                top: pt(tableRect.y + tableRect.height),
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onAddRow}
            >
              <Plus size={12} />
            </button>
          )}
        </div>
      );
    }

    case "chart":
      return (
        <div {...overlay}>
          <ChartOverlay
            area={area}
            visual={visual}
            savedVisual={savedVisual.kind === "chart" ? savedVisual : undefined}
            theme={theme}
            active={active}
            hasError={hasError}
            activeCell={activeCell}
            onFocusCell={onFocusCell}
            onPick={onPickCell}
            onChange={onChange}
            onEscape={handleEscape}
          />
        </div>
      );

    case "diagram": {
      const layout =
        diagramLayout(visual, area, body.label) ??
        (savedVisual.kind === "diagram" && sameLinks(savedVisual, visual)
          ? diagramLayout(savedVisual, area, body.label)
          : undefined) ??
        fallbackDiagram(visual, area);
      const { boxes, size } = layout;
      const rootIndex = visual.structure === "hierarchy" ? diagramRoot(visual) : 0;
      const selectedBox = boxes[activeNode];
      // Beside the frame's edge the button moves onto the label's corner, off the resize handle.
      const edgeOfFrame =
        !!selectedBox && area.x + area.width - selectedBox.x - selectedBox.width < 40;
      return (
        <div {...overlay}>
          <DiagramLines
            diagram={visual}
            layout={layout}
            theme={theme}
            onPick={onPickLink}
            style={{ zIndex: 5 }}
          />
          {boxes.map((rect, i) => {
            const isCurrent = active && activeNode === i;
            return (
              <div
                key={i}
                // The field is one line tall, so most of a label is padding around it.
                onClick={(e) => e.currentTarget.querySelector("textarea")?.focus()}
                style={{
                  ...box(rect),
                  cursor: "text",
                  // A draft that no longer fits grows its label instead of spilling out.
                  height: "auto",
                  minHeight: pt(rect.height),
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  textAlign: "center",
                  background: accent,
                  color: background,
                  fontSize: pt(size),
                  lineHeight: 1.25,
                  paddingInline: pt(8),
                  zIndex: 5,
                  outline: isCurrent
                    ? "2px solid #2563eb"
                    : hasError && !visual.labels[i]?.trim()
                      ? "2px solid var(--color-ed-danger)"
                      : undefined,
                  outlineOffset: "1px",
                }}
              >
                <div className="grid w-full items-center">
                  <span
                    aria-hidden="true"
                    className="invisible col-start-1 row-start-1 whitespace-pre-wrap wrap-anywhere text-center"
                  >
                    {visual.labels[i] || "\u00a0"}
                  </span>
                  <textarea
                    rows={1}
                    maxLength={40}
                    aria-label={`Label ${i + 1}`}
                    placeholder={
                      visual.structure === "hierarchy" && i === rootIndex ? "Root" : "Label"
                    }
                    data-node={String(i)}
                    data-visual-focus={i === activeNode ? "" : undefined}
                    value={visual.labels[i] ?? ""}
                    className="col-start-1 row-start-1 m-0 block h-full w-full resize-none wrap-anywhere overflow-hidden border-0 bg-transparent p-0 text-center font-inherit text-inherit outline-none placeholder:text-current placeholder:opacity-60"
                    style={{ lineHeight: "inherit" }}
                    onFocus={() => {
                      onFocusNode(i);
                      onActivate();
                    }}
                    onClick={() => {
                      onFocusNode(i);
                      onActivate();
                    }}
                    onChange={(e) => {
                      const nextLabel = singleLine(e.target.value, 40);
                      onChange(
                        {
                          ...visual,
                          labels: visual.labels.map((l, idx) => (idx === i ? nextLabel : l)),
                        },
                        `visual:diagram:${i}`,
                      );
                    }}
                    onKeyDown={(e) => {
                      handleEscape(e);
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        const nextIdx = (i + 1) % visual.labels.length;
                        root.current
                          ?.querySelector<HTMLElement>(`[data-node="${nextIdx}"]`)
                          ?.focus();
                      }
                    }}
                  />
                </div>
              </div>
            );
          })}
          {active && selectedBox && canAddNode(visual) && (
            <button
              type="button"
              className="slide-visual-edge"
              aria-label={`Insert step beside label ${activeNode + 1}`}
              title="Add step"
              style={{
                left: pt(edgeOfFrame ? area.x + area.width : selectedBox.x + selectedBox.width + 3),
                top: pt(selectedBox.y + (edgeOfFrame ? 0 : selectedBox.height / 2)),
                transform: edgeOfFrame ? "translate(-100%, -50%)" : "translateY(-50%)",
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onAddNode}
            >
              <Plus size={12} />
            </button>
          )}
        </div>
      );
    }

    case "code": {
      const layout =
        slidePresentation.codeLayout(visual.block.text, area) ??
        (savedVisual.kind === "code"
          ? slidePresentation.codeLayout(savedVisual.block.text, area)
          : undefined);
      const codeRect = layout
        ? {
            ...area,
            y: area.y + (area.height - layout.height) / 2,
            height: layout.height,
          }
        : area;
      const fontSize = layout ? layout.size : 12;
      const lineHeight = layout ? layout.lineHeight : 15;
      if (!active && !hasError && layout) {
        return (
          <div {...overlay}>
            <pre
              role="button"
              tabIndex={0}
              aria-label="Edit code"
              data-visual-focus=""
              style={{
                ...box(codeRect),
                fontFamily: "Consolas, monospace",
                padding: pt(14) + " " + pt(16),
                color: foreground,
                background: tint,
                fontSize: pt(fontSize),
                lineHeight: pt(lineHeight),
                margin: 0,
                zIndex: 5,
                cursor: "text",
              }}
              onClick={onActivate}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onActivate();
                }
              }}
            >
              {layout.lines.join("\n")}
            </pre>
          </div>
        );
      }
      const editorRect = hasError || !layout ? area : codeRect;
      return (
        <div {...overlay}>
          <textarea
            aria-label="Code"
            data-visual-focus=""
            spellCheck={false}
            value={visual.block.text}
            // Break between any two characters, as the preview and PowerPoint file do.
            className="whitespace-pre-wrap break-all [tab-size:4] resize-none border-0 outline-none"
            style={{
              ...box(editorRect),
              fontFamily: "Consolas, monospace",
              padding: pt(14) + " " + pt(16),
              color: foreground,
              background: tint,
              fontSize: pt(fontSize),
              lineHeight: pt(lineHeight),
              margin: 0,
              zIndex: 5,
              overflow: "auto",
              outline: hasError ? "2px solid var(--color-ed-danger)" : undefined,
            }}
            onFocus={onActivate}
            onChange={(e) =>
              onChange(
                { ...visual, block: { type: "codeBlock", text: e.target.value } },
                "visual:code",
              )
            }
            onKeyDown={handleEscape}
          />
        </div>
      );
    }

    case "maths": {
      if (!active && !hasError) {
        return (
          <div {...overlay}>
            <div
              role="button"
              tabIndex={0}
              aria-label="Edit equation"
              data-visual-focus=""
              style={{ ...centered, cursor: "pointer" }}
              onClick={onActivate}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onActivate();
                }
              }}
            >
              <EquationPreview visual={visual} size={area.size} />
            </div>
          </div>
        );
      }
      const previewSize = Math.max(12, Math.min(area.size || 20, 22));
      return (
        <div {...overlay}>
          <div
            style={{
              ...box(area),
              zIndex: 5,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: pt(8),
              padding: pt(8),
            }}
          >
            {visual.block.latex.trim() && !hasError && (
              <div className="pointer-events-none flex max-w-full items-center justify-center overflow-hidden">
                <EquationPreview visual={visual} size={previewSize} />
              </div>
            )}
            <textarea
              aria-label="LaTeX"
              data-visual-focus=""
              rows={2}
              maxLength={512}
              spellCheck={false}
              placeholder="Enter LaTeX without $ signs"
              value={visual.block.latex}
              className="w-full max-w-[92%] resize-none rounded-ed-control border px-2 py-1 font-mono text-xs shadow-sm outline-none focus:ring-2 focus:ring-ed-accent"
              style={{
                background: "var(--color-ed-surface)",
                color: "var(--color-ed-ink)",
                borderColor: hasError ? "var(--color-ed-danger)" : "var(--color-ed-line-strong)",
              }}
              onFocus={onActivate}
              onChange={(e) =>
                onChange(
                  { ...visual, block: { type: "blockMath", latex: e.target.value } },
                  "visual:maths",
                )
              }
              onKeyDown={handleEscape}
            />
          </div>
        </div>
      );
    }

    case "figure": {
      return (
        <div {...overlay}>
          <div
            ref={onFigureAnchor}
            role="button"
            tabIndex={0}
            aria-label={`Edit figure: ${visual.altText}`}
            data-visual-focus=""
            style={{
              ...centered,
              cursor: "pointer",
              outline: hasError ? "2px solid var(--color-ed-danger)" : undefined,
            }}
            onClick={onActivate}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onActivate();
              } else {
                handleEscape(e);
              }
            }}
          >
            <SourceFigure figure={visual} natural />
          </div>
        </div>
      );
    }
  }
}

export function VisualToolbar({
  children,
  visual,
  activeCell,
  activeNode,
  activeLink,
  error,
  hasDraft,
  onChange,
  onSelectCell,
  onSelectNode,
  onSelectLink,
  onToggleFigurePicker,
  onRevertDraft,
  onRemove,
  onReturn,
  onTabOut,
}: {
  children: ReactNode;
  visual: SlideVisual;
  activeCell: { row: number; col: number };
  activeNode: number;
  activeLink: number;
  error?: string;
  hasDraft: boolean;
  onChange: (next: SlideVisual, coalesceKey?: string) => void;
  onSelectCell: (row: number, col: number, focus?: boolean) => void;
  onSelectNode: (index: number, focus?: boolean) => void;
  onSelectLink: (index: number) => void;
  onToggleFigurePicker: () => void;
  onRevertDraft: () => void;
  onRemove: () => void;
  onReturn: () => void;
  onTabOut: () => boolean;
}) {
  return (
    <div
      data-visual-toolbar=""
      className="flex h-full min-w-0 max-w-full items-center gap-1.5"
      onKeyDown={(e) => {
        const controls = Array.from(e.currentTarget.querySelectorAll(FOCUSABLE));
        if (e.key === "Escape" || (e.key === "Tab" && e.shiftKey && e.target === controls[0])) {
          e.preventDefault();
          onReturn();
        } else if (e.key === "Tab" && !e.shiftKey && e.target === controls.at(-1) && onTabOut()) {
          e.preventDefault();
        }
      }}
    >
      <div
        tabIndex={-1}
        className="flex h-full min-w-0 items-center justify-center-safe gap-1.5 overflow-x-auto [scrollbar-width:thin] [&>*]:shrink-0"
      >
        {children}
        {visual.kind === "table" && (
          <TableControls
            value={visual}
            activeCell={activeCell}
            onChange={(next) => onChange(next)}
            onSelectCell={onSelectCell}
          />
        )}
        {visual.kind === "diagram" && (
          <DiagramControls
            value={visual}
            activeNode={activeNode}
            activeLink={activeLink}
            onChange={onChange}
            onSelectNode={onSelectNode}
            onSelectLink={onSelectLink}
          />
        )}
        {visual.kind === "chart" && (
          <ChartControls
            value={visual}
            activeCell={activeCell}
            onChange={onChange}
            onSelectCell={onSelectCell}
          />
        )}
        {visual.kind === "code" && (
          <span className="text-xs text-ed-ink-3">Tabs span four spaces.</span>
        )}
        {visual.kind === "maths" && (
          <span className="text-xs text-ed-ink-3">Enter LaTeX without dollar signs.</span>
        )}
        {visual.kind === "figure" && (
          <Button compact variant="secondary" onClick={onToggleFigurePicker}>
            <Image size={15} />
            Replace figure
          </Button>
        )}
        <Button compact variant="ghost" className="text-ed-danger" onClick={onRemove}>
          <Trash2 size={15} />
          Remove visual
        </Button>
      </div>
      {error && (
        <div className="flex max-w-[75%] shrink-0 items-center gap-1.5 bg-ed-desk px-1.5 text-xs font-medium whitespace-normal text-ed-danger">
          <span role="alert">
            {error}
            {hasDraft && " This edit isn’t saved."}
          </span>
          {hasDraft && (
            <Button compact variant="ghost" className="shrink-0" onClick={onRevertDraft}>
              <RotateCcw size={13} />
              Revert
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function TableControls({
  value,
  activeCell,
  onChange,
  onSelectCell,
}: {
  value: SlideTable;
  activeCell: { row: number; col: number };
  onChange: (next: SlideTable) => void;
  onSelectCell: (row: number, col: number, focus?: boolean) => void;
}) {
  const rowCount = value.rows.length;
  const colCount = value.header.length;
  const row = Math.min(activeCell.row, rowCount);
  const col = Math.min(activeCell.col, colCount - 1);
  return (
    <>
      <Button
        compact
        variant="secondary"
        disabled={rowCount >= 8}
        onClick={() => {
          const { table, nextRow } = addTableRow(value);
          onChange(table);
          onSelectCell(nextRow, col, true);
        }}
      >
        <Plus size={14} />
        Add row
      </Button>
      <Button
        compact
        variant="secondary"
        disabled={colCount >= 5}
        onClick={() => {
          const { table, nextCol } = addTableColumn(value);
          onChange(table);
          onSelectCell(row, nextCol, true);
        }}
      >
        <Plus size={14} />
        Add column
      </Button>
      <span className="h-5 w-px bg-ed-line" aria-hidden="true" />
      <IconButton
        compact
        label={row > 0 ? `Move row ${row} up` : "Move row up"}
        disabled={row <= 1}
        onClick={() => {
          const { table, nextRow } = moveTableRow(value, row, -1);
          onChange(table);
          onSelectCell(nextRow, col, false);
        }}
      >
        <ArrowUp size={15} />
      </IconButton>
      <IconButton
        compact
        label={row > 0 ? `Move row ${row} down` : "Move row down"}
        disabled={row < 1 || row >= rowCount}
        onClick={() => {
          const { table, nextRow } = moveTableRow(value, row, 1);
          onChange(table);
          onSelectCell(nextRow, col, false);
        }}
      >
        <ArrowDown size={15} />
      </IconButton>
      <IconButton
        compact
        label={row > 0 ? `Remove row ${row}` : "Remove row"}
        disabled={row < 1 || rowCount <= 1}
        onClick={() => {
          const { table, nextRow } = removeTableRow(value, row);
          onChange(table);
          onSelectCell(nextRow, col, false);
        }}
      >
        <Trash2 size={15} />
      </IconButton>
      <span className="h-5 w-px bg-ed-line" aria-hidden="true" />
      <IconButton
        compact
        label={`Move column ${col + 1} left`}
        disabled={col <= 0}
        onClick={() => {
          const { table, nextCol } = moveTableColumn(value, col, -1);
          onChange(table);
          onSelectCell(row, nextCol, false);
        }}
      >
        <ArrowLeft size={15} />
      </IconButton>
      <IconButton
        compact
        label={`Move column ${col + 1} right`}
        disabled={col >= colCount - 1}
        onClick={() => {
          const { table, nextCol } = moveTableColumn(value, col, 1);
          onChange(table);
          onSelectCell(row, nextCol, false);
        }}
      >
        <ArrowRight size={15} />
      </IconButton>
      <IconButton
        compact
        label={`Remove column ${col + 1}`}
        disabled={colCount <= 2}
        onClick={() => {
          const { table, nextCol } = removeTableColumn(value, col);
          onChange(table);
          onSelectCell(row, nextCol, false);
        }}
      >
        <Trash2 size={15} />
      </IconButton>
    </>
  );
}

const linkName = ({ labels, links, directed }: SlideDiagram, index: number) => {
  const { from, to } = links[index]!;
  return `${from + 1} ${labels[from]} ${directed === false ? "–" : "→"} ${to + 1} ${labels[to]}`;
};

function LinkLabelInput({
  value,
  index,
  className = "",
  onChange,
}: {
  value: SlideDiagram;
  index: number;
  className?: string;
  onChange: (next: SlideDiagram, coalesceKey?: string) => void;
}) {
  return (
    <input
      aria-label={`Label of link ${index + 1}`}
      placeholder="Link label or weight"
      data-link-label=""
      className={"ed-input " + className}
      maxLength={24}
      value={value.links[index]!.label ?? ""}
      onChange={(e) =>
        onChange(setLinkLabel(value, index, e.target.value), `visual:diagram:link:${index}`)
      }
    />
  );
}

function RemoveLink({
  value,
  index,
  onChange,
}: {
  value: SlideDiagram;
  index: number;
  onChange: (next: SlideDiagram) => void;
}) {
  return (
    <IconButton
      compact
      label={`Remove link ${index + 1}`}
      disabled={!canRemoveLink(value, index)}
      onClick={() => onChange(removeDiagramLink(value, index))}
    >
      <Unlink size={15} />
    </IconButton>
  );
}

function AddLink({
  value,
  node,
  className,
  onAdd,
}: {
  value: SlideDiagram;
  node: number;
  className: string;
  onAdd: (next: SlideDiagram) => void;
}) {
  const others = unlinkedLabels(value, node);
  return (
    <select
      aria-label={`Link label ${node + 1} to`}
      className={"ed-input " + className}
      disabled={!canAddLink(value) || !others.length}
      value=""
      onChange={(e) =>
        onAdd({ ...value, links: [...value.links, { from: node, to: Number(e.target.value) }] })
      }
    >
      <option value="">Link {node + 1} to…</option>
      {others.map((other) => (
        <option key={other} value={other}>
          {other + 1} {value.labels[other]}
        </option>
      ))}
    </select>
  );
}

function Arrows({
  value,
  onChange,
}: {
  value: SlideDiagram;
  onChange: (next: SlideDiagram) => void;
}) {
  return (
    <label className="inline-flex min-h-11 items-center gap-1.5 sm:min-h-0">
      <input
        type="checkbox"
        checked={value.directed !== false}
        onChange={(e) => onChange(setArrows(value, e.target.checked))}
      />
      Arrows
    </label>
  );
}

function DiagramControls({
  value,
  activeNode,
  activeLink,
  onChange,
  onSelectNode,
  onSelectLink,
}: {
  value: SlideDiagram;
  activeNode: number;
  activeLink: number;
  onChange: (next: SlideDiagram, coalesceKey?: string) => void;
  onSelectNode: (index: number, focus?: boolean) => void;
  onSelectLink: (index: number) => void;
}) {
  const { structure, labels } = value;
  const tree = structure === "hierarchy";
  const node = Math.max(0, Math.min(labels.length - 1, activeNode));
  const root = tree ? diagramRoot(value) : 0;
  const { position: pos, up, down } = diagramMoves(value, node);
  const parent = diagramParent(value, node);
  const link = Math.max(0, Math.min(value.links.length - 1, activeLink));
  const compact = "h-8 min-h-8 w-auto py-0.5 text-[13px] ";
  return (
    <>
      <select
        aria-label="Structure"
        className="ed-input h-8 min-h-8 w-auto py-0.5 text-[13px]"
        value={structure}
        onChange={(e) => {
          onChange(setDiagramStructure(value, e.target.value as SlideDiagram["structure"]));
        }}
      >
        <StructureOptions />
      </select>
      <Button
        compact
        variant="secondary"
        disabled={!canAddNode(value)}
        onClick={() => {
          const { diagram, nextIndex } = addDiagramNode(value, node);
          onChange(diagram);
          onSelectNode(nextIndex, true);
        }}
      >
        <Plus size={14} />
        Add label
      </Button>
      <IconButton
        compact
        label={`Move label ${node + 1} up`}
        disabled={!up}
        onClick={() => {
          const { diagram, nextIndex } = reorderDiagram(value, node, pos - 1);
          onChange(diagram);
          onSelectNode(nextIndex, false);
        }}
      >
        <ArrowUp size={15} />
      </IconButton>
      <IconButton
        compact
        label={`Move label ${node + 1} down`}
        disabled={!down}
        onClick={() => {
          const { diagram, nextIndex } = reorderDiagram(value, node, pos + 1);
          onChange(diagram);
          onSelectNode(nextIndex, false);
        }}
      >
        <ArrowDown size={15} />
      </IconButton>
      <IconButton
        compact
        label={`Remove label ${node + 1}`}
        disabled={!canRemoveNode(value)}
        onClick={() => {
          const { diagram, nextIndex } = reorderDiagram(value, node);
          onChange(diagram);
          onSelectNode(nextIndex, false);
        }}
      >
        <Trash2 size={15} />
      </IconButton>
      {tree && node !== root && (
        <select
          aria-label={`Parent of label ${node + 1}`}
          className="ed-input h-8 min-h-8 w-auto max-w-44 py-0.5 text-[13px]"
          value={parent}
          onChange={(e) => onChange(setDiagramParent(value, node, Number(e.target.value)))}
        >
          {labels.map(
            (l, j) =>
              !diagramAncestor(value, node, j) && (
                <option key={j} value={j}>
                  Parent · {j + 1} {l}
                </option>
              ),
          )}
        </select>
      )}
      <span className="h-5 w-px bg-ed-line" aria-hidden="true" />
      <select
        aria-label="Link"
        className={"ed-input max-w-44 " + compact}
        value={link}
        onChange={(e) => onSelectLink(Number(e.target.value))}
      >
        {value.links.map((_, i) => (
          <option key={i} value={i}>
            {linkName(value, i)}
          </option>
        ))}
      </select>
      <LinkLabelInput
        value={value}
        index={link}
        className={"max-w-40 " + compact}
        onChange={onChange}
      />
      {structure === "network" && (
        <>
          <RemoveLink value={value} index={link} onChange={onChange} />
          <AddLink
            value={value}
            node={node}
            className={"max-w-40 " + compact}
            onAdd={(next) => {
              onChange(next);
              onSelectLink(value.links.length);
            }}
          />
        </>
      )}
      <Arrows value={value} onChange={onChange} />
    </>
  );
}

export function FigureInlinePopover({
  anchor,
  deck,
  value,
  error,
  onChange,
  onSource,
  onTabOut,
  onClose,
}: {
  anchor: HTMLElement;
  deck?: SlidesDoc;
  value: SlideFigure;
  error?: string;
  onChange: (next: SlideFigure, coalesceKey?: string) => void;
  onSource?: (source: SourceDocument) => void;
  onTabOut: (back: boolean) => boolean;
  onClose: () => void;
}) {
  return (
    <AnchoredPanel
      anchor={anchor}
      label="Figure options"
      placement="side"
      className="w-[340px] max-w-[calc(100vw-1rem)]"
      onTabOut={onTabOut}
      onClose={onClose}
    >
      <div className="grid gap-3">
        <TextField
          label="Alt text"
          maxLength={240}
          value={value.altText}
          error={error}
          onChange={(e) =>
            onChange({ ...value, altText: singleLine(e.target.value, 240) }, "visual:figure:alt")
          }
        />
        <Figures
          deck={deck}
          value={value}
          hideAltText
          onSource={onSource}
          onChange={(figure) => onChange(figure)}
        />
      </div>
    </AnchoredPanel>
  );
}

export function VisualMobileSheet({
  ref,
  visual,
  deck,
  activeCell,
  activeNode,
  error,
  hasDraft,
  onFocusCell,
  onFocusNode,
  onChange,
  onSource,
  onRevertDraft,
  onRemove,
  onClose,
}: {
  ref?: RefObject<HTMLElement | null>;
  visual: SlideVisual;
  deck?: SlidesDoc;
  activeCell: { row: number; col: number };
  activeNode: number;
  error?: string;
  hasDraft: boolean;
  onFocusCell: (row: number, col: number) => void;
  onFocusNode: (index: number) => void;
  onChange: (next: SlideVisual, coalesceKey?: string) => void;
  onSource?: (source: SourceDocument) => void;
  onRevertDraft: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const titles: Record<SlideVisual["kind"], string> = {
    table: "Edit table",
    chart: "Edit chart",
    diagram: "Edit diagram",
    code: "Edit code",
    maths: "Edit equation",
    figure: "Edit figure",
  };
  return (
    <section
      ref={ref}
      role="region"
      aria-label={titles[visual.kind]}
      data-visual-panel=""
      className="mt-2 grid gap-1.5 rounded-ed-control border border-ed-line bg-ed-surface px-3 py-2 text-sm shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <strong className="text-ed-ink">{titles[visual.kind]}</strong>
        <div className="flex items-center gap-1.5">
          <Button compact variant="ghost" className="text-ed-danger" onClick={onRemove}>
            <Trash2 size={15} />
            Remove visual
          </Button>
          <Button compact variant="secondary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>

      {visual.kind === "table" && (
        <MobileTableEditor
          value={visual}
          activeCell={activeCell}
          onFocusCell={onFocusCell}
          onChange={onChange}
        />
      )}

      {visual.kind === "chart" && (
        <MobileChartEditor
          value={visual}
          activeCell={activeCell}
          onFocusCell={onFocusCell}
          onChange={onChange}
        />
      )}

      {visual.kind === "diagram" && (
        <MobileDiagramEditor
          value={visual}
          activeNode={activeNode}
          onFocusNode={onFocusNode}
          onChange={onChange}
        />
      )}

      {visual.kind === "code" && (
        <TextArea
          label="Code"
          rows={6}
          className="font-mono whitespace-pre-wrap break-all [tab-size:4]"
          spellCheck={false}
          value={visual.block.text}
          hint="Tabs span four spaces."
          onChange={(e) =>
            onChange(
              { ...visual, block: { type: "codeBlock", text: e.target.value } },
              "visual:code",
            )
          }
        />
      )}

      {visual.kind === "maths" && (
        <div className="grid gap-2">
          <TextArea
            label="LaTeX"
            rows={3}
            className="font-mono"
            maxLength={512}
            spellCheck={false}
            value={visual.block.latex}
            hint="Enter the equation without dollar signs."
            onChange={(e) =>
              onChange(
                { ...visual, block: { type: "blockMath", latex: e.target.value } },
                "visual:maths",
              )
            }
          />
          {visual.block.latex.trim() && !error && (
            <div className="overflow-x-auto rounded-ed-control bg-ed-desk p-2 text-center">
              <EquationPreview visual={visual} />
            </div>
          )}
        </div>
      )}

      {visual.kind === "figure" && (
        <div className="grid gap-3">
          <TextField
            label="Alt text"
            maxLength={240}
            value={visual.altText}
            onChange={(e) =>
              onChange({ ...visual, altText: singleLine(e.target.value, 240) }, "visual:figure:alt")
            }
          />
          <Figures
            deck={deck}
            value={visual}
            hideAltText
            onSource={onSource}
            onChange={(fig) => onChange(fig)}
          />
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 text-sm text-ed-danger"
        >
          <span>
            {error}
            {hasDraft && " This edit isn’t saved."}
          </span>
          {hasDraft && (
            <Button compact variant="ghost" onClick={onRevertDraft}>
              <RotateCcw size={14} />
              Revert
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function MobileTableEditor({
  value,
  activeCell,
  onFocusCell,
  onChange,
}: {
  value: SlideTable;
  activeCell: { row: number; col: number };
  onFocusCell: (row: number, col: number) => void;
  onChange: (next: SlideTable, coalesceKey?: string) => void;
}) {
  const rows = [value.header, ...value.rows];
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="overflow-x-auto pb-1">
        <table className="w-full border-separate border-spacing-1">
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>
                    <input
                      className={"ed-input min-w-28 " + (i === 0 ? "bg-ed-desk font-semibold" : "")}
                      aria-label={i ? `Row ${i}, column ${j + 1}` : `Header ${j + 1}`}
                      placeholder={i ? undefined : "Header"}
                      maxLength={80}
                      value={cell}
                      onFocus={() => onFocusCell(i, j)}
                      onChange={(e) =>
                        onChange(
                          updateTableCell(value, i, j, e.target.value),
                          `visual:table:${i}:${j}`,
                        )
                      }
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <TableControls
          value={value}
          activeCell={activeCell}
          onChange={(next) => onChange(next)}
          onSelectCell={(r, c) => onFocusCell(r, c)}
        />
      </div>
    </div>
  );
}

function MobileDiagramEditor({
  value,
  activeNode,
  onFocusNode,
  onChange,
}: {
  value: SlideDiagram;
  activeNode: number;
  onFocusNode: (index: number) => void;
  onChange: (next: SlideDiagram, coalesceKey?: string) => void;
}) {
  const { structure, labels } = value;
  const tree = structure === "hierarchy";
  const root = tree ? diagramRoot(value) : 0;
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="grid grid-cols-[1fr_auto] items-end gap-2">
        <Select
          label="Structure"
          value={structure}
          onChange={(e) => {
            onChange(setDiagramStructure(value, e.target.value as SlideDiagram["structure"]));
            onFocusNode(0);
          }}
        >
          <StructureOptions />
        </Select>
        <Button
          compact
          variant="secondary"
          disabled={!canAddNode(value)}
          onClick={() => {
            const { diagram, nextIndex } = addDiagramNode(value, activeNode);
            onChange(diagram);
            onFocusNode(nextIndex);
          }}
        >
          <Plus size={14} />
          Add label
        </Button>
      </div>
      {labels.map((label, i) => {
        const { position, up, down } = diagramMoves(value, i);
        return (
          <div key={i} className="flex items-center gap-1.5">
            <span className="w-4 text-xs text-ed-ink-3">{i + 1}</span>
            <input
              className="ed-input min-w-0 flex-1"
              aria-label={`Label ${i + 1}`}
              placeholder={tree && i === root ? "Root" : "Label"}
              maxLength={40}
              value={label}
              onFocus={() => onFocusNode(i)}
              onChange={(e) => {
                const nextLabel = singleLine(e.target.value, 40);
                onChange(
                  { ...value, labels: labels.map((l, idx) => (idx === i ? nextLabel : l)) },
                  `visual:diagram:${i}`,
                );
              }}
            />
            <IconButton
              compact
              label={`Move label ${i + 1} up`}
              disabled={!up}
              onClick={() => {
                const { diagram, nextIndex } = reorderDiagram(value, i, position - 1);
                onChange(diagram);
                onFocusNode(nextIndex);
              }}
            >
              <ArrowUp size={15} />
            </IconButton>
            <IconButton
              compact
              label={`Move label ${i + 1} down`}
              disabled={!down}
              onClick={() => {
                const { diagram, nextIndex } = reorderDiagram(value, i, position + 1);
                onChange(diagram);
                onFocusNode(nextIndex);
              }}
            >
              <ArrowDown size={15} />
            </IconButton>
            <IconButton
              compact
              label={`Remove label ${i + 1}`}
              disabled={!canRemoveNode(value)}
              onClick={() => {
                const { diagram, nextIndex } = reorderDiagram(value, i);
                onChange(diagram);
                onFocusNode(nextIndex);
              }}
            >
              <Trash2 size={15} />
            </IconButton>
          </div>
        );
      })}
      {/* Links are the point of a network. The other structures draw their own. */}
      <SheetDetails
        label={tree ? "Parents, links and arrows" : "Links and arrows"}
        open={structure === "network"}
      >
        {value.links.map(({ to }, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-xs text-ed-ink-3">
              {tree ? `${to + 1} ${labels[to]}` : linkName(value, i)}
            </span>
            {tree && (
              <select
                aria-label={`Parent of label ${to + 1}`}
                className="ed-input min-w-0 flex-[2]"
                value={diagramParent(value, to)}
                onChange={(e) => onChange(setDiagramParent(value, to, Number(e.target.value)))}
              >
                {labels.map(
                  (l, j) =>
                    !diagramAncestor(value, to, j) && (
                      <option key={j} value={j}>
                        Parent · {j + 1} {l}
                      </option>
                    ),
                )}
              </select>
            )}
            <LinkLabelInput
              value={value}
              index={i}
              className="min-w-0 flex-[2]"
              onChange={onChange}
            />
            {structure === "network" && <RemoveLink value={value} index={i} onChange={onChange} />}
          </div>
        ))}
        <div className="flex items-center gap-2">
          {structure === "network" && (
            <AddLink
              value={value}
              node={Math.min(activeNode, labels.length - 1)}
              className="min-w-0 flex-1"
              onAdd={onChange}
            />
          )}
          <Arrows value={value} onChange={onChange} />
        </div>
      </SheetDetails>
    </div>
  );
}
