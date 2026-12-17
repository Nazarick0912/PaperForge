import { SlideDeckSchema, type SlideDeck, type Slide } from "@paperforge/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { isApiClientError } from "../../lib/api/errors";
import { reviseTeachingSlides } from "../../lib/api/slides";
import { useSlideMode } from "./GenerateDeck";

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
      slides: section.slides.map((slide) => byId.get(slide.id) ?? slide),
    })),
  });
}

export function CustomizeSlides({
  deck,
  index,
  busy,
  setBusy,
  onApply,
  onClose,
}: {
  deck: SlideDeck;
  index: number;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onApply: (deck: SlideDeck) => void;
  onClose: () => void;
}) {
  const { mode, error } = useSlideMode();
  const [selection, setSelection] = useState(String(index + 1));
  const [instructions, setInstructions] = useState("");
  const [failure, setFailure] = useState("");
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
    if (controller.current || !mode || problem || !instructions.trim()) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setFailure("");
    try {
      const updated = await reviseTeachingSlides(selected, instructions, mode, request.signal);
      if (!request.signal.aborted) onApply(applyRevisions(deck, selected, updated));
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
      <p>
        PaperForge sends only the selected slides’ visible text, cited evidence and your
        instructions to an external AI service.{" "}
        {mode === "free-tier"
          ? "The provider may use submissions to improve its services."
          : mode === "funded"
            ? "This uses the configured AI budget."
            : ""}
      </p>
      {(error || failure) && (
        <p role="alert" className="text-pf-error">
          {error || failure}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!mode || Boolean(problem) || !instructions.trim()}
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
