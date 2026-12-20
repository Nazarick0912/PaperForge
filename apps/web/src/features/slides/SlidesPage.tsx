import type { SlideDeck } from "@paperforge/shared";
import { ArrowLeft, Plus, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { APP_ROUTES } from "../../app/navigation";
import { PageHeader } from "../../components/layout/PageHeader";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { isApiClientError } from "../../lib/api/errors";
import { saveSlideDeck } from "../../lib/api/slides";
import { GenerateDeck, useSlideMode } from "./GenerateDeck";
import { DeckPreview } from "./DeckPreview";
import { OutlineWorkflow } from "./OutlineWorkflow";
import { sampleDeck } from "./sample-deck";
import { SavedDeck } from "./SavedDeck";

function createSampleDeck(): SlideDeck {
  return { ...sampleDeck, id: crypto.randomUUID() };
}

export function SlidesPage() {
  const [showWorkflow, setShowWorkflow] = useState(false);
  const [exampleDeck, setExampleDeck] = useState(createSampleDeck);
  const [outlineSession, setOutlineSession] = useState(0);
  const [searchParams, setSearchParams] = useSearchParams();
  const [saveState, setSaveState] = useState<
    { status: "saving" | "saved" } | { status: "error"; message: string }
  >();
  const currentSave = useRef<AbortController | null>(null);
  const savedDeckId = searchParams.get("deck");
  const sourceId = searchParams.get("source");
  const mode = searchParams.get("mode");
  const mock = mode === "mock";
  const requestedAI =
    savedDeckId === null && !mock && mode !== "sample" && mode !== "pdf" && mode !== "local";
  const { mode: aiMode, error: modeError } = useSlideMode(requestedAI);
  const offline = requestedAI && aiMode === null;
  const lecture = mock || mode === "local" || offline;
  const generator = requestedAI && !offline;
  const isOpeningSavedDeck = savedDeckId !== null;
  const workflowActive =
    !generator && !isOpeningSavedDeck && (showWorkflow || sourceId !== null || lecture);
  const saving = saveState?.status === "saving";

  useEffect(() => () => currentSave.current?.abort(), []);

  function clearSaveNotice() {
    setSaveState(undefined);
  }

  async function saveDeck(deck: SlideDeck) {
    if (currentSave.current !== null) return false;
    const request = new AbortController();
    currentSave.current = request;
    setSaveState({ status: "saving" });

    try {
      const saved = await saveSlideDeck(deck, request.signal);
      if (request.signal.aborted) return false;
      if (savedDeckId !== saved.id) {
        if (!isOpeningSavedDeck) {
          if (workflowActive) setOutlineSession((current) => current + 1);
          else setExampleDeck(createSampleDeck());
        }
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("source");
        nextParams.delete("mode");
        nextParams.set("deck", saved.id);
        setSearchParams(nextParams, { replace: true });
      }
      setSaveState({ status: "saved" });
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      setSaveState({
        status: "error",
        message: isApiClientError(error) ? error.message : "Could not save the deck. Try again.",
      });
      return false;
    } finally {
      currentSave.current = null;
    }
  }

  function switchView() {
    clearSaveNotice();
    if (isOpeningSavedDeck || sourceId !== null || lecture || generator) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("deck");
      nextParams.delete("source");
      nextParams.set("mode", "sample");
      setSearchParams(nextParams, { replace: true });
      setShowWorkflow(false);
      return;
    }
    setShowWorkflow(!showWorkflow);
  }

  return (
    <div>
      <PageHeader
        title="Modular Slide Deck Generator"
        description={
          isOpeningSavedDeck
            ? "Review and edit a deck saved to this PaperForge workspace."
            : generator
              ? "Choose a document to generate a teaching deck. Review the outline, customize selected slides, and export to PowerPoint."
              : lecture
                ? "Choose an uploaded lecture and review its extracted content before drafting slides."
                : workflowActive
                  ? "Draft an editable teaching deck from saved PDFs or sample sources."
                  : "Preview, edit, and try simulated regeneration on the sample deck."
        }
        badge={
          isOpeningSavedDeck ? (
            <Badge variant="primary">Saved deck</Badge>
          ) : workflowActive || generator ? undefined : (
            <Badge variant="primary">Sample deck</Badge>
          )
        }
        action={
          <div className="flex flex-wrap gap-2">
            <Link
              to={APP_ROUTES.dashboard}
              className="inline-flex items-center gap-2 rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
              Back to Dashboard
            </Link>
            <Link
              to={APP_ROUTES.ingestion}
              className="inline-flex items-center gap-2 rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
            >
              <Upload aria-hidden="true" className="size-4" />
              Upload document
            </Link>
            {requestedAI && (
              <Link
                to={{
                  pathname: APP_ROUTES.slides,
                  search: new URLSearchParams({
                    mode: "mock",
                    ...(sourceId ? { source: sourceId } : {}),
                  }).toString(),
                }}
                onClick={clearSaveNotice}
                className="inline-flex items-center rounded-lg bg-pf-primary-soft px-3.5 py-2 text-sm font-medium text-pf-primary"
              >
                Try mock generation
              </Link>
            )}
            {!offline && (
              <Link
                to={generator ? `${APP_ROUTES.slides}?mode=local` : APP_ROUTES.slides}
                onClick={clearSaveNotice}
                className="inline-flex items-center rounded-lg border border-pf-border bg-pf-surface px-3.5 py-2 text-sm font-medium text-pf-text shadow-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
              >
                {generator ? "Local drafting" : "Generate with AI"}
              </Link>
            )}
            <Button
              variant={generator || workflowActive || isOpeningSavedDeck ? "secondary" : "primary"}
              onClick={switchView}
              disabled={saving}
            >
              {!generator && !workflowActive && !isOpeningSavedDeck && (
                <Plus aria-hidden="true" className="size-4" />
              )}
              {generator || workflowActive || isOpeningSavedDeck
                ? "View sample deck"
                : "Create a deck"}
            </Button>
          </div>
        }
      />

      {saveState?.status === "error" && (
        <p
          role="alert"
          className="mb-4 rounded-lg border border-pf-error/30 bg-pf-error-soft p-3 text-sm text-pf-error"
        >
          {saveState.message}
        </p>
      )}
      {saveState?.status === "saved" && (
        <p
          role="status"
          className="mb-4 rounded-lg border border-pf-success/30 bg-pf-success-soft p-3 text-sm text-pf-success"
        >
          Deck saved. Reopen it from this URL.
        </p>
      )}

      {mock && workflowActive && (
        <p role="status" className="mb-4 rounded-lg bg-pf-primary-soft p-3 text-sm">
          Mock generation uses a fixed template and saved text. No live AI requests or AI charges.
          Choose up to 32 native text segments and 24,000 characters for this demo.
        </p>
      )}
      {offline && (
        <p role="status" className="mb-4 rounded-lg bg-pf-primary-soft p-3 text-sm">
          {modeError || "Live AI is off."} Draft locally from your document, then review, edit and
          export the slides. No text is sent to an external AI service.
        </p>
      )}
      {generator && aiMode === undefined && (
        <div className="flex flex-wrap items-center justify-between gap-3" aria-busy="true">
          <p role="status" className="text-sm text-pf-muted">
            Checking slide generation options…
          </p>
          <Button disabled>Generate deck with AI</Button>
        </div>
      )}
      {generator && aiMode && (
        <GenerateDeck
          mode={aiMode}
          key={sourceId}
          sourceId={sourceId ?? undefined}
          onSave={saveDeck}
          saving={saving}
        />
      )}
      <div hidden={generator || isOpeningSavedDeck || workflowActive}>
        <DeckPreview
          key={exampleDeck.id}
          deck={exampleDeck}
          onDeckChange={(deck) => {
            setExampleDeck(deck);
            clearSaveNotice();
          }}
          onSaveDeck={saveDeck}
          saving={saving}
        />
      </div>
      <div hidden={!workflowActive}>
        <OutlineWorkflow
          key={`${outlineSession}:${lecture}:${mock}:${sourceId ?? ""}`}
          active={workflowActive}
          mockOnly={mock}
          allowWording={!offline && !mock}
          lecture={lecture}
          initialSourceId={sourceId ?? undefined}
          onSaveDeck={saveDeck}
          onDeckEdit={clearSaveNotice}
          saving={saving}
        />
      </div>
      {savedDeckId !== null && (
        <SavedDeck
          key={savedDeckId}
          id={savedDeckId}
          onSaveDeck={saveDeck}
          onDeckEdit={clearSaveNotice}
          saving={saving}
        />
      )}
    </div>
  );
}
