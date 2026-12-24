import {
  SlideLayoutKindSchema,
  type Slide,
  type SlideLayoutKind,
  type SlideOutlineSlide,
} from "@paperforge/shared";
import { richTextToSlideContent, slideContentToRichText, type SlideDoc } from "../../lib/workspace";
import { parseRichText, serialiseRichText } from "../../components/studio";

export const layouts = {
  title: "Title",
  sectionDivider: "Section",
  titleAndContent: "Content",
  twoColumn: "Two columns",
} satisfies Record<SlideLayoutKind, string>;
export const layoutKeys = SlideLayoutKindSchema.options;

export function previewSlide(slide: SlideDoc): Slide {
  if (slide.layout === "titleAndContent")
    return { ...slide, body: richTextToSlideContent(slide.body) };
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
export function editableSlide(slide: Slide): SlideDoc {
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
  if (layout === "titleAndContent")
    return {
      ...base,
      layout,
      body: content(summary),
      ...(visualSuggestion?.kind === "figure" && { visual: visualSuggestion }),
    };
  if (layout === "twoColumn") {
    const lines = summary.split("\n");
    const split = Math.ceil(lines.length / 2);
    return {
      ...base,
      layout,
      leftColumn: { content: content(lines.slice(0, split).join("\n")) },
      rightColumn: { content: content(lines.slice(split).join("\n")) },
    };
  }
  return { ...base, layout, subtitle: summary };
}

export function changeLayout(slide: SlideDoc, layout: SlideLayoutKind): SlideDoc {
  if (slide.layout === layout) return slide;
  const { id, title, sourceReferences, subtitle, speakerNotes, outlineSlideId } = slide;
  const base = { id, title, sourceReferences, subtitle, speakerNotes, outlineSlideId };
  if (layout === "title" || layout === "sectionDivider") return { ...base, layout };
  if (layout === "twoColumn")
    return {
      ...base,
      layout,
      leftColumn: { content: slide.layout === "titleAndContent" ? slide.body : "" },
      rightColumn: { content: "" },
    };
  const body =
    slide.layout === "twoColumn"
      ? [slide.leftColumn, slide.rightColumn]
          .flatMap((c) => [c.heading && literal(c.heading), c.content])
          .filter(Boolean)
          .join("\n")
      : "";
  return { ...base, layout, body };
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
