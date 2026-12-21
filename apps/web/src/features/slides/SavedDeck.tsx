import type { SlideDeck } from "@paperforge/shared";
import { useEffect, useRef, useState } from "react";

import { ErrorState } from "../../components/feedback/ErrorState";
import { LoadingState } from "../../components/feedback/LoadingState";
import { isApiClientError } from "../../lib/api/errors";
import { downloadSlideDeck, openSlideDeck } from "../../lib/api/slides";
import { DeckPreview } from "./DeckPreview";

type SavedDeckState =
  | { status: "loading" }
  | { status: "ready"; deck: SlideDeck }
  | { status: "error"; message: string; canRetry: boolean };

export function SavedDeck({
  id,
  onSaveDeck,
  onDeckEdit,
  saving,
}: {
  id: string;
  onSaveDeck: (deck: SlideDeck) => Promise<boolean>;
  onDeckEdit: () => void;
  saving: boolean;
}) {
  const [state, setState] = useState<SavedDeckState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [needsSave, setNeedsSave] = useState(false);
  const [downloadState, setDownloadState] = useState<{
    inProgress: boolean;
    error?: string;
  }>({ inProgress: false });
  const currentDownload = useRef<AbortController | null>(null);
  useEffect(() => () => currentDownload.current?.abort(), []);

  useEffect(() => {
    const request = new AbortController();
    void openSlideDeck(id, request.signal).then(
      (deck) => {
        if (!request.signal.aborted) setState({ status: "ready", deck });
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        const apiError = isApiClientError(error) ? error : undefined;
        setState({
          status: "error",
          message: apiError?.message ?? "Could not open the saved deck.",
          canRetry: apiError?.status !== 404 && apiError?.kind !== "validation",
        });
      },
    );
    return () => request.abort();
  }, [id, attempt]);

  async function downloadPptx() {
    if (currentDownload.current !== null) return;
    const request = new AbortController();
    currentDownload.current = request;
    setDownloadState({ inProgress: true });

    try {
      const { file, filename } = await downloadSlideDeck(id, request.signal);
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        // Give the browser time to start reading the object URL.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setDownloadState({ inProgress: false });
    } catch (error) {
      if (!request.signal.aborted) {
        setDownloadState({
          inProgress: false,
          error: isApiClientError(error)
            ? error.message
            : "Could not download the PPTX. Try again.",
        });
      }
    } finally {
      currentDownload.current = null;
    }
  }

  if (state.status === "loading") return <LoadingState message="Opening saved deck…" />;
  if (state.status === "error") {
    return (
      <ErrorState
        title="Could not open saved deck"
        message={state.message}
        onRetry={
          state.canRetry
            ? () => {
                setState({ status: "loading" });
                setAttempt((current) => current + 1);
              }
            : undefined
        }
      />
    );
  }

  return (
    <>
      {downloadState.error && (
        <p
          role="alert"
          className="mb-4 rounded-lg border border-pf-error/30 bg-pf-error-soft p-3 text-sm text-pf-error"
        >
          {downloadState.error}
        </p>
      )}
      <DeckPreview
        deck={state.deck}
        onDeckChange={(deck) => {
          setState({ status: "ready", deck });
          setNeedsSave(true);
          onDeckEdit();
        }}
        onSaveDeck={async (deck) => {
          if (await onSaveDeck(deck)) setNeedsSave(false);
        }}
        saving={saving}
        download={{ start: downloadPptx, inProgress: downloadState.inProgress, needsSave }}
      />
    </>
  );
}
