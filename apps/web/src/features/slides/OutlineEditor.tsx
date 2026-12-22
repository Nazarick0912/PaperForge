import {
  SlideLayoutKindSchema,
  SlideOutlineSchema,
  type SlideLayoutKind,
  type SlideOutline,
  type SlideOutlineSection,
  type SlideOutlineSlide,
  type SlideThemeId,
} from "@paperforge/shared";
import { ArrowLeft, MonitorPlay, Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import type { SlideAiMode } from "../../lib/api/slides";
import { SlideThemePicker } from "./SlideThemePicker";

const layoutLabels: Record<SlideLayoutKind, string> = {
  title: "Title",
  sectionDivider: "Section divider",
  titleAndContent: "Title and content",
  twoColumn: "Two columns",
};

const fieldClass = "block space-y-1.5 text-sm font-medium";
const controlClass =
  "block w-full rounded-lg border border-pf-border bg-pf-surface px-3 py-2 text-sm text-pf-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary";

function newSlide(): SlideOutlineSlide {
  return {
    id: crypto.randomUUID(),
    title: "New slide",
    layout: "titleAndContent",
    sourceReferences: [],
  };
}

interface OutlineEditorProps {
  outline: SlideOutline;
  theme: SlideThemeId;
  onChange: (outline: SlideOutline) => void;
  onThemeChange: (theme: SlideThemeId) => void;
  onBack: () => void;
  onConfirm: (outline: SlideOutline) => void;
  onEnhanceWording?: (sectionId: string, slide: SlideOutlineSlide) => void;
  aiMode?: SlideAiMode | null;
}

export function OutlineEditor({
  outline,
  theme,
  onChange,
  onThemeChange,
  onBack,
  onConfirm,
  onEnhanceWording,
  aiMode,
}: OutlineEditorProps) {
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const slideCount = outline.sections.reduce((count, section) => count + section.slides.length, 0);

  function updateSection(
    id: string,
    update: (section: SlideOutlineSection) => SlideOutlineSection,
  ) {
    onChange({
      ...outline,
      sections: outline.sections.map((section) => (section.id === id ? update(section) : section)),
    });
  }

  function updateSlide(sectionId: string, slideId: string, changes: Partial<SlideOutlineSlide>) {
    updateSection(sectionId, (section) => ({
      ...section,
      slides: section.slides.map((slide) =>
        slide.id === slideId ? { ...slide, ...changes } : slide,
      ),
    }));
  }

  function confirmOutline() {
    setAttempted(true);
    const result = SlideOutlineSchema.safeParse({
      ...outline,
      title: outline.title.trim(),
      sections: outline.sections.map((section) => ({
        ...section,
        title: section.title.trim(),
        slides: section.slides.map((slide) => ({
          ...slide,
          title: slide.title.trim(),
          summary: slide.summary?.trim() || undefined,
        })),
      })),
    });

    if (!result.success) {
      setError(
        "Give the outline, every section, and every planned slide a title before continuing.",
      );
      return;
    }

    setError("");
    onConfirm(result.data);
  }

  function addSlide(sectionId: string) {
    const slide = newSlide();
    updateSection(sectionId, (section) => ({ ...section, slides: [...section.slides, slide] }));
    requestAnimationFrame(() => document.getElementById(`planned-title-${slide.id}`)?.focus());
  }

  function addSection() {
    const section = {
      id: crypto.randomUUID(),
      title: "New section",
      sourceReferences: [],
      slides: [newSlide()],
    };
    onChange({ ...outline, sections: [...outline.sections, section] });
    requestAnimationFrame(() => document.getElementById(`section-title-${section.id}`)?.focus());
  }

  return (
    <div className="space-y-4">
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 space-y-4">
          <Card className="space-y-3 p-4 sm:p-5">
            <label className={fieldClass}>
              <span>Outline title</span>
              <Input
                required
                value={outline.title}
                hasError={attempted && !outline.title.trim()}
                onChange={(event) => onChange({ ...outline, title: event.currentTarget.value })}
              />
            </label>
            {outline.intendedAudience && (
              <p className="text-sm text-pf-muted wrap-anywhere">
                Audience · {outline.intendedAudience}
              </p>
            )}
            <p role="status" className="text-sm text-pf-muted">
              {outline.sections.length} {outline.sections.length === 1 ? "section" : "sections"} ·{" "}
              {slideCount} {slideCount === 1 ? "planned slide" : "planned slides"}
            </p>
            {onEnhanceWording && (
              <p id="slide-wording-consent" className="text-sm text-pf-muted">
                Enhancing wording sends that slide’s summary and a short excerpt of its cited text
                to{" "}
                {aiMode === "openai-compatible"
                  ? "your configured AI server"
                  : "an external AI service"}
                . Review the revised text before confirming the outline.
                {aiMode === "free-tier" &&
                  " The provider may use submissions to improve its services."}
              </p>
            )}
          </Card>

          {outline.sections.map((section, sectionIndex) => (
            <Card key={section.id} className="p-4 sm:p-5">
              <fieldset className="min-w-0 space-y-3">
                <legend className="mb-2 font-semibold">Section {sectionIndex + 1}</legend>
                <div className="flex flex-wrap items-end gap-2">
                  <label className={`${fieldClass} min-w-44 flex-1`}>
                    <span>Section title</span>
                    <Input
                      id={`section-title-${section.id}`}
                      required
                      value={section.title}
                      hasError={attempted && !section.title.trim()}
                      onChange={(event) => {
                        const title = event.currentTarget.value;
                        updateSection(section.id, (current) => ({ ...current, title }));
                      }}
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={outline.sections.length === 1}
                    aria-label={`Remove section ${sectionIndex + 1}`}
                    onClick={() =>
                      onChange({
                        ...outline,
                        sections: outline.sections.filter(({ id }) => id !== section.id),
                      })
                    }
                  >
                    Remove section
                  </Button>
                </div>
                {section.learningObjectives && (
                  <ul className="list-disc space-y-1 ps-5 text-sm wrap-anywhere text-pf-muted">
                    {section.learningObjectives.map((objective, index) => (
                      <li key={index}>{objective}</li>
                    ))}
                  </ul>
                )}

                {section.slides.map((slide, slideIndex) => (
                  <fieldset
                    key={slide.id}
                    className="min-w-0 space-y-3 rounded-lg border border-pf-border bg-pf-bg px-3 pt-1 pb-3 sm:px-4"
                  >
                    <legend className="px-1 text-xs font-semibold text-pf-muted">
                      Slide {slideIndex + 1}
                    </legend>
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
                      <label className={fieldClass}>
                        <span>Slide title</span>
                        <Input
                          id={`planned-title-${slide.id}`}
                          required
                          value={slide.title}
                          hasError={attempted && !slide.title.trim()}
                          onChange={(event) =>
                            updateSlide(section.id, slide.id, { title: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className={fieldClass}>
                        <span>Layout</span>
                        <select
                          className={controlClass}
                          value={slide.layout ?? "titleAndContent"}
                          onChange={(event) =>
                            updateSlide(section.id, slide.id, {
                              layout: SlideLayoutKindSchema.parse(event.currentTarget.value),
                            })
                          }
                        >
                          {SlideLayoutKindSchema.options.map((layout) => (
                            <option key={layout} value={layout}>
                              {layoutLabels[layout]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label className={fieldClass}>
                      <span>Summary</span>
                      <textarea
                        className={controlClass}
                        value={slide.summary ?? ""}
                        rows={2}
                        title="For slides from a PDF, put each point on its own line."
                        onChange={(event) =>
                          updateSlide(section.id, slide.id, { summary: event.currentTarget.value })
                        }
                      />
                    </label>
                    {onEnhanceWording &&
                      slide.sourceReferences.some(({ segmentId }) => segmentId) && (
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-describedby="slide-wording-consent"
                          onClick={() => onEnhanceWording(section.id, slide)}
                        >
                          Improve wording with AI
                        </Button>
                      )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={section.slides.length === 1}
                      aria-label={`Remove slide ${slideIndex + 1} in section ${sectionIndex + 1}`}
                      onClick={() =>
                        updateSection(section.id, (current) => ({
                          ...current,
                          slides: current.slides.filter(({ id }) => id !== slide.id),
                        }))
                      }
                    >
                      Remove slide
                    </Button>
                  </fieldset>
                ))}
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Add slide to section ${sectionIndex + 1}`}
                  onClick={() => addSlide(section.id)}
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Add slide
                </Button>
              </fieldset>
            </Card>
          ))}
          <Button variant="secondary" onClick={addSection}>
            <Plus aria-hidden="true" className="size-4" />
            Add section
          </Button>
        </div>

        <Card className="space-y-3 p-4 sm:p-5 xl:sticky xl:top-4">
          <SlideThemePicker label="Final theme" theme={theme} onChange={onThemeChange} />
          <Button onClick={confirmOutline} className="w-full">
            <MonitorPlay aria-hidden="true" className="size-4" />
            Confirm and preview
          </Button>
          {error && (
            <p role="alert" className="text-sm text-pf-error">
              {error}
            </p>
          )}
          <Button variant="ghost" className="w-full" onClick={onBack}>
            <ArrowLeft aria-hidden="true" className="size-4" />
            Back to settings
          </Button>
        </Card>
      </div>
    </div>
  );
}
