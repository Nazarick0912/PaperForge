import {
  MAX_SLIDES_PER_REQUEST,
  SlideDeckSchema,
  SlideSchema,
  checkSlideOutlineConformity,
  type Slide,
  type SlideDeck,
  type SlideOutline,
  type SlideOutlineSection,
  type SlideOutlineSlide,
  type SlideThemeId,
  type SourceReference,
} from "@paperforge/shared";
import { errorMessage } from "../../lib/workspace";
import { positions } from "./deck";

export interface DeckPart {
  outline: SlideOutline;
  otherSlides: string[];
  from: number;
  to: number;
}

function slideKey(section: SlideOutlineSection, row: SlideOutlineSlide) {
  return JSON.stringify([section.id, section.title, section.learningObjectives, row]);
}

/** Keep sections together where they fit. Skip finished rows before scheduling requests. */
function deckParts(outline: SlideOutline, finished: Map<string, Slide>): DeckPart[] {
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
  const waiting: DeckPart[] = [];
  let offset = 0;
  for (const group of groups) {
    let part: DeckPart | undefined;
    for (const section of group) {
      for (const row of section.slides) {
        offset++;
        if (finished.has(slideKey(section, row))) {
          part = undefined;
          continue;
        }
        if (!part) {
          part = {
            outline: { ...outline, sourceReferences: [], sections: [] },
            from: offset,
            to: offset,
            otherSlides: [],
          };
          waiting.push(part);
        }
        const sections = part.outline.sections;
        if (sections.at(-1)?.id !== section.id) sections.push({ ...section, slides: [] });
        sections.at(-1)!.slides.push(row);
        part.to = offset;
      }
    }
  }
  for (const part of waiting) {
    part.otherSlides = all.flatMap(({ slide }, i) =>
      i + 1 < part.from || i + 1 > part.to ? [slide.title.slice(0, 160)] : [],
    );
  }
  return waiting;
}

export function unique(references: SourceReference[]) {
  const key = (ref: SourceReference) => (ref.documentId + ":" + ref.segmentId).toLowerCase();
  return [...new Map(references.map((ref) => [key(ref), ref])).values()];
}

function joinParts(
  outline: SlideOutline,
  theme: SlideThemeId,
  finished: Map<string, Slide>,
): SlideDeck {
  const sections = outline.sections.map((plan) => {
    const slides = plan.slides.map((row) => finished.get(slideKey(plan, row))!);
    return {
      id: crypto.randomUUID(),
      outlineSectionId: plan.id,
      title: plan.title,
      learningObjectives: plan.learningObjectives,
      slides,
      sourceReferences: unique(slides.flatMap((slide) => slide.sourceReferences)),
    };
  });
  const deck = SlideDeckSchema.safeParse({
    id: crypto.randomUUID(),
    title: outline.title,
    outlineId: outline.id,
    aspectRatio: "16:9",
    theme,
    sections,
    sourceReferences: unique(sections.flatMap((section) => section.sourceReferences)),
  });
  if (!deck.success || !checkSlideOutlineConformity(deck.data, outline).conforms)
    throw new Error("The finished slides do not match the outline. Draft the outline again.");
  return deck.data;
}

export function restoreParts(raw: string) {
  const parts = new Map<string, Slide>();
  try {
    for (const [key, value] of JSON.parse(raw || "[]")) {
      const slide = SlideSchema.safeParse(value);
      if (typeof key === "string" && slide.success) parts.set(key, slide.data);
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
  serial = false,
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
  serial?: boolean;
  finished: Map<string, Slide>;
  write: (part: DeckPart) => Promise<SlideDeck>;
  onWriting: (from: number, label: string) => void;
  onFinished: () => void;
  signal: AbortSignal;
}): Promise<SlideDeck> {
  const keys = new Set(
    outline.sections.flatMap((section) => section.slides.map((row) => slideKey(section, row))),
  );
  for (const key of finished.keys()) if (!keys.has(key)) finished.delete(key);
  const waiting = deckParts(outline, finished);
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
    onWriting(first.from, `Writing ${unit} ${label} of ${keys.size}`);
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
        if (!checkSlideOutlineConformity(deck, part.outline).conforms)
          throw new Error("The finished slides do not match the outline.");
        for (const [s, section] of part.outline.sections.entries()) {
          for (const [i, row] of section.slides.entries()) {
            finished.set(slideKey(section, row), deck.sections[s]!.slides[i]!);
          }
        }
        onFinished();
      } catch (error) {
        failure ??= { part, error };
      } finally {
        active.delete(part);
        if (!waiting.length || failure) report();
      }
    }
  }
  await Promise.all([work(), serial ? undefined : work()]);
  signal.throwIfAborted();
  if (failure) {
    const { part, error } = failure;
    if (part.from === 1 && part.to === keys.size) throw error;
    throw new Error(
      (part.from === part.to
        ? "Slide " + part.from + " was not written. "
        : "Slides " + part.from + "–" + part.to + " were not written. ") +
        errorMessage(error) +
        (finished.size ? " Finished slides are kept." : ""),
      { cause: error },
    );
  }
  return joinParts(outline, theme, finished);
}
