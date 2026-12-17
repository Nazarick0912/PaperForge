import type { Slide, SlideDeck } from "@paperforge/shared";
import { ArrowDown, ArrowUp, Copy, Layers3, Plus } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { slidePresets } from "./slide-presets";

export function DeckContents({
  deck,
  selectedSlide,
  canMoveUp,
  canMoveDown,
  locked,
  onSelect,
  onCreate,
  onDuplicate,
  onMove,
}: {
  deck: SlideDeck;
  selectedSlide: Slide;
  canMoveUp: boolean;
  canMoveDown: boolean;
  locked: boolean;
  onSelect: (id: string) => void;
  onCreate: (slide: Slide, titleHint?: string) => void;
  onDuplicate: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const headingId = useId();
  const presetsId = useId();
  const [choosing, setChoosing] = useState(false);
  const positions = new Map(
    deck.sections.flatMap((section) => section.slides).map((slide, index) => [slide.id, index + 1]),
  );
  const slideCount = positions.size;

  return (
    <Card>
      <nav aria-labelledby={headingId}>
        <div className="space-y-3 border-b border-pf-border px-4 py-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 id={headingId} className="flex items-center gap-2 text-sm font-semibold">
                <Layers3 aria-hidden="true" className="size-4 text-pf-primary" />
                Deck contents
              </h2>
              <span className="shrink-0 text-xs text-pf-muted">
                {slideCount} {slideCount === 1 ? "slide" : "slides"}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 wrap-anywhere text-pf-muted">
              {deck.sourceReferences.length > 0 && "Outline · "}
              {deck.title}
            </p>
          </div>

          <div
            role="group"
            aria-label="Organize selected slide"
            className="flex flex-wrap items-center gap-1"
          >
            <Button
              size="sm"
              disabled={locked}
              aria-expanded={choosing}
              aria-controls={presetsId}
              onClick={() => setChoosing(!choosing)}
            >
              <Plus aria-hidden="true" className="size-4" />
              Add slide
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              disabled={locked}
              onClick={onDuplicate}
              aria-label="Duplicate slide"
              title="Duplicate slide"
            >
              <Copy aria-hidden="true" className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              disabled={locked || !canMoveUp}
              onClick={() => onMove(-1)}
              aria-label="Move slide up"
              title="Move slide up in section"
            >
              <ArrowUp aria-hidden="true" className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              disabled={locked || !canMoveDown}
              onClick={() => onMove(1)}
              aria-label="Move slide down"
              title="Move slide down in section"
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </Button>
          </div>

          <div id={presetsId} hidden={!choosing} role="group" aria-label="Slide presets">
            <p className="mb-2 text-xs leading-5 wrap-anywhere text-pf-muted">
              Insert after <strong>{selectedSlide.title}</strong>
            </p>
            <div className="grid gap-1.5">
              {slidePresets.map(({ label, icon: Icon, titleHint, create }) => (
                <Button
                  key={label}
                  size="sm"
                  variant="secondary"
                  disabled={locked}
                  className="justify-start text-left"
                  onClick={() => {
                    setChoosing(false);
                    onCreate(create(), titleHint);
                  }}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-pf-primary" />
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </div>

        <div className="divide-y divide-pf-border">
          {deck.sections.map((section) => (
            <div key={section.id} className="px-2 py-3">
              <h3 className="px-2 pb-1.5 text-xs font-semibold wrap-anywhere text-slate-600">
                {section.title}
              </h3>
              <ul className="space-y-0.5">
                {section.slides.map((slide) => (
                  <li key={slide.id}>
                    <button
                      type="button"
                      aria-current={selectedSlide.id === slide.id ? "true" : undefined}
                      disabled={locked}
                      onClick={() => onSelect(slide.id)}
                      className="w-full rounded-md border-s-2 border-transparent px-2 py-2 text-start text-sm leading-5 wrap-anywhere text-pf-text hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pf-primary disabled:cursor-not-allowed disabled:opacity-60 aria-[current=true]:border-pf-primary aria-[current=true]:bg-pf-primary-soft aria-[current=true]:font-semibold aria-[current=true]:text-pf-primary-hover"
                    >
                      <span aria-hidden="true" className="mr-2 text-xs tabular-nums text-pf-muted">
                        {positions.get(slide.id)}
                      </span>
                      {slide.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </nav>
    </Card>
  );
}
