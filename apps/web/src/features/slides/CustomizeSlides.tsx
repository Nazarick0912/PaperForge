import { SlideDeckSchema, type SlideDeck, type Slide } from "@paperforge/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { isApiClientError } from "../../lib/api/errors";
import { reviseTeachingSlides } from "../../lib/api/slides";
import { useSlideMode } from "./GenerateDeck";
import { SlidePreview } from "./SlidePreview";
import { simulateSlide } from "./slide-revisions";

const prompts = [
  ["Simplify", "Explain the same ideas in plain language. Keep the key terms and their meanings."],
  [
    "Add detail",
    "Explain how and why each idea works using the cited material. Keep important conditions and exceptions.",
  ],
  [
    "Add an example",
    "Add a short worked example from the cited material. If there is no supported example, keep the original explanation.",
  ],
] as const;

export function selectedSlides(slides: Slide[], selection: string) {
  const positions = new Set<number>();
  for (const part of selection.split(",")) {
    const match = /^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(part);
    if (!match) return [];
    const first = Number(match[1]),
      last = Number(match[2] ?? first);
    if (first < 1 || last > slides.length || first > last) return [];
    for (let n = first; n <= last; n++) positions.add(n);
  }
  return slides.filter((_, index) => positions.has(index + 1));
}

export function applyRevisions(deck: SlideDeck, selected: Slide[], replacements: Slide[]) {
  const byId = new Map(replacements.map((slide) => [slide.id, slide]));
  if (
    byId.size !== selected.length ||
    replacements.length !== selected.length ||
    selected.some((slide) => {
      const next = byId.get(slide.id);
      return (
        !next ||
        next.outlineSlideId !== slide.outlineSlideId ||
        !next.sourceReferences.length ||
        next.sourceReferences.some(
          (ref) =>
            !slide.sourceReferences.some(
              (original) =>
                original.documentId.toLowerCase() === ref.documentId.toLowerCase() &&
                original.segmentId?.toLowerCase() === ref.segmentId?.toLowerCase(),
            ),
        )
      );
    })
  )
    throw new Error("Unexpected slide replacements");
  return SlideDeckSchema.parse({
    ...deck,
    sections: deck.sections.map((section) => ({
      ...section,
      slides: section.slides.map((slide) => {
        const next = byId.get(slide.id);
        return next ? { ...next, speakerNotes: slide.speakerNotes } : slide;
      }),
    })),
  });
}

export function CustomizeSlides({
  mock,
  deck,
  index,
  busy,
  setBusy,
  onApply,
  onClose,
}: {
  mock: boolean;
  deck: SlideDeck;
  index: number;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onApply: (deck: SlideDeck) => void;
  onClose: () => void;
}) {
  const { mode, error } = useSlideMode(!mock);
  const [selection, setSelection] = useState(String(index + 1));
  const [instructions, setInstructions] = useState("");
  const [failure, setFailure] = useState("");
  const [proposal, setProposal] = useState<SlideDeck>();
  const [reviewIndex, setReviewIndex] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const slides = deck.sections.flatMap((section) => section.slides);
  const selected = selectedSlides(slides, selection);
  const section = deck.sections.find((item) => item.slides.includes(slides[index]!))!;
  const first = slides.indexOf(section.slides[0]!) + 1;
  const problem =
    !selected.length || selected.length > 60
      ? "Select 1–60 slides using numbers or ranges within this deck."
      : selected.some(
            (slide) =>
              !slide.sourceReferences.length ||
              slide.sourceReferences.some((ref) => !ref.segmentId),
          )
        ? "Select slides with source citations. Manually added slides may have no evidence."
        : "";

  async function revise() {
    if (mock && !problem && !busy) {
      setFailure("");
      try {
        setReviewIndex(0);
        setProposal(applyRevisions(deck, selected, selected.map(simulateSlide)));
      } catch {
        setFailure("Could not prepare the mock changes. Your deck is unchanged.");
      }
      return;
    }
    if (controller.current || !mode || problem || !instructions.trim()) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setFailure("");
    try {
      const updated = await reviseTeachingSlides(selected, instructions, mode, request.signal);
      if (!request.signal.aborted) {
        setReviewIndex(0);
        setProposal(applyRevisions(deck, selected, updated));
      }
    } catch (cause) {
      if (!request.signal.aborted)
        setFailure(
          isApiClientError(cause)
            ? cause.message
            : "Could not verify the revised slides. The deck is unchanged. Retry with fewer slides.",
        );
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  if (!mock && mode === null) {
    return (
      <div className="space-y-3 rounded-lg bg-pf-primary-soft p-4 text-sm">
        <p role="status">
          {error || "Live AI is off."} Use Edit slide to revise the selected slide and its notes
          manually.
        </p>
        <Button size="sm" variant="secondary" onClick={onClose}>
          Back to deck
        </Button>
      </div>
    );
  }
  if (proposal) {
    const original = selected[reviewIndex]!;
    const position = slides.indexOf(original);
    const replacement = proposal.sections.flatMap((item) => item.slides)[position]!;
    return (
      <section
        aria-label="Review proposed changes"
        className="space-y-3 rounded-lg bg-pf-primary-soft p-4 text-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="font-medium">
            Slide {position + 1} · {reviewIndex + 1} of {selected.length} selected
          </p>
          {selected.length > 1 && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={reviewIndex === 0}
                onClick={() => setReviewIndex(reviewIndex - 1)}
              >
                Previous change
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={reviewIndex === selected.length - 1}
                onClick={() => setReviewIndex(reviewIndex + 1)}
              >
                Next change
              </Button>
            </div>
          )}
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          {[original, replacement].map((item, i) => (
            <div className="min-w-0 space-y-2" key={item.id + i}>
              <p className="font-medium">{i === 0 ? "Current" : "Proposed"}</p>
              <SlidePreview slide={item} theme={deck.theme} textSize="standard" />
            </div>
          ))}
        </div>
        <p>
          Check the wording against the source. Applying changes updates{" "}
          {selected.length === 1 ? "this slide" : "all " + selected.length + " selected slides"} and
          keeps your speaker notes. Save the deck to export the changes.
        </p>
        {failure && (
          <p role="alert" className="text-pf-error">
            {failure}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => {
              try {
                onApply(proposal);
              } catch {
                setFailure(
                  "The revised deck could not be applied. Discard the changes and try a smaller selection.",
                );
              }
            }}
          >
            Apply changes
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setProposal(undefined);
              setFailure("");
            }}
          >
            Discard changes
          </Button>
          <Button size="sm" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </section>
    );
  }
  return (
    <fieldset className="space-y-3 rounded-lg bg-pf-primary-soft p-4 text-sm" disabled={busy}>
      <label className="block space-y-1 font-medium">
        <span>Slide numbers or ranges (1–{slides.length})</span>
        <Input
          value={selection}
          placeholder="1, 3–5"
          onChange={(event) => setSelection(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => setSelection(String(index + 1))}>
          Current slide
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setSelection(first + "-" + (first + section.slides.length - 1))}
        >
          Select section
        </Button>
      </div>
      <p>{problem || selected.map((slide) => slide.title).join(" · ")}</p>
      {mock ? (
        <p>
          Mock revision adds a review question or switches it to an example prompt. Your source text
          and speaker notes stay in place. No AI request is made.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {prompts.map(([label, prompt]) => (
              <Button
                key={label}
                size="sm"
                variant="secondary"
                disabled={
                  instructions.includes(prompt) || instructions.length + prompt.length + 1 > 1600
                }
                onClick={() =>
                  setInstructions([instructions.trim(), prompt].filter(Boolean).join("\n"))
                }
              >
                {label}
              </Button>
            ))}
          </div>
          <label className="block space-y-1 font-medium">
            <span>Customization instructions</span>
            <textarea
              value={instructions}
              maxLength={1600}
              rows={3}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder="Explain the comparison with an example from the source."
              className="block w-full rounded-lg border border-pf-border bg-pf-surface p-2"
            />
          </label>
        </>
      )}
      {!mock && mode && (
        <p>
          PaperForge sends only the selected slides’ visible text, cited evidence and your
          instructions to{" "}
          {mode === "openai-compatible" ? "your configured AI server" : "an external AI service"}.{" "}
          {mode === "openai-compatible"
            ? null
            : mode === "free-tier"
              ? "The provider may use submissions to improve its services."
              : mode === "funded"
                ? "This uses the configured AI budget."
                : ""}
        </p>
      )}
      {(error || failure) && (
        <p role="alert" className="text-pf-error">
          {error || failure}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={Boolean(problem) || (!mock && (!mode || !instructions.trim()))}
          onClick={() => void revise()}
        >
          {busy ? "Regenerating…" : "Regenerate selected slides"}
        </Button>
        <Button size="sm" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}
