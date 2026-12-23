import { Component, createRef, useEffect, useState, type ReactNode } from "react";
import { Check, WandSparkles } from "lucide-react";
import { Button, SegmentedControl } from "./Controls";
import { Popover } from "./Overlays";

export type ReviewView = "suggested" | "original";

type SurfaceProps = {
  phase: "rest" | "writing" | "review" | "error";
  view: ReviewView;
  original?: ReactNode;
  children: ReactNode;
  wash?: boolean;
  tone?: "light" | "dark";
};

export function ReviewSurface({ phase, view, original, children, wash, tone }: SurfaceProps) {
  const writing = phase === "writing";
  const comparing = phase === "review" && view === "original";
  return (
    <div
      className={"ed-review-surface" + (writing ? " ed-writing" : "")}
      data-phase={phase}
      data-view={view}
      data-wash={wash}
      data-tone={tone}
      inert={writing}
      aria-busy={writing}
    >
      <div className="ed-review-layer" inert={comparing} aria-hidden={comparing}>
        {children}
      </div>
      {phase === "review" && (
        <div className="ed-review-layer ed-original" inert={!comparing} aria-hidden={!comparing}>
          {original}
        </div>
      )}
    </div>
  );
}

type StripProps = {
  meta?: string;
  metaLabel?: string;
  onMeta?: () => void;
  pill: ReactNode;
  visible: boolean;
};

// Mount the strip and surface as siblings so focus and hover stay scoped to one item.
export function ItemStrip({ meta, metaLabel, onMeta, pill, visible }: StripProps) {
  return (
    <div className="ed-item-strip flex print:hidden" data-visible={visible}>
      {meta &&
        (onMeta ? (
          <button
            type="button"
            className="ed-item-meta"
            aria-label={metaLabel}
            title={meta}
            onClick={onMeta}
          >
            {meta}
          </button>
        ) : (
          <Popover
            label={metaLabel ?? "Question labels"}
            trigger={
              <button type="button" className="ed-item-meta" title={meta}>
                {meta}
              </button>
            }
          >
            {meta}
          </Popover>
        ))}
      {pill}
    </div>
  );
}

function Clock({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span aria-hidden="true" className="text-ed-ink-3">
      {Math.max(0, Math.floor((now - startedAt) / 1000))}s
    </span>
  );
}

type PillProps =
  | { phase: "rest"; trigger: ReactNode }
  | { phase: "writing"; startedAt: number; onCancel: () => void }
  | {
      phase: "review";
      view: ReviewView;
      onView: (view: ReviewView) => void;
      onRevert: () => void;
      onKeep: () => void;
      keepDisabled?: boolean;
    }
  | { phase: "error"; message: string; onRetry?: () => void; onDismiss: () => void };

function actions(props: PillProps) {
  switch (props.phase) {
    case "rest":
      return props.trigger;
    case "writing":
      return (
        <>
          <span className="flex items-center gap-1.5 border-r border-ed-line px-2">
            <WandSparkles size={15} className="text-ed-accent" />
            Rewriting… <Clock startedAt={props.startedAt} />
          </span>
          <Button variant="ghost" onClick={props.onCancel}>
            Cancel
          </Button>
        </>
      );
    case "review":
      return (
        <>
          <SegmentedControl<ReviewView>
            label="Compare"
            value={props.view}
            onChange={props.onView}
            options={[
              { value: "suggested", label: "Suggested" },
              { value: "original", label: "Original" },
            ]}
          />
          <Button variant="ghost" onClick={props.onRevert}>
            Revert
          </Button>
          <Button variant="primary" disabled={props.keepDisabled} onClick={props.onKeep}>
            <Check />
            Keep
          </Button>
        </>
      );
    case "error":
      return (
        <>
          <Popover
            label="Rewrite error"
            className="w-72 wrap-anywhere"
            trigger={
              <Button variant="ghost" className="text-ed-danger underline">
                Couldn't rewrite
              </Button>
            }
          >
            {props.message}
          </Popover>
          {props.onRetry && (
            <Button variant="ghost" onClick={props.onRetry}>
              Try again
            </Button>
          )}
          <Button variant="ghost" onClick={props.onDismiss}>
            Dismiss
          </Button>
        </>
      );
  }
}

const announcement = {
  rest: "Ready to rewrite",
  writing: "Rewriting…",
  review: "Suggestion ready to review",
  error: "Couldn't rewrite",
};

function revealStrip(strip: HTMLElement) {
  for (
    let sheet = strip.parentElement;
    sheet && sheet !== document.body;
    sheet = sheet.parentElement
  ) {
    if (!["auto", "scroll"].includes(getComputedStyle(sheet).overflowY)) continue;
    const bounds = sheet.getBoundingClientRect();
    const item = strip.getBoundingClientRect();
    if (item.bottom > bounds.bottom) sheet.scrollTop += Math.ceil(item.bottom - bounds.bottom);
    else if (item.top < bounds.top) sheet.scrollTop -= Math.ceil(bounds.top - item.top);
    return;
  }
}

export class ItemPill extends Component<PillProps> {
  private pill = createRef<HTMLDivElement>();

  // Read focus before React removes the old buttons or marks the editor inert.
  override getSnapshotBeforeUpdate(previous: PillProps) {
    const pill = this.pill.current;
    if (!pill || previous.phase === this.props.phase) return false;
    const active = document.activeElement;
    if (pill.contains(active)) return true;
    const item = pill.closest(".ed-item-strip")?.parentElement;
    return (
      this.props.phase === "writing" &&
      !!item?.querySelector(":scope > .ed-review-surface")?.contains(active)
    );
  }

  override componentDidUpdate(previous: PillProps, _state: unknown, moveFocus: boolean) {
    if (!moveFocus) return;
    const selector =
      this.props.phase === "review" ? '[role="radio"][aria-checked="true"]' : "button";
    this.pill.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    if (previous.phase === "review" && this.props.phase === "rest") {
      const strip = this.pill.current?.closest<HTMLElement>(".ed-item-strip");
      if (strip) revealStrip(strip);
    }
  }

  override render() {
    return (
      <div className="ed-item-pill" data-phase={this.props.phase} ref={this.pill}>
        <span className="sr-only" role="status">
          {announcement[this.props.phase]}
        </span>
        {actions(this.props)}
      </div>
    );
  }
}
