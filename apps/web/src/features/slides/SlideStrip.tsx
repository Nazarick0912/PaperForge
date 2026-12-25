import { useEffect, useState } from "react";
import {
  layoutHoldsVisual,
  SlideSchema,
  slideVisual,
  type SlideBoxRole,
  type SlideThemeId,
  type SourceReference,
} from "@paperforge/shared";
import { Button, ItemStrip, ProposalPill, type useProposal } from "../../components/studio";
import {
  getSlideGenerationOptions,
  requestSlideWording,
  reviseTeachingSlides,
  type SlideAiMode,
} from "../../lib/api/slides";
import { requestSource } from "../../lib/api/sources";
import { canUseForTeaching, errorMessage, useLibrary, type SlideDoc } from "../../lib/workspace";
import { withBox } from "./boxes";
import { editableSlide, literal, plain, previewSlide } from "./deck";
import { RefinePopover } from "./RefinePopover";
import { refineMenu } from "./refineOptions";

async function wordingAvailable(refs: SourceReference[], signal: AbortSignal) {
  for (const id of new Set(refs.map((r) => r.documentId))) {
    const { source, readiness } = await requestSource(id, signal);
    const ids = new Set(source.segments.map((s) => s.id.toLowerCase()));
    if (
      readiness?.state === "unusable" ||
      refs.some(
        (ref) => ref.documentId === id && ref.segmentId && !ids.has(ref.segmentId.toLowerCase()),
      )
    )
      return false;
  }
  return refs.length > 0;
}

export function SlideStrip({
  slide,
  theme,
  selectedRole,
  hasInvalidVisualDraft,
  proposal,
}: {
  slide: SlideDoc;
  theme: SlideThemeId;
  selectedRole?: SlideBoxRole;
  /** The slide shows a visual edit that isn't saved, so Refine would start from older content. */
  hasInvalidVisualDraft?: boolean;
  proposal: ReturnType<typeof useProposal<SlideDoc>>;
}) {
  const { sources } = useLibrary();
  const [mode, setMode] = useState<SlideAiMode | null>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void getSlideGenerationOptions(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setMode(value);
      },
      (err) => {
        if (!controller.signal.aborted) setError(errorMessage(err));
      },
    );
    return () => controller.abort();
  }, [attempt]);
  const linked =
    !!slide.sourceReferences.length &&
    slide.sourceReferences.every(
      (ref) =>
        ref.segmentId &&
        sources.some(
          (source) =>
            source.id.toLowerCase() === ref.documentId.toLowerCase() && canUseForTeaching(source),
        ),
    );
  const canonical = SlideSchema.safeParse(previewSlide(slide));
  const summary =
    slide.layout === "titleAndContent"
      ? plain(slide.body)
      : slide.layout === "callout"
        ? plain(slide.explanation ?? "")
        : slide.subtitle;
  const [checked, setChecked] = useState<{ key: string; available: boolean; error?: string }>();
  const [requested, setRequested] = useState<string>();
  const [wordingAttempt, retryWording] = useState(0);
  const key = JSON.stringify(slide.sourceReferences);
  useEffect(() => {
    if (requested !== key) return;
    const controller = new AbortController();
    void wordingAvailable(JSON.parse(key), controller.signal).then(
      (available) => {
        if (!controller.signal.aborted) setChecked({ key, available });
      },
      (err) => {
        if (!controller.signal.aborted)
          setChecked({ key, available: false, error: errorMessage(err) });
      },
    );
    return () => controller.abort();
  }, [requested, key, wordingAttempt]);
  const unavailable = error ? (
    <div>
      {error}{" "}
      <Button
        compact
        onClick={() => {
          setError("");
          retry((n) => n + 1);
        }}
      >
        Retry
      </Button>
    </div>
  ) : !mode ? (
    "Checking refine options\u2026"
  ) : !linked ? (
    "This slide has no usable linked text. Choose a slide generated from a source."
  ) : hasInvalidVisualDraft ? (
    "Finish or revert the highlighted visual edit before refining."
  ) : !canonical.success ? (
    "This slide has missing or invalid content. Check the title and text before refining."
  ) : undefined;
  const visual = slideVisual(slide);
  const selection = selectedRole === "visual" && visual ? "visual" : "text";
  const canImprove = summary?.trim() && summary.trim().length <= 1200;
  return (
    <ItemStrip
      visible
      pill={
        mode === null && proposal.phase === "rest" ? null : (
          <ProposalPill proposal={proposal}>
            <RefinePopover
              key={slide.id}
              selection={selection}
              menu={canonical.success ? refineMenu(canonical.data, selection) : undefined}
              unavailable={unavailable}
              wordingError={
                canImprove && checked?.key === key && checked.error ? (
                  <div className="flex items-center gap-2 px-2">
                    <span role="alert" className="text-ed-warn wrap-anywhere">
                      Can't check Improve wording. {checked.error}
                    </span>
                    <Button
                      compact
                      onClick={() => {
                        setChecked(undefined);
                        retryWording((n) => n + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                ) : undefined
              }
              onOpen={() => {
                if (selection === "text" && canImprove && linked && canonical.success)
                  setRequested(key);
              }}
              improve={
                mode && canImprove && checked?.key === key && checked.available
                  ? () => {
                      void proposal.suggest(async (signal) => {
                        const answer = await requestSlideWording(
                          { summary, sourceReferences: slide.sourceReferences },
                          mode,
                          signal,
                        );
                        if (slide.layout === "titleAndContent")
                          return { ...slide, body: literal(answer.summary) };
                        if (slide.layout === "callout")
                          return { ...slide, explanation: literal(answer.summary) };
                        return { ...slide, subtitle: answer.summary };
                      }, "Improved wording");
                    }
                  : undefined
              }
              run={({ instruction, label, refine }) => {
                if (!canonical.success || !mode) return;
                void proposal.suggest(async (signal) => {
                  const result = await reviseTeachingSlides(
                    [canonical.data],
                    instruction,
                    mode,
                    signal,
                    refine && { refine, theme },
                  );
                  const next = result[0] && { ...result[0] };
                  if (
                    result.length !== 1 ||
                    !next ||
                    next.id !== slide.id ||
                    next.outlineSlideId !== slide.outlineSlideId
                  )
                    throw new Error("This change does not match the selected slide. Try again.");
                  if (slide.boxes && slide.layout !== next.layout)
                    throw new Error(
                      "This rewrite would reset your boxes. Try keeping the same layout.",
                    );
                  if (slide.boxes) next.boxes = slide.boxes;
                  else delete next.boxes;
                  if (refine && layoutHoldsVisual(next.layout)) {
                    // The server keeps the visual unless the request asked to change it. The
                    // editor fits the old rectangle to a new visual, or drops it with the visual.
                    const changed = editableSlide(next);
                    return slideVisual(next) ? changed : withBox(changed, "visual");
                  }
                  if (visual) {
                    if (next.layout === "title" || next.layout === "sectionDivider")
                      throw new Error(
                        "The rewrite would remove your visual. Try keeping the same layout.",
                      );
                    return editableSlide({
                      ...next,
                      visual,
                      sourceReferences: slide.sourceReferences,
                    });
                  }
                  return editableSlide(next);
                }, label);
              }}
            />
          </ProposalPill>
        )
      }
    />
  );
}
