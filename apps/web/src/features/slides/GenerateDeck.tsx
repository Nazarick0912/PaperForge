import type { SlideGenerationConfig, SlideDeck, SourceDocument } from "@paperforge/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { isApiClientError } from "../../lib/api/errors";
import {
  generateTeachingDeck,
  getSlideGenerationOptions,
  type GeminiSlideMode,
} from "../../lib/api/slides";
import { OutlineSettings } from "./OutlineSettings";

export function useSlideMode(active = true) {
  const [mode, setMode] = useState<GeminiSlideMode | null>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    void getSlideGenerationOptions(request.signal).then(
      (value) => {
        if (request.signal.aborted) return;
        setError("");
        setMode(value);
      },
      () => {
        if (!request.signal.aborted) {
          setMode(null);
          setError(
            "Cannot check AI settings. Check that the PaperForge API is running and reload.",
          );
        }
      },
    );
    return () => request.abort();
  }, [active]);
  return { mode, error };
}

export function GenerateDeck({
  mode,
  sourceId,
  onSave,
  saving,
}: {
  mode: GeminiSlideMode;
  sourceId?: string;
  onSave: (deck: SlideDeck) => Promise<boolean>;
  saving: boolean;
}) {
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<SlideDeck>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function generate(config: SlideGenerationConfig, source?: SourceDocument) {
    if (!mode || !source || active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setFailure("");
    try {
      const deck = await generateTeachingDeck(
        config,
        mode,
        source.status === "partial",
        request.signal,
      );
      if (request.signal.aborted) return;
      setPending(deck);
      await onSave(deck);
    } catch (cause) {
      if (!request.signal.aborted)
        setFailure(
          isApiClientError(cause)
            ? cause.message
            : "Could not generate slides. Check the connection and try again.",
        );
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="space-y-4" aria-label="Generate teaching slides">
      {failure && (
        <p role="alert" className="rounded-lg bg-pf-error-soft p-3 text-sm text-pf-error">
          {failure}
        </p>
      )}
      {busy && (
        <p role="status">
          {pending
            ? "Saving the generated deck…"
            : "Organizing source material and generating slides…"}
        </p>
      )}
      {pending && !busy && (
        <Button disabled={saving} onClick={() => void onSave(pending)}>
          Retry saving without regenerating
        </Button>
      )}
      <fieldset disabled={busy || saving || Boolean(pending)}>
        <OutlineSettings
          lecture
          initialSourceId={sourceId}
          initialConfig={undefined}
          sources={[]}
          onLoadSource={() => {}}
          onResume={undefined}
          generator={{ enabled: Boolean(mode), freeTier: mode === "free-tier" }}
          onCreate={generate}
        />
      </fieldset>
    </section>
  );
}
