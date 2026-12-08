import {
  replaceSlide,
  type Slide,
  type SlideDeck,
  type SlideReplacementResult,
  type SlideSectionReplacementResult,
} from "@paperforge/shared";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Layers3,
  MonitorPlay,
  Pencil,
  RefreshCw,
  Save,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { regenerateSampleSection, regenerateSampleSlide } from "./slide-revisions";
import type { SlideTextSize } from "./slide-themes";
import { SlideDesignPanel } from "./SlideDesignPanel";
import { SlideEditor } from "./SlideEditor";
import { SlidePreview } from "./SlidePreview";

export function DeckPreview({
  deck,
  onDeckChange,
  onSaveDeck,
  saving = false,
  download,
}: {
  deck: SlideDeck;
  onDeckChange: (deck: SlideDeck) => void;
  onSaveDeck?: (deck: SlideDeck) => void;
  saving?: boolean;
  download?: { start: () => void; inProgress: boolean; needsSave: boolean };
}) {
  const previewHeadingId = useId();
  const notesHeadingId = useId();
  const outlineHeadingId = useId();
  const exportHintId = useId();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const slides = deck.sections.flatMap((section) =>
    section.slides.map((slide) => ({ section, slide })),
  );
  const [selectedSlideId, setSelectedSlideId] = useState(slides[0]?.slide.id);
  const [editing, setEditing] = useState(false);
  const [textSize, setTextSize] = useState<SlideTextSize>("standard");
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const selectedIndex = slides.findIndex(({ slide }) => slide.id === selectedSlideId);
  const selected = slides[selectedIndex];
  if (!selected) return null;
  const { slide: selectedSlide, section: selectedSection } = selected;
  const previousSlide = slides[selectedIndex - 1]?.slide;
  const nextSlide = slides[selectedIndex + 1]?.slide;

  function selectSlide(id: string | undefined) {
    setSelectedSlideId(id);
    setNotice(undefined);
  }

  function closeEditor() {
    setEditing(false);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  }

  function saveSlide(replacement: Slide) {
    const result = replaceSlide(deck, replacement.id, replacement);
    if (!result.ok) return result.issues[0]?.message ?? "This slide could not be saved.";
    onDeckChange(result.deck);
    setNotice({
      message: onSaveDeck ? "Slide updated. Save the deck to keep this edit." : "Slide updated.",
    });
    closeEditor();
  }

  function applyRegeneration(
    result: SlideReplacementResult | SlideSectionReplacementResult,
    message: string,
  ) {
    if (!result.ok) {
      setNotice({ message: "Regeneration failed. Your deck is unchanged.", error: true });
      return;
    }
    onDeckChange(result.deck);
    setNotice({ message });
  }

  return (
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-4">
        <Card className="space-y-2.5 px-4 py-3 sm:px-5">
          <div role="group" aria-label="Slide and section actions" className="flex flex-wrap gap-2">
            <Button
              ref={editButtonRef}
              variant="secondary"
              size="sm"
              disabled={editing || saving}
              onClick={() => {
                setNotice(undefined);
                setEditing(true);
              }}
            >
              <Pencil aria-hidden="true" className="size-4" />
              Edit slide
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={editing || saving}
              onClick={() =>
                applyRegeneration(
                  regenerateSampleSlide(deck, selectedSlide),
                  "Simulated regeneration updated the selected slide.",
                )
              }
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              Regenerate slide
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={editing || saving}
              onClick={() =>
                applyRegeneration(
                  regenerateSampleSection(deck, selectedSection),
                  `Simulated regeneration updated all ${selectedSection.slides.length} slides in ${selectedSection.title}.`,
                )
              }
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              Regenerate section
            </Button>
            {onSaveDeck && (
              <Button size="sm" disabled={editing || saving} onClick={() => onSaveDeck(deck)}>
                <Save aria-hidden="true" className="size-4" />
                {saving ? "Saving deck…" : "Save deck"}
              </Button>
            )}
            {download && (
              <Button
                variant="secondary"
                size="sm"
                disabled={editing || saving || download.needsSave || download.inProgress}
                aria-describedby={download.needsSave ? exportHintId : undefined}
                onClick={download.start}
              >
                <Download aria-hidden="true" className="size-4" />
                {download.inProgress ? "Preparing PPTX…" : "Download PPTX"}
              </Button>
            )}
          </div>
          {download?.needsSave && (
            <p id={exportHintId} className="text-xs text-pf-muted">
              Save your changes before downloading the PPTX.
            </p>
          )}
          <p className="text-xs wrap-anywhere text-pf-muted">
            Section · {selectedSection.title} · Simulated regeneration
          </p>
          {notice && (
            <p
              role={notice.error ? "alert" : "status"}
              className={notice.error ? "text-sm text-pf-error" : "text-sm text-pf-success"}
            >
              {notice.message}
            </p>
          )}
        </Card>
        {editing && <SlideEditor slide={selectedSlide} onSave={saveSlide} onCancel={closeEditor} />}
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

            <SlideDesignPanel
              theme={deck.theme}
              onThemeChange={(theme) => {
                onDeckChange({ ...deck, theme });
                setNotice(undefined);
              }}
              textSize={textSize}
              onTextSizeChange={setTextSize}
              locked={editing || saving}
            />
            <div className="border-y border-pf-border bg-slate-100 p-2.5 sm:p-5">
              <SlidePreview slide={selectedSlide} theme={deck.theme} textSize={textSize} />
            </div>

            <div className="flex justify-between gap-3 px-4 py-3 sm:px-5">
              <Button
                variant="secondary"
                size="sm"
                disabled={editing || !previousSlide}
                onClick={() => selectSlide(previousSlide?.id)}
              >
                <ChevronLeft aria-hidden="true" className="size-4" />
                Previous
              </Button>
              <Button
                size="sm"
                disabled={editing || !nextSlide}
                onClick={() => selectSlide(nextSlide?.id)}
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
                        disabled={editing}
                        onClick={() => selectSlide(slide.id)}
                        className="w-full rounded-md border-s-2 border-transparent px-2 py-2 text-start text-sm leading-5 wrap-anywhere text-pf-text hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-pf-primary disabled:cursor-not-allowed disabled:opacity-60 aria-[current=true]:border-pf-primary aria-[current=true]:bg-pf-primary-soft aria-[current=true]:font-semibold aria-[current=true]:text-pf-primary-hover"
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
