import { useEffect, useState } from "react";
import { SlideSchema, type SourceReference } from "@paperforge/shared";
import { Button, RewriteButton } from "../../components/studio";
import {
  getSlideGenerationOptions,
  requestSlideWording,
  reviseTeachingSlides,
  type SlideAiMode,
} from "../../lib/api/slides";
import { requestSource } from "../../lib/api/sources";
import { errorMessage, type SlideDoc } from "../../lib/workspace";
import { editableSlide, literal, plain, previewSlide } from "./deck";

// The wording endpoint resolves whole segments. Sending a truncated draft
// does not shorten the source text that counts towards its evidence limit.
async function wordingAvailable(refs: SourceReference[], signal: AbortSignal) {
  let length = -1;
  for (const id of new Set(refs.map((r) => r.documentId))) {
    const { source } = await requestSource(id, signal);
    for (const ref of refs.filter((r) => r.documentId === id)) {
      const index = source.segments.findIndex(
        (segment) => segment.id.toLowerCase() === ref.segmentId?.toLowerCase(),
      );
      const segment = source.segments[index],
        evidence = source.ingestion?.segmentEvidence[index];
      if (!segment || (evidence && (evidence.kind !== "text" || evidence.origin !== "native")))
        return false;
      length += segment.text.length + 1;
      if (length > 1600) return false;
    }
  }
  return length > 0;
}

function Wording({
  mode,
  slide,
  summary,
  busy,
  run,
}: {
  mode: SlideAiMode;
  slide: SlideDoc;
  summary: string;
  busy: boolean;
  run: Suggest;
}) {
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const key = JSON.stringify(slide.sourceReferences);
  useEffect(() => {
    const c = new AbortController();
    void wordingAvailable(JSON.parse(key), c.signal).then(
      (result) => {
        if (!c.signal.aborted) setAvailable(result);
      },
      (err) => {
        if (!c.signal.aborted) setError(errorMessage(err));
      },
    );
    return () => c.abort();
  }, [key, attempt]);
  if (error)
    return (
      <Button
        compact
        onClick={() => {
          setError("");
          retry((n) => n + 1);
        }}
      >
        {error} Retry
      </Button>
    );
  if (!available) return null;
  return (
    <Button
      compact
      variant="ghost"
      disabled={busy}
      onClick={() =>
        void run(async (signal) => {
          const answer = await requestSlideWording(
            { summary, sourceReferences: slide.sourceReferences },
            mode,
            signal,
          );
          if (slide.layout === "titleAndContent")
            return { ...slide, body: literal(answer.summary) };
          return { ...slide, subtitle: answer.summary };
        }, "Improved wording")
      }
    >
      Improve wording
    </Button>
  );
}
type Suggest = (run: (signal: AbortSignal) => Promise<SlideDoc>, label: string) => Promise<boolean>;
export function Refine({ slide, busy, run }: { slide: SlideDoc; busy: boolean; run: Suggest }) {
  const [mode, setMode] = useState<SlideAiMode | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    void getSlideGenerationOptions(c.signal).then(
      (value) => {
        if (!c.signal.aborted) setMode(value);
      },
      (err) => {
        if (!c.signal.aborted) setError(errorMessage(err));
      },
    );
    return () => c.abort();
  }, [attempt]);
  if (error)
    return (
      <Button
        compact
        onClick={() => {
          setError("");
          retry((n) => n + 1);
        }}
      >
        {error} Retry
      </Button>
    );
  if (!mode || !slide.sourceReferences.length || slide.sourceReferences.some((r) => !r.segmentId))
    return null;
  const canonical = SlideSchema.safeParse(previewSlide(slide));
  if (!canonical.success) return null;
  const summary = slide.layout === "titleAndContent" ? plain(slide.body) : slide.subtitle;
  return (
    <>
      <RewriteButton
        slide
        busy={busy}
        run={(action, hint) => {
          if (hint.length > 1600) return "Keep the change under 1,600 characters.";
          void run(async (signal) => {
            const result = await reviseTeachingSlides(
              [canonical.data],
              hint || action,
              mode,
              signal,
            );
            const next = result[0];
            if (
              result.length !== 1 ||
              !next ||
              next.id !== slide.id ||
              next.outlineSlideId !== slide.outlineSlideId
            )
              throw new Error("This change does not match the selected slide. Try again.");
            return editableSlide(next);
          }, "Suggested change");
        }}
      />
      {summary?.trim() && summary.trim().length <= 1200 && (
        <Wording
          key={JSON.stringify(slide.sourceReferences)}
          mode={mode}
          slide={slide}
          summary={summary}
          busy={busy}
          run={run}
        />
      )}
    </>
  );
}
