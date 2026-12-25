import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  slideFigures,
  type SlideFigure,
  type SourceDocument,
  type SourceReference,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { IconButton, TextField } from "../../components/studio";
import { SourceFigure } from "../../components/studio/SourceFigure";
import { requestSource } from "../../lib/api/sources";
import { useLibrary, type SlidesDoc } from "../../lib/workspace";

type Choice = { figure: SlideFigure; asset: SourceVisualAsset; name: string; location: string };

export function Figures({
  deck,
  scope,
  value,
  hideAltText,
  onSource,
  onChange,
}: {
  deck?: SlidesDoc;
  scope?: SourceReference[];
  value?: SlideFigure;
  hideAltText?: boolean;
  /** Reports each source as it loads, before its figures can be chosen. */
  onSource?: (source: SourceDocument) => void;
  onChange: (figure: SlideFigure) => void;
}) {
  const { sources } = useLibrary();
  const ids = new Set(
    (deck
      ? [
          ...deck.sourceReferences,
          ...deck.sections.flatMap((s) => [
            ...s.sourceReferences,
            ...s.slides.flatMap((slide) => slide.sourceReferences),
          ]),
        ]
      : (scope ?? [])
    ).map((r) => r.documentId.toLowerCase()),
  );
  const key = JSON.stringify(ids.size ? [...ids] : sources.map((s) => s.id));
  const [choices, setChoices] = useState<Choice[]>();
  const [failed, setFailed] = useState(false);
  const sourceRef = useRef(onSource);
  sourceRef.current = onSource;
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const rows: Choice[] = [];
      for (const id of JSON.parse(key) as string[]) {
        if (controller.signal.aborted) return;
        try {
          const { source } = await requestSource(id, controller.signal);
          if (controller.signal.aborted) return;
          sourceRef.current?.(source);
          for (const { asset, location, citation, reading } of slideFigures(source)) {
            rows.push({
              asset,
              name: source.fileName,
              location,
              figure: {
                kind: "figure",
                assetId: asset.id,
                citation,
                altText: reading.replace(/\s+/g, " ").slice(0, 240),
              },
            });
          }
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        }
      }
      if (!controller.signal.aborted) setChoices(rows);
    }
    void load();
    return () => controller.abort();
  }, [key]);
  const available = choices?.filter(
    ({ figure: { citation } }) =>
      !scope ||
      scope.some(
        (r) =>
          r.documentId.toLowerCase() === citation.documentId.toLowerCase() &&
          (!r.segmentId || r.segmentId.toLowerCase() === citation.segmentId.toLowerCase()),
      ),
  );
  return (
    <div className="grid gap-3">
      {deck && value && !hideAltText && (
        <TextField
          label="Alt text"
          maxLength={240}
          value={value.altText}
          onChange={(e) => onChange({ ...value, altText: e.target.value })}
        />
      )}
      {failed && <p role="alert">Some sources are unavailable.</p>}
      {!available ? (
        <p role="status" className="text-sm text-ed-ink-2">
          Finding source figures…
        </p>
      ) : !available.length ? (
        <p className="text-sm text-ed-ink-2">
          No figures are available from these sources. Choose another visual or use a source with an
          extracted figure.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {available.map(({ figure, asset, name, location }) => (
            <button
              type="button"
              className="grid gap-1 rounded-ed-control border border-ed-line p-2 text-left text-sm aria-pressed:border-ed-accent aria-pressed:ring-1 aria-pressed:ring-ed-accent"
              key={figure.assetId}
              aria-pressed={value?.assetId === figure.assetId}
              onClick={() => onChange(figure)}
            >
              <span className="block h-24 overflow-auto bg-ed-desk">
                <SourceFigure figure={figure} choice={asset} />
              </span>
              <strong className="wrap-anywhere">{name}</strong>
              <span className="text-xs text-ed-ink-2">{location}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Compact non-modal anchored popover panel (`role="region"`, never a modal dialog).
 * Positions itself beside or below the anchor element and stays inside the viewport.
 */
export function AnchoredPanel({
  anchor,
  label,
  placement = "below",
  className = "",
  onClose,
  onTabOut,
  autoFocus = true,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  placement?: "below" | "side";
  className?: string;
  onClose: () => void;
  /** Takes focus past either end of the panel, which sits at the end of the page. */
  onTabOut?: (back: boolean) => boolean;
  autoFocus?: boolean;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    function position() {
      if (!el) return;
      const a = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = el.offsetWidth || 360;
      const h = el.offsetHeight || 280;
      let x: number;
      let y: number;
      if (placement === "side") {
        const rightSpace = vw - a.right - 12;
        const leftSpace = a.left - 12;
        if (rightSpace >= w) {
          x = a.right + 10;
          y = a.top;
        } else if (leftSpace >= w) {
          x = a.left - w - 10;
          y = a.top;
        } else {
          x = a.left;
          y = vh - a.bottom - 10 >= h ? a.bottom + 8 : Math.max(8, a.top - h - 8);
        }
      } else {
        x = a.left;
        const below = vh - a.bottom - 10;
        const above = a.top - 10;
        y = below < h && above > below ? a.top - h - 8 : a.bottom + 8;
      }
      el.style.left = Math.max(8, Math.min(x, vw - w - 8)) + "px";
      el.style.top = Math.max(8, Math.min(y, vh - h - 8)) + "px";
    }
    position();
    if (autoFocus) {
      const first = el.querySelector<HTMLElement>(
        "input:enabled,textarea:enabled,select:enabled,button:enabled",
      );
      (first ?? el).focus({ preventScroll: true });
    }
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(position) : undefined;
    observer?.observe(el);
    observer?.observe(anchor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchor, placement, autoFocus]);

  useEffect(() => {
    function outside(e: PointerEvent) {
      if (
        e.target instanceof Node &&
        !panel.current?.contains(e.target) &&
        !anchor.contains(e.target) &&
        !(e.target instanceof Element && e.target.closest("[data-visual-toolbar]"))
      ) {
        closeRef.current();
      }
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor]);

  return createPortal(
    <div
      ref={panel}
      role="region"
      aria-label={label}
      data-visual-panel=""
      tabIndex={-1}
      className={"ed-root ed-floating max-h-[min(70dvh,460px)] overflow-y-auto p-3.5 " + className}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          onClose();
        } else if (e.key === "Tab" && onTabOut) {
          const controls = Array.from(
            e.currentTarget.querySelectorAll("input:enabled,button:enabled"),
          );
          if (e.target === controls.at(e.shiftKey ? 0 : -1) && onTabOut(e.shiftKey))
            e.preventDefault();
        }
      }}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-ed-ink">{label}</span>
        <IconButton compact label={`Close ${label.toLowerCase()}`} onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      {children}
    </div>,
    document.body,
  );
}
