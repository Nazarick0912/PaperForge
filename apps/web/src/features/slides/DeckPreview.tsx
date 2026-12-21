import {
  SlideDeckSchema,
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
  MonitorPlay,
  Pencil,
  RefreshCw,
  Save,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { CustomizeSlides } from "./CustomizeSlides";
import { ReviewOutline } from "./ReviewOutline";
import { DeckContents } from "./DeckContents";
import { regenerateSampleSection, regenerateSampleSlide } from "./slide-revisions";
import type { SlideTextSize } from "./slide-themes";
import { SlideDesignPanel } from "./SlideDesignPanel";
import { SlideEditor } from "./SlideEditor";
import { SlidePreview } from "./SlidePreview";

export function DeckPreview({
  deck,
  onDeckChange,
  onStructureChange,
  onSaveDeck,
  saving = false,
  download,
}: {
  deck: SlideDeck;
  onDeckChange: (deck: SlideDeck) => void;
  onStructureChange?: (deck: SlideDeck) => string | undefined;
  onSaveDeck?: (deck: SlideDeck) => void;
  saving?: boolean;
  download?: { start: () => void; inProgress: boolean; needsSave: boolean };
}) {
  const previewHeadingId = useId();
  const notesHeadingId = useId();
  const exportHintId = useId();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const slides = deck.sections.flatMap((section) =>
    section.slides.map((slide) => ({ section, slide })),
  );
  const [selectedSlideId, setSelectedSlideId] = useState(slides[0]?.slide.id);
  const [editor, setEditor] = useState<
    { kind: "edit" } | { kind: "new"; slide: Slide; titleHint?: string }
  >();
  const [customizing, setCustomizing] = useState(false);
  const mock = deck.title.startsWith("[Deterministic mock] ");
  const [revising, setRevising] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const editing = editor !== undefined || customizing || reviewing;
  const sourced =
    deck.sourceReferences.length > 0 ||
    slides.some(({ slide }) => slide.sourceReferences.length > 0);
  const [textSize, setTextSize] = useState<SlideTextSize>("standard");
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const selectedIndex = slides.findIndex(({ slide }) => slide.id === selectedSlideId);
  const selected = slides[selectedIndex];
  if (!selected) return null;
  const { slide: selectedSlide, section: selectedSection } = selected;
  const sectionIndex = selectedSection.slides.findIndex(({ id }) => id === selectedSlide.id);
  const previousSlide = slides[selectedIndex - 1]?.slide;
  const nextSlide = slides[selectedIndex + 1]?.slide;

  function selectSlide(id: string | undefined) {
    setSelectedSlideId(id);
    setNotice(undefined);
  }

  function changeSelectedSection(slides: Slide[]) {
    const candidate = SlideDeckSchema.safeParse({
      ...deck,
      sections: deck.sections.map((section) =>
        section.id === selectedSection.id ? { ...section, slides } : section,
      ),
    });
    if (!candidate.success) {
      return candidate.error.issues[0]?.message ?? "Could not update the deck.";
    }
    if (onStructureChange) return onStructureChange(candidate.data);
    onDeckChange(candidate.data);
    return undefined;
  }

  function updateOrder(orderedSlides: Slide[], selectedId: string, message: string) {
    if (editing || saving) return false;
    const error = changeSelectedSection(orderedSlides);
    if (error) {
      setNotice({ message: error, error: true });
      return false;
    }
    setSelectedSlideId(selectedId);
    setNotice({ message: onSaveDeck ? `${message} Save the deck to keep your changes.` : message });
    return true;
  }

  function withInsertedSlide(slide: Slide) {
    const ordered = [...selectedSection.slides];
    ordered.splice(sectionIndex + 1, 0, slide);
    return ordered;
  }

  function duplicateSlide() {
    const copy = {
      ...selectedSlide,
      id: crypto.randomUUID(),
      title: `${selectedSlide.title} (copy)`,
      outlineSlideId: undefined,
    };
    updateOrder(withInsertedSlide(copy), copy.id, "Slide duplicated.");
  }

  function moveSlide(delta: -1 | 1) {
    const ordered = [...selectedSection.slides];
    const destination = sectionIndex + delta;
    const other = ordered[destination];
    if (!other) return;
    ordered[sectionIndex] = other;
    ordered[destination] = selectedSlide;
    updateOrder(ordered, selectedSlide.id, "Slide moved.");
  }

  function closeEditor() {
    setEditor(undefined);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  }

  function saveNewSlide(slide: Slide) {
    const error = changeSelectedSection(withInsertedSlide(slide));
    if (error) return error;
    setSelectedSlideId(slide.id);
    setNotice({
      message: onSaveDeck ? "Slide added. Save the deck to keep this edit." : "Slide added.",
    });
    closeEditor();
  }

  function saveSlide(replacement: Slide) {
    if (replacement.layout === selectedSlide.layout) {
      const result = replaceSlide(deck, replacement.id, replacement);
      if (!result.ok) return result.issues[0]?.message ?? "This slide could not be saved.";
      onDeckChange(result.deck);
    } else {
      const nextSlides = selectedSection.slides.map((slide) =>
        slide.id === replacement.id ? replacement : slide,
      );
      const error = changeSelectedSection(nextSlides);
      if (error) return error;
    }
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
                setEditor({ kind: "edit" });
              }}
            >
              <Pencil aria-hidden="true" className="size-4" />
              Edit slide
            </Button>
            {sourced && download && (
              <Button
                size="sm"
                variant="secondary"
                disabled={editing || saving}
                onClick={() => {
                  setNotice(undefined);
                  setReviewing(true);
                }}
              >
                Review outline
              </Button>
            )}
            {mock && (
              <span className="text-sm font-medium text-pf-primary">Mock deck · No live AI</span>
            )}
            {sourced ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={editing || saving}
                onClick={() => {
                  setNotice(undefined);
                  setCustomizing(true);
                }}
              >
                <RefreshCw aria-hidden="true" className="size-4" />
                {mock ? "Customize mock slides" : "Customize with AI"}
              </Button>
            ) : (
              <>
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
              </>
            )}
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
          {reviewing && (
            <ReviewOutline
              deck={deck}
              onClose={() => setReviewing(false)}
              onApply={(updated) => {
                onDeckChange(updated);
                setReviewing(false);
                setNotice({ message: "Titles updated. Save the deck to keep your changes." });
              }}
            />
          )}
          {customizing && (
            <CustomizeSlides
              mock={mock}
              deck={deck}
              index={selectedIndex}
              busy={revising}
              setBusy={setRevising}
              onClose={() => setCustomizing(false)}
              onApply={(updated) => {
                const error = onStructureChange?.(updated);
                if (error) throw new Error(error);
                if (!onStructureChange) onDeckChange(updated);
                setCustomizing(false);
                setNotice({
                  message:
                    "Selected slides regenerated. Review and save the deck to keep your changes.",
                });
              }}
            />
          )}
          {download?.needsSave && (
            <p id={exportHintId} className="text-xs text-pf-muted">
              Save your changes before downloading the PPTX.
            </p>
          )}
          <p className="text-xs wrap-anywhere text-pf-muted">
            Section · {selectedSection.title}
            {!sourced && " · Simulated regeneration"}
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
        {editor && (
          <SlideEditor
            slide={editor.kind === "new" ? editor.slide : selectedSlide}
            creating={editor.kind === "new"}
            titleHint={editor.kind === "new" ? editor.titleHint : undefined}
            onSave={editor.kind === "new" ? saveNewSlide : saveSlide}
            onCancel={closeEditor}
          />
        )}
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
              <SlidePreview
                key={selectedSlide.id}
                slide={selectedSlide}
                theme={deck.theme}
                textSize={textSize}
              />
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

      <DeckContents
        deck={deck}
        selectedSlide={selectedSlide}
        canMoveUp={sectionIndex > 0}
        canMoveDown={sectionIndex + 1 < selectedSection.slides.length}
        locked={editing || saving}
        onSelect={selectSlide}
        onCreate={(slide, titleHint) => {
          setNotice(undefined);
          setEditor({ kind: "new", slide, titleHint });
        }}
        onDuplicate={duplicateSlide}
        onMove={moveSlide}
      />
    </div>
  );
}
