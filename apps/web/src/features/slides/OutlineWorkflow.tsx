import type {
  SlideDeck,
  SlideGenerationConfig,
  SlideOutline,
  SlideThemeId,
  SourceDocument,
} from "@paperforge/shared";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { DeckPreview } from "./DeckPreview";
import { draftOutline, expandOutline, syncDeckOutline, syntheticSources } from "./draft-outline";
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
  deck?: SlideDeck;
};

export function OutlineWorkflow({
  active,
  lecture,
  initialSourceId,
  onSaveDeck,
  onDeckEdit,
  saving,
}: {
  active: boolean;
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
  const headingRef = useRef<HTMLHeadingElement>(null);
  const stepLabel = stages.find(({ id }) => id === step)?.label;
  const previewDeck = step === "preview" ? draft?.deck : undefined;

  useEffect(() => {
    if (active) headingRef.current?.focus();
  }, [active, step]);

  function navigate(next: WorkflowStep) {
    setError("");
    setStep(next);
  }

  function createOutline(config: SlideGenerationConfig, lectureSource?: SourceDocument) {
    try {
      const selectedSources = lectureSource
        ? [lectureSource]
        : sources.filter(({ id }) =>
            config.sourceReferences.some(({ documentId }) => documentId === id),
          );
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

      {step === "settings" && (
        <OutlineSettings
          lecture={lecture}
          initialConfig={draft?.config}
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
      )}
      {step === "outline" && draft && (
        <OutlineEditor
          outline={draft.outline}
          theme={theme}
          onChange={(outline) => setDraft({ ...draft, outline, deck: undefined })}
          onThemeChange={setTheme}
          onBack={() => navigate("settings")}
          onConfirm={createPreview}
        />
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
          onSaveDeck={onSaveDeck}
          onStructureChange={changeDeckStructure}
          saving={saving}
        />
      )}
    </section>
  );
}
