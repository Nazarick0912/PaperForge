import type {
  SlideDeck,
  SlideGenerationConfig,
  SlideOutline,
  SlideOutlineSlide,
  SlideThemeId,
  SourceDocument,
} from "@paperforge/shared";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { isApiClientError } from "../../lib/api/errors";
import {
  getSlideGenerationOptions,
  requestGeneratedDeck,
  requestSlideOutline,
  requestSlideWording,
  type GeminiSlideMode,
} from "../../lib/api/slides";
import { DeckPreview } from "./DeckPreview";
import {
  applyMockSummaries,
  draftOutline,
  expandOutline,
  syncDeckOutline,
  syntheticSources,
  withoutSampleSourceReferences,
} from "./draft-outline";
import { OutlineEditor } from "./OutlineEditor";
import { OutlineSettings, SourceWarnings } from "./OutlineSettings";
import { slideThemes } from "./slide-themes";

const stages = [
  { id: "settings", label: "Sources and settings" },
  { id: "outline", label: "Review outline" },
  { id: "preview", label: "Deck preview" },
] as const;

type WorkflowStep = (typeof stages)[number]["id"];
type Draft = {
  config: SlideGenerationConfig;
  sources: SourceDocument[];
  outline: SlideOutline;
  mockOutline?: SlideOutline;
  deck?: SlideDeck;
};

export function OutlineWorkflow({
  active,
  allowWording = true,
  mockOnly = false,
  lecture,
  initialSourceId,
  onSaveDeck,
  onDeckEdit,
  saving,
}: {
  active: boolean;
  allowWording?: boolean;
  mockOnly?: boolean;
  lecture: boolean;
  initialSourceId?: string;
  onSaveDeck: (deck: SlideDeck) => void;
  onDeckEdit: () => void;
  saving: boolean;
}) {
  const [step, setStep] = useState<WorkflowStep>("settings");
  const [draft, setDraft] = useState<Draft>();
  const [loadedSources, setLoadedSources] = useState<SourceDocument[]>([]);
  const sources = [...syntheticSources, ...loadedSources];
  const [theme, setTheme] = useState<SlideThemeId>("academic-clean");
  const [error, setError] = useState("");
  const [activity, setActivity] = useState<"outline" | "deck" | "wording">();
  const generating = activity !== undefined;
  const [geminiMode, setGeminiMode] = useState<GeminiSlideMode | null>(null);
  const action = useRef<AbortController | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const stepLabel = stages.find(({ id }) => id === step)?.label;
  const previewDeck = step === "preview" ? draft?.deck : undefined;

  useEffect(() => {
    if (active) headingRef.current?.focus();
  }, [active, step]);

  useEffect(() => () => action.current?.abort(), []);

  useEffect(() => {
    if (!active || !lecture || !allowWording) return;
    const controller = new AbortController();
    void getSlideGenerationOptions(controller.signal).then(
      (mode) => {
        if (!controller.signal.aborted) setGeminiMode(mode);
      },
      () => {
        if (!controller.signal.aborted) setGeminiMode(null);
      },
    );
    return () => controller.abort();
  }, [active, lecture, allowWording]);

  function navigate(next: WorkflowStep) {
    setError("");
    setStep(next);
  }

  async function runGeneration(
    task: NonNullable<typeof activity>,
    generate: (signal: AbortSignal) => Promise<void>,
    failure: string,
  ) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setActivity(task);
    setError("");
    try {
      await generate(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(isApiClientError(cause) ? `${failure} ${cause.message}` : failure);
      }
    } finally {
      action.current = undefined;
      if (!controller.signal.aborted) setActivity(undefined);
    }
  }

  function createOutline(
    config: SlideGenerationConfig,
    lectureSource?: SourceDocument,
    serverMock = false,
  ) {
    const selectedSources = lectureSource
      ? [lectureSource]
      : sources.filter(({ id }) =>
          config.sourceReferences.some(({ documentId }) => documentId === id),
        );
    if (serverMock) {
      void runGeneration(
        "outline",
        async (signal) => {
          const outline = await requestSlideOutline(config, signal);
          if (signal.aborted) return;
          setDraft({ config, sources: selectedSources, outline, mockOutline: outline });
          navigate("outline");
        },
        "Could not draft the outline with the backend mock.",
      );
      return;
    }
    try {
      const outline = draftOutline(config, selectedSources, lecture);
      setDraft({ config, sources: selectedSources, outline });
      navigate("outline");
    } catch {
      setError(
        "Could not draft the outline from the selected sources. Try a source with readable text.",
      );
    }
  }

  function createPreview(outline: SlideOutline) {
    if (!draft) return;
    const original = draft.mockOutline;
    if (original && !draft.deck) {
      void runGeneration(
        "deck",
        async (signal) => {
          const deck = await requestGeneratedDeck(
            outline,
            theme,
            draft.config.sourceReferences,
            signal,
          );
          if (signal.aborted) return;
          setDraft({ ...draft, outline, deck: applyMockSummaries(deck, original, outline) });
          navigate("preview");
        },
        "Could not build the preview. Your outline edits are still available.",
      );
      return;
    }
    try {
      const deck = draft.deck
        ? { ...draft.deck, theme }
        : expandOutline(outline, theme, draft.sources, lecture);
      setDraft((current) => current && { ...current, outline, deck });
      navigate("preview");
    } catch {
      setError("Could not preview this outline. Your outline edits are still available.");
    }
  }

  function enhanceWording(sectionId: string, slide: SlideOutlineSlide) {
    if (!geminiMode || !draft) return;
    void runGeneration(
      "wording",
      async (signal) => {
        const { summary } = await requestSlideWording(slide, geminiMode, signal);
        if (signal.aborted) return;
        setDraft((current) => {
          if (!current || current.outline.id !== draft.outline.id) return current;
          return {
            ...current,
            deck: undefined,
            outline: {
              ...current.outline,
              sections: current.outline.sections.map((section) =>
                section.id === sectionId
                  ? {
                      ...section,
                      slides: section.slides.map((planned) =>
                        planned.id === slide.id ? { ...planned, summary } : planned,
                      ),
                    }
                  : section,
              ),
            },
          };
        });
      },
      "Could not enhance the wording. Your draft is still available.",
    );
  }

  function changeDeckStructure(deck: SlideDeck) {
    if (!draft) return "Could not find the draft outline.";
    try {
      setDraft({ ...draft, ...syncDeckOutline(deck, draft.outline) });
      onDeckEdit();
      return undefined;
    } catch {
      return "Could not update the deck and its outline.";
    }
  }

  return (
    <section aria-labelledby="slide-workflow-heading" className="space-y-4">
      <ol
        aria-label="Deck creation steps"
        className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-pf-muted"
      >
        {stages.map(({ id, label }, index) => (
          <li
            key={id}
            aria-current={id === step ? "step" : undefined}
            className="flex items-center gap-2 aria-[current=step]:font-semibold aria-[current=step]:text-pf-primary-hover"
          >
            <span
              aria-hidden="true"
              className="grid size-6 place-items-center rounded-full bg-pf-primary-soft text-xs text-pf-primary-hover"
            >
              {index + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="slide-workflow-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold focus:outline-none"
          >
            {lecture ? `Lecture Summary · ${stepLabel}` : stepLabel}
          </h2>
          {step === "outline" && (
            <p className="mt-1 text-sm text-pf-muted">
              {draft?.deck
                ? "Confirm to reopen your deck. Changing the outline builds a new deck."
                : draft?.mockOutline
                  ? "Edit a summary to replace the source excerpt. Leave it blank to use the original excerpt."
                  : "Edit the plan, then confirm it to build the preview."}
            </p>
          )}
          {previewDeck && <Badge className="mt-1.5">{slideThemes[previewDeck.theme].label}</Badge>}
        </div>
        {previewDeck && (
          <Button variant="secondary" disabled={saving} onClick={() => navigate("outline")}>
            <ArrowLeft aria-hidden="true" className="size-4" />
            Back to outline
          </Button>
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-pf-error-soft p-3 text-sm text-pf-error"
        >
          {error}
        </p>
      )}
      {step !== "settings" && draft && <SourceWarnings sources={draft.sources} />}
      {activity && (
        <p role="status">
          {activity === "wording" ? "Enhancing slide wording…" : `Generating the ${activity}…`}
        </p>
      )}

      {step === "settings" && (
        <fieldset disabled={generating} aria-label="Outline settings">
          <OutlineSettings
            lecture={lecture}
            initialConfig={draft?.config}
            initialServerMock={Boolean(draft?.mockOutline)}
            mockOnly={mockOnly}
            initialSourceId={initialSourceId}
            sources={sources}
            onLoadSource={(source) =>
              setLoadedSources((current) =>
                current.some(({ id }) => id === source.id) ? current : [...current, source],
              )
            }
            onCreate={createOutline}
            onResume={draft ? () => navigate("outline") : undefined}
          />
        </fieldset>
      )}
      {step === "outline" && draft && (
        <fieldset disabled={generating} aria-label="Outline editor">
          <OutlineEditor
            outline={draft.outline}
            theme={theme}
            onChange={(outline) => setDraft({ ...draft, outline, deck: undefined })}
            onThemeChange={setTheme}
            onBack={() => navigate("settings")}
            onConfirm={createPreview}
            onEnhanceWording={
              allowWording && lecture && !draft.mockOutline && geminiMode
                ? enhanceWording
                : undefined
            }
            freeTier={geminiMode === "free-tier"}
          />
        </fieldset>
      )}
      {previewDeck && (
        <DeckPreview
          key={previewDeck.id}
          deck={previewDeck}
          onDeckChange={(deck) => {
            setDraft((current) => current && { ...current, deck });
            setTheme(deck.theme);
            onDeckEdit();
          }}
          onSaveDeck={(deck) => onSaveDeck(withoutSampleSourceReferences(deck))}
          onStructureChange={changeDeckStructure}
          saving={saving}
        />
      )}
    </section>
  );
}
