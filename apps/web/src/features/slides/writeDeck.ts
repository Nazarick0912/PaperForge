import {
  MAX_SLIDES_PER_REQUEST,
  SlideDeckSchema,
  checkSlideOutlineConformity,
  type SlideDeck,
  type SlideOutline,
  type SlideThemeId,
  type SourceReference,
} from "@paperforge/shared";
import { errorMessage } from "../../lib/workspace";
import { positions } from "./deck";

export interface DeckPart {
  /** Changes when the educator edits a slide in this part. */
  key: string;
  outline: SlideOutline;
  otherSlides: string[];
  from: number;
  to: number;
}

/** Splits a deck into requests, keeping sections together where they fit. */
export function deckParts(outline: SlideOutline): DeckPart[] {
  const pieces = outline.sections.flatMap((section) => {
    const { length } = section.slides;
    const parts = Math.ceil(length / MAX_SLIDES_PER_REQUEST);
    return Array.from({ length: parts }, (_, i) => ({
      ...section,
      // The server rebuilds these from the slides.
      sourceReferences: [],
      slides: section.slides.slice(
        Math.floor((i * length) / parts),
        Math.floor(((i + 1) * length) / parts),
      ),
    }));
  });
  const groups: SlideOutline["sections"][] = [];
  for (const piece of pieces) {
    const group = groups.at(-1);
    if (group && positions(group).length + piece.slides.length <= MAX_SLIDES_PER_REQUEST)
      group.push(piece);
    else groups.push([piece]);
  }
  const all = positions(outline.sections);
  let written = 0;
  return groups.map((sections) => {
    const from = written + 1;
    written += positions(sections).length;
    const to = written;
    return {
      key: JSON.stringify([
        outline.id,
        outline.title,
        sections.map(({ id, title, slides }) => [
          id,
          title,
          slides.map((row) => [row.id, row.title, row.summary, row.layout]),
        ]),
      ]),
      outline: { ...outline, sourceReferences: [], sections },
      otherSlides: all.flatMap(({ slide }, i) =>
        i + 1 < from || i + 1 > to ? [slide.title.slice(0, 160)] : [],
      ),
      from,
      to,
    };
  });
}

function unique(references: SourceReference[]) {
  const key = (ref: SourceReference) => (ref.documentId + ":" + ref.segmentId).toLowerCase();
  return [...new Map(references.map((ref) => [key(ref), ref])).values()];
}

export function joinParts(
  outline: SlideOutline,
  theme: SlideThemeId,
  decks: SlideDeck[],
): SlideDeck {
  const written = decks.flatMap((deck) => deck.sections);
  const sections = outline.sections.map((plan) => {
    const found = written.filter((section) => section.outlineSectionId === plan.id);
    return {
      ...found[0],
      slides: found.flatMap((section) => section.slides),
      sourceReferences: unique(found.flatMap((section) => section.sourceReferences)),
    };
  });
  const deck = SlideDeckSchema.safeParse({
    ...decks[0],
    theme,
    sections,
    sourceReferences: unique(sections.flatMap((section) => section.sourceReferences)),
  });
  if (!deck.success || !checkSlideOutlineConformity(deck.data, outline).conforms)
    throw new Error("The finished slides do not match the outline. Draft the outline again.");
  return deck.data;
}

export function restoreParts(raw: string) {
  const parts = new Map<string, SlideDeck>();
  try {
    for (const [key, value] of JSON.parse(raw || "[]")) {
      const deck = SlideDeckSchema.safeParse(value);
      if (typeof key === "string" && deck.success) parts.set(key, deck.data);
    }
  } catch {
    parts.clear();
  }
  return parts;
}

/**
 * Writes the parts that are not in `finished`, two at a time. After a failure the other request
 * can finish and no new one starts, so a retry only sends what is missing.
 */
export async function writeDeck({
  outline,
  theme,
  finished,
  write,
  onWriting,
  onFinished,
  signal,
}: {
  outline: SlideOutline;
  theme: SlideThemeId;
  finished: Map<string, SlideDeck>;
  write: (part: DeckPart) => Promise<SlideDeck>;
  onWriting: (from: number, label: string) => void;
  onFinished: () => void;
  signal: AbortSignal;
}): Promise<SlideDeck> {
  const parts = deckParts(outline);
  const keys = new Set(parts.map((part) => part.key));
  for (const key of finished.keys()) if (!keys.has(key)) finished.delete(key);
  const waiting = parts.filter((part) => !finished.has(part.key));
  const active = new Set<DeckPart>();
  let failure: { part: DeckPart; error: unknown } | undefined;
  function report() {
    const current = [...active];
    const [first, second] = current;
    if (!first || signal.aborted) return;
    const range = ({ from, to }: DeckPart) => (from === to ? String(from) : `${from}–${to}`);
    const label =
      second && second.from === first.to + 1
        ? `${first.from}–${second.to}`
        : current.map(range).join(" and ");
    const unit = !second && first.from === first.to ? "slide" : "slides";
    onWriting(first.from, `Writing ${unit} ${label} of ${parts.at(-1)!.to}`);
  }
  async function work() {
    while (!failure && !signal.aborted) {
      const part = waiting.shift();
      if (!part) return;
      active.add(part);
      report();
      try {
        const deck = await write(part);
        signal.throwIfAborted();
        finished.set(part.key, deck);
        onFinished();
      } catch (error) {
        failure ??= { part, error };
      } finally {
        active.delete(part);
        if (!waiting.length || failure) report();
      }
    }
  }
  await Promise.all([work(), work()]);
  signal.throwIfAborted();
  if (failure) {
    const { part, error } = failure;
    if (parts.length === 1) throw error;
    throw new Error(
      `Slides ${part.from}–${part.to} were not written. ${errorMessage(error)}` +
        (finished.size ? " Finished slides are kept." : ""),
      { cause: error },
    );
  }
  return joinParts(
    outline,
    theme,
    parts.map((part) => finished.get(part.key)!),
  );
}
