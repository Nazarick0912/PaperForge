import { rowKey, generalTemplates, slideBank, type SlideTemplate } from "../data";
import { slideRequest, type Refinement } from "../ui/instructions";
import { matches } from "../data/intent";
export type { Refinement } from "../ui/instructions";
export { draftOutline } from "../data";
import { figureTitles } from "../figures";
import type { Slide, Source, FigureId } from "../types";

export const layouts = {
  title: "Title",
  bullets: "Bullet points",
  "two-column": "Two columns",
  callout: "Callout",
  diagram: "Diagram",
};
export type Layout = Slide["layout"];
export const layoutKeys = Object.keys(layouts) as Layout[];
export const themes = {
  chalk: "Slate",
  paper: "Folio",
  cobalt: "Blueprint",
  clay: "Clay",
  iris: "Iris",
};
// The opening activity is private to the presenter. Keep the lecturer's
// order, slide text and style intact when changing the intended audience.
export function openingActivity(slides: Slide[], audience: string, sources: Source[]) {
  const first = slides[0];
  if (!first) return slides;
  const row = matchSlide(
    first,
    sources.find((source) => source.id === first.citation?.sourceId),
  );
  if (figureChanged(first, row) || !row?.discussion || !row.expectedAnswer) return slides;
  const question = row.discussion;
  const answer = row.expectedAnswer;
  let activity: string;
  switch (audience) {
    case "General audience":
      activity =
        question + "\nInvite a guess, then explain the answer in everyday terms. " + answer;
      break;
    case "First-year undergraduates":
      activity = question + "\nWork through the answer together. " + answer;
      break;
    case "Second-year undergraduates":
      activity =
        question + "\nHave pairs compare their reasoning before sharing the answer. " + answer;
      break;
    case "Final-year undergraduates":
      activity = question + "\nAsk for a justification and an assumption it depends on. " + answer;
      break;
    case "Postgraduates":
      activity = question + "\nTest the proposed answer against a change in assumptions. " + answer;
      break;
    default:
      return slides;
  }
  return [{ ...first, notes: activity + "\n\n" + first.notes }, ...slides.slice(1)];
}
export const styles = ["Lecture", "Concise", "With examples"] as const;
export type Style = (typeof styles)[number];

export function spliceCopy<T>(items: T[], index: number, count: number, ...insert: T[]) {
  const updated = items.slice();
  updated.splice(index, count, ...insert);
  return updated;
}

export function move<T>(rows: T[], from: number, to: number) {
  const list = rows.slice();
  const item = list[from];
  if (item !== undefined && to >= 0 && to < list.length) {
    list.splice(from, 1);
    list.splice(to, 0, item);
  }
  return list;
}

export function blankSlide(layout: Layout, figureId: FigureId): Slide {
  const base = { id: crypto.randomUUID(), title: "", notes: "" };
  switch (layout) {
    case "title":
      return { ...base, layout, subtitle: "" };
    case "bullets":
      return { ...base, layout, bullets: [""] };
    case "two-column":
      return { ...base, layout, leftHeading: "", left: [""], rightHeading: "", right: [""] };
    case "diagram":
      return { ...base, layout, figureId, caption: figureTitles[figureId], points: [""] };
    case "callout":
      return { ...base, layout, statement: "", support: "" };
  }
}

export function points(s: Slide): string[] {
  switch (s.layout) {
    case "title":
      return s.subtitle.split("\n");
    case "bullets":
      return s.bullets;
    case "two-column":
      return [...s.left, ...s.right];
    case "diagram":
      return s.points;
    case "callout":
      return [s.statement, ...(s.support ? s.support.split("\n") : [])];
  }
}

// Only the active layout owns the body. Newlines delimit points in a single text field.
export function switchLayout(slide: Slide, layout: Layout, figureId: FigureId): Slide {
  if (slide.layout === layout) return slide;
  const layoutDetails = { ...slide.layoutDetails };
  if (slide.layout === "two-column")
    layoutDetails.columns = {
      leftHeading: slide.leftHeading,
      rightHeading: slide.rightHeading,
      split: slide.left.length,
    };
  if (slide.layout === "diagram")
    layoutDetails.diagram = { figureId: slide.figureId, caption: slide.caption };
  const { id, title, notes, origin, citation } = slide;
  const base = {
    id,
    title,
    notes,
    origin,
    citation,
    layoutDetails,
    notesFigure: slide.notesFigure,
    diagramContentFigure: slide.diagramContentFigure,
  };
  const lines = points(slide);
  switch (layout) {
    case "title":
      return { ...base, layout, subtitle: lines.join("\n") };
    case "bullets":
      return { ...base, layout, bullets: lines };
    case "two-column": {
      const { leftHeading, rightHeading, split } = layoutDetails.columns ?? {
        leftHeading: "Key idea",
        rightHeading: "Details",
        split: Math.ceil(lines.length / 2),
      };
      const middle = Math.max(1, Math.min(split, lines.length - 1));
      return {
        ...base,
        layout,
        leftHeading,
        rightHeading,
        left: lines.slice(0, middle),
        right: lines.slice(middle),
      };
    }
    case "callout":
      return { ...base, layout, statement: lines[0] ?? "", support: lines.slice(1).join("\n") };
    case "diagram": {
      const diagram = layoutDetails.diagram ?? { figureId, caption: figureTitles[figureId] };
      return {
        ...base,
        layout,
        ...diagram,
        diagramContentFigure:
          slide.diagramContentFigure ?? (layoutDetails.diagram ? undefined : diagram.figureId),
        points: lines,
      };
    }
  }
}

export function sourceFigure(source?: Source): FigureId {
  return source?.visuals.find((v) => v.kind === "figure")?.figureId ?? "weighted-graph";
}

function sourceBank(source: Source) {
  return source.subject === "general"
    ? generalTemplates(source.topics[0] || source.title, source.title).slides
    : slideBank(source.subject);
}
function matchSlide(slide: Slide, source?: Source) {
  const key = rowKey(slide.origin);
  if (!key) return;
  const bank = source
    ? sourceBank(source)
    : (["algorithms", "linear-algebra", "cell-biology", "microeconomics"] as const).flatMap((id) =>
        slideBank(id),
      );
  return bank.find((row) => row.id === key);
}
function figureChanged(slide: Slide, row?: SlideTemplate) {
  const current =
    slide.layout === "diagram" ? slide.figureId : slide.layoutDetails?.diagram?.figureId;
  const original = row?.layout === "diagram" ? row.figureId : slide.diagramContentFigure;
  return original !== undefined && current !== original;
}
export function changedDiagram(slide: Slide, source?: Source) {
  return figureChanged(slide, matchSlide(slide, source));
}

export function changeFigure(
  slide: Extract<Slide, { layout: "diagram" }>,
  figureId: FigureId,
  source?: Source,
) {
  if (slide.figureId === figureId) return slide;
  const row = matchSlide(slide, source);
  const automatic =
    slide.caption === figureTitles[slide.figureId] ||
    (row?.layout === "diagram" &&
      [row, ...Object.values(row.variants)].some(
        (item) => item.layout === "diagram" && item.caption === slide.caption,
      ));
  return {
    ...slide,
    figureId,
    diagramContentFigure: slide.diagramContentFigure ?? slide.figureId,
    notesFigure: slide.notes.trim() ? (slide.notesFigure ?? slide.figureId) : figureId,
    caption: automatic ? figureTitles[figureId] : slide.caption,
  };
}

function addExample(slide: Slide, row?: SlideTemplate, source?: Source): Slide {
  const variant = row?.variants.withExample;
  // Titles and callouts store the example in the same text field as the original.
  const example =
    variant?.layout === "title" && row?.layout === "title"
      ? variant.subtitle.slice(row.subtitle.length).trim()
      : variant?.layout === "callout" && row?.layout === "callout"
        ? variant.support.slice(row.support.length).trim()
        : variant?.layout === "two-column"
          ? variant.right.at(-1)
          : variant && points(variant).at(-1);
  const current = points(slide).join(" ");
  const evidence =
    slide.citation?.snippet ??
    source?.sections.find((s) => s.heading === slide.title)?.excerpt ??
    source?.sections[0]?.excerpt;
  const excerpt = evidence?.split(/(?<=[.?])\s+/);
  const line = [example, ...(excerpt ?? [])].find((text) => text && !current.includes(text));
  if (!line) return slide;
  switch (slide.layout) {
    case "title":
      return { ...slide, subtitle: [slide.subtitle, line].filter(Boolean).join(" ") };
    case "callout":
      return { ...slide, support: [slide.support, line].filter(Boolean).join(" ") };
    case "diagram":
      return { ...slide, points: [...slide.points, line] };
    case "bullets":
      return { ...slide, bullets: [...slide.bullets, line] };
    case "two-column":
      return { ...slide, right: [...slide.right, line] };
  }
}

function shorten(slide: Slide, row?: SlideTemplate): Slide {
  if (!row?.short) return slide;
  const originals = points(row);
  const revised = points(slide).map((point, i) => {
    const concise = row.short?.[i];
    return point === originals[i] && concise?.trim() ? concise : point;
  });
  return withPoints(slide, revised, slide.layout === "two-column" ? slide.left.length : 0);
}
export function shortenLabel(slide: Slide, next: Slide) {
  const original = points(slide);
  const changed = points(next).filter((point, i) => point !== original[i]).length;
  return changed === original.length
    ? "Shortened"
    : "Shortened " + changed + " of " + original.length + " points";
}
function simplify(slide: Slide, row?: SlideTemplate): Slide {
  if (!row || JSON.stringify(points(row)) !== JSON.stringify(points(slide))) return slide;
  const simplified = row.variants.simplified;
  const plain = points(simplified);
  return withPoints(
    slide,
    plain,
    simplified.layout === "two-column" ? simplified.left.length : Math.ceil(plain.length / 2),
  );
}
function withPoints(slide: Slide, plain: string[], split: number): Slide {
  switch (slide.layout) {
    case "title":
      return { ...slide, subtitle: plain.join("\n") };
    case "callout":
      return { ...slide, statement: plain[0] ?? "", support: plain.slice(1).join("\n") };
    case "diagram":
      return { ...slide, points: plain };
    case "bullets":
      return { ...slide, bullets: plain };
    case "two-column": {
      return { ...slide, left: plain.slice(0, split), right: plain.slice(split) };
    }
  }
}

export function refine(
  slide: Slide,
  mode: Refinement,
  figure: FigureId,
  instruction: string,
  source?: Source,
): Slide {
  const { intent, title, topic } = slideRequest(mode, instruction);
  const row = matchSlide(slide, source);
  if (figureChanged(slide, row) && intent !== "retitle" && intent !== "diagram") return slide;
  switch (intent) {
    case "unknown":
      return slide;
    case "retitle":
      return title && title !== slide.title ? { ...slide, title } : slide;
    case "discussion": {
      const question = row?.discussion;
      if (!question || slide.notes.includes(question)) return slide;
      if (
        topic &&
        !matches(
          topic.replace(/\b(?:between|directly|link|of)\b/gi, " "),
          question,
          row.expectedAnswer ?? "",
        )
      )
        return slide;
      return { ...slide, notes: [slide.notes, question].filter(Boolean).join("\n") };
    }
    case "diagram": {
      if (
        slide.layout === "diagram" ||
        !source?.visuals.some((v) => v.kind === "figure" && v.figureId === figure)
      )
        return slide;
      return switchLayout(slide, "diagram", figure);
    }
    case "withExample":
      return addExample(slide, row, source);
    case "shortened":
    case "simplified": {
      const result = intent === "shortened" ? shorten(slide, row) : simplify(slide, row);
      return points(result).join("\n") === points(slide).join("\n") ? slide : result;
    }
  }
}
