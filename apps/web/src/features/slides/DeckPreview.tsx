import type { SlideDeck } from "@paperforge/shared";
import { ChevronLeft, ChevronRight, Layers3, MonitorPlay } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { SlidePreview } from "./SlidePreview";

export function DeckPreview({ deck }: { deck: SlideDeck }) {
  const previewHeadingId = useId();
  const notesHeadingId = useId();
  const outlineHeadingId = useId();
  const slides = deck.sections.flatMap((section) => section.slides);
  const [selectedSlideId, setSelectedSlideId] = useState(slides[0]?.id);
  const selectedIndex = slides.findIndex((slide) => slide.id === selectedSlideId);
  const selectedSlide = slides[selectedIndex];
  const previousSlide = slides[selectedIndex - 1];
  const nextSlide = slides[selectedIndex + 1];
  if (!selectedSlide) return null;

  return (
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-4">
        <Card>
          <section aria-labelledby={previewHeadingId}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-4 sm:px-5">
              <h2 id={previewHeadingId} className="flex items-center gap-2 text-sm font-semibold">
                <MonitorPlay aria-hidden="true" className="size-4 text-pf-primary" />
                Presentation preview
              </h2>
              <p role="status" aria-atomic="true" className="text-sm text-pf-muted tabular-nums">
                Slide {selectedIndex + 1} of {slides.length}
                <span className="sr-only">. {selectedSlide.title}</span>
              </p>
            </div>

            <div className="border-y border-pf-border bg-slate-100 p-2.5 sm:p-5">
              <SlidePreview slide={selectedSlide} theme={deck.theme} />
            </div>

            <div className="flex justify-between gap-3 px-4 py-3 sm:px-5">
              <Button
                variant="secondary"
                size="sm"
                disabled={!previousSlide}
                onClick={() => setSelectedSlideId(previousSlide?.id)}
              >
                <ChevronLeft aria-hidden="true" className="size-4" />
                Previous
              </Button>
              <Button
                size="sm"
                disabled={!nextSlide}
                onClick={() => setSelectedSlideId(nextSlide?.id)}
              >
                Next
                <ChevronRight aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </section>
        </Card>

        <Card className="px-4 py-3.5 sm:px-5">
          <section aria-labelledby={notesHeadingId}>
            <h2 id={notesHeadingId} className="text-sm font-semibold">
              Speaker notes
            </h2>
            <p className="mt-1.5 text-sm leading-6 wrap-anywhere whitespace-pre-wrap text-slate-600">
              {selectedSlide.speakerNotes ?? "This slide has no speaker notes."}
            </p>
          </section>
        </Card>
      </div>

      <Card>
        <nav aria-labelledby={outlineHeadingId}>
          <div className="border-b border-pf-border px-4 py-4">
            <h2 id={outlineHeadingId} className="flex items-center gap-2 text-sm font-semibold">
              <Layers3 aria-hidden="true" className="size-4 text-pf-primary" />
              Deck contents
            </h2>
            <p className="mt-1 text-xs leading-5 wrap-anywhere text-pf-muted">{deck.title}</p>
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
                        onClick={() => setSelectedSlideId(slide.id)}
                        className="w-full rounded-md border-s-2 border-transparent px-2 py-2 text-start text-sm leading-5 wrap-anywhere text-pf-text hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-pf-primary aria-[current=true]:border-pf-primary aria-[current=true]:bg-pf-primary-soft aria-[current=true]:font-semibold aria-[current=true]:text-pf-primary-hover"
                      >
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
    </div>
  );
}
