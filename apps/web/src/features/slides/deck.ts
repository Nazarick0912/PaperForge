import {
  layoutHoldsVisual,
  SlideLayoutKindSchema,
  slideVisual,
  type Slide,
  type SlideLayoutKind,
  type SlideOutlineSlide,
} from "@paperforge/shared";
import {
  richTextToSlideBody,
  richTextToSlideContent,
  slideContentToRichText,
  type SlideDoc,
} from "../../lib/workspace";
import { parseRichText, serialiseRichText } from "../../components/studio";
import { rowsOf, serialize, text } from "./slideEditing";

export const layouts = {
  title: "Title",
  sectionDivider: "Section",
  titleAndContent: "Content",
  twoColumn: "Two columns",
  callout: "Callout",
} satisfies Record<SlideLayoutKind, string>;
export const layoutKeys = SlideLayoutKindSchema.options;

/** A slide whose layout can hold a visual. */
export type VisualSlide = Extract<
  SlideDoc,
  { layout: "titleAndContent" | "twoColumn" | "callout" }
>;
export function holdsVisual(slide: SlideDoc): slide is VisualSlide {
  return layoutHoldsVisual(slide.layout);
}

export function previewSlide(slide: SlideDoc): Slide {
  if (slide.layout === "callout") {
    const { explanation, ...rest } = slide;
    return { ...rest, ...(explanation && { explanation: richTextToSlideContent(explanation) }) };
  }
  if (slide.layout === "titleAndContent")
    return { ...slide, body: richTextToSlideBody(slide.body, !!slide.visual) };
  if (slide.layout === "twoColumn")
    return {
      ...slide,
      leftColumn: {
        ...slide.leftColumn,
        content: richTextToSlideContent(slide.leftColumn.content),
      },
      rightColumn: {
        ...slide.rightColumn,
        content: richTextToSlideContent(slide.rightColumn.content),
      },
    };
  return slide;
}
/** The slide as it is being edited. Blank lines beside a visual stay on the canvas until saving
 * drops them, so the caret can sit on them and Backspace can remove them. */
export function draftSlide(slide: SlideDoc): Slide {
  return slide.layout === "titleAndContent" && slide.body
    ? { ...slide, body: richTextToSlideBody(slide.body, false) }
    : previewSlide(slide);
}
export function editableSlide(slide: Slide): SlideDoc {
  if (slide.layout === "callout") {
    const { explanation, ...rest } = slide;
    return { ...rest, ...(explanation && { explanation: slideContentToRichText(explanation) }) };
  }
  if (slide.layout === "titleAndContent")
    return { ...slide, body: slideContentToRichText(slide.body) };
  if (slide.layout === "twoColumn")
    return {
      ...slide,
      leftColumn: {
        ...slide.leftColumn,
        content: slideContentToRichText(slide.leftColumn.content),
      },
      rightColumn: {
        ...slide.rightColumn,
        content: slideContentToRichText(slide.rightColumn.content),
      },
    };
  return slide;
}
export const plain = (rich: string) =>
  parseRichText(rich)
    .map((p) => p.text)
    .join("");
export const literal = (text: string) => serialiseRichText([{ text }]);

export function outlinePreview(row: SlideOutlineSlide): Slide {
  const { summary = "", layout = "titleAndContent", visualSuggestion, ...base } = row;
  const content = (text: string) => richTextToSlideContent(literal(text));
  const visual = visualSuggestion?.kind === "figure" && { visual: visualSuggestion };
  if (layout === "titleAndContent")
    return { ...base, layout, body: richTextToSlideBody(literal(summary), !!visual), ...visual };
  if (layout === "callout") return { ...base, layout, statement: summary, ...visual };
  if (layout === "twoColumn") {
    const lines = summary.split("\n");
    const split = Math.ceil(lines.length / 2);
    return {
      ...base,
      layout,
      leftColumn: { content: content(lines.slice(0, split).join("\n")) },
      rightColumn: { content: content(lines.slice(split).join("\n")) },
      ...visual,
    };
  }
  return { ...base, layout, subtitle: summary };
}

/** All the text of a slide in one rich text field. */
function bodyText(slide: SlideDoc) {
  switch (slide.layout) {
    case "titleAndContent":
      return slide.body;
    case "twoColumn":
      return [slide.leftColumn, slide.rightColumn]
        .flatMap((c) => [c.heading && literal(c.heading), c.content])
        .filter(Boolean)
        .join("\n");
    case "callout":
      return [slide.statement && literal(slide.statement), slide.explanation]
        .filter(Boolean)
        .join("\n");
    default:
      return "";
  }
}

export function changeLayout(slide: SlideDoc, layout: SlideLayoutKind): SlideDoc {
  if (slide.layout === layout) return slide;
  const { id, title, sourceReferences, subtitle, speakerNotes, outlineSlideId } = slide;
  const base = { id, title, sourceReferences, subtitle, speakerNotes, outlineSlideId };
  if (layout === "title" || layout === "sectionDivider") return { ...base, layout };
  const visual = slideVisual(slide);
  const next = { ...base, ...(visual && { visual }) };
  const body = bodyText(slide);
  if (layout === "twoColumn")
    return { ...next, layout, leftColumn: { content: body }, rightColumn: { content: "" } };
  if (layout === "titleAndContent") return { ...next, layout, body };
  // The first line becomes the statement and the rest explains it.
  const [first, ...rest] = rowsOf(body, true);
  const explanation = rest.length ? serialize(rest, true) : "";
  return { ...next, layout, statement: text(first!), ...(explanation && { explanation }) };
}

export function positions<T>(sections: { slides: T[] }[]) {
  return sections.flatMap((section, s) => section.slides.map((slide, i) => ({ slide, s, i })));
}
export function moveSlide<T>(sections: { slides: T[] }[], from: number, to: number) {
  const rows = positions(sections);
  const start = rows[from],
    end = rows[to];
  if (!start || !end || start === end) return;
  const source = sections[start.s]!;
  source.slides.splice(start.i, 1);
  const target = sections[end.s]!;
  target.slides.splice(end.i + Number(start.s !== end.s && to > from), 0, start.slide);
  if (!source.slides.length) sections.splice(start.s, 1);
}
