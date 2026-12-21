import { useEffect, useRef, useState } from "react";

import type { SourceReference, SourceRetrieval } from "@paperforge/shared";

import { ErrorState } from "../../components/feedback/ErrorState";
import { SourceInspection } from "../../components/sources/HybridEvidenceView";
import { SourceLibrary } from "../../components/sources/SourceLibrary";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { requestSource } from "../../lib/api/sources";

interface QuizSourcePickerProps {
  references: readonly SourceReference[];
  onChange: (references: readonly SourceReference[]) => void;
}

type InspectionState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; id: string; message: string }
  | { kind: "ready"; result: SourceRetrieval };

function referenceKey(reference: SourceReference) {
  return `${reference.documentId.toLowerCase()}:${reference.segmentId?.toLowerCase() ?? ""}`;
}

export function QuizSourcePicker({ references, onChange }: QuizSourcePickerProps) {
  const [inspection, setInspection] = useState<InspectionState>({ kind: "idle" });
  const [sourceNames, setSourceNames] = useState<Record<string, string>>({});
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => requestRef.current?.abort();
  }, []);

  function openSource(id: string) {
    requestRef.current?.abort();

    const controller = new AbortController();
    requestRef.current = controller;

    setInspection({ kind: "loading" });

    void requestSource(id, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) {
          return;
        }

        setSourceNames((current) => ({
          ...current,
          [result.source.id.toLowerCase()]: result.source.fileName,
        }));

        setInspection({ kind: "ready", result });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setInspection({
          kind: "error",
          id,
          message: failure instanceof Error ? failure.message : "Could not load the source.",
        });
      },
    );
  }

  function removeReference(reference: SourceReference) {
    onChange(references.filter((item) => referenceKey(item) !== referenceKey(reference)));
  }

  const source = inspection.kind === "ready" ? inspection.result.source : undefined;

  const nativeTextIds = new Set(
    source?.ingestion
      ? source.ingestion.segmentEvidence
          .filter((evidence) => evidence.kind === "text" && evidence.origin === "native")
          .map((evidence) => evidence.segmentId.toLowerCase())
      : (source?.segments.map((segment) => segment.id.toLowerCase()) ?? []),
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-pf-muted">
        Select saved instructional text for quiz generation. Documents containing visual or
        AI-recovered evidence may require individual native-text segment selection.
      </p>

      <SourceLibrary onOpen={openSource} />

      <section aria-label="Selected instructional references">
        <Card className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-pf-text">
            Selected instructional references
          </h2>

          {references.length === 0 ? (
            <p className="text-sm text-pf-muted">No instructional sources selected.</p>
          ) : (
            <ul className="space-y-2">
              {references.map((reference) => {
                const name =
                  sourceNames[reference.documentId.toLowerCase()] ?? reference.documentId;
                const scope = reference.segmentId
                  ? `Segment ${reference.segmentId}`
                  : "Whole document";

                return (
                  <li
                    key={referenceKey(reference)}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-pf-border p-3"
                  >
                    <div className="min-w-0 wrap-break-word text-sm text-pf-text">
                      <p className="font-medium">{name}</p>
                      <p className="text-pf-muted">{scope}</p>
                    </div>

                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Remove ${name}, ${scope}`}
                      onClick={() => removeReference(reference)}
                    >
                      Remove
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </section>

      {inspection.kind === "loading" && (
        <p role="status" className="text-sm text-pf-muted">
          Loading saved instructional source…
        </p>
      )}

      {inspection.kind === "error" && (
        <ErrorState
          title="Could not load instructional source"
          message={inspection.message}
          actionLabel="Retry source"
          onRetry={() => openSource(inspection.id)}
        />
      )}

      {inspection.kind === "ready" && (
        <SourceInspection
          key={inspection.result.source.id}
          source={inspection.result.source}
          accountingSummary={inspection.result.accountingSummary}
          selection={{
            purpose: "instructional",
            references,
            onChange,
            allowsReference: (reference, document) => {
              if (reference.segmentId !== undefined) {
                return nativeTextIds.has(reference.segmentId.toLowerCase());
              }

              return (
                document.segments.length > 0 &&
                document.segments.every((segment) => nativeTextIds.has(segment.id.toLowerCase()))
              );
            },
          }}
        />
      )}
    </div>
  );
}
