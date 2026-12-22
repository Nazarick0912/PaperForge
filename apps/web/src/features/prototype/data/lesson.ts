import type { FigureId, Slide } from "../types";
import { context, type SlideTemplate, type Ref } from "./bank";

type Lines = [string, ...string[]];

export function slide(
  id: string,
  ref: Ref,
  layout: "title" | "bullets" | "callout" | FigureId,
  title: string,
  briefTitle: string,
  lines: Lines,
  concise: Lines,
  plain: Lines,
  example: string,
  notes: string,
  discussion: string,
  expectedAnswer: string,
): SlideTemplate {
  const { citation } = context(ref);
  function build(key: string, heading: string, [first, ...rest]: Lines): Slide {
    const base = { origin: id, id: key, title: heading, notes, citation };
    if (layout === "title") return { ...base, layout, subtitle: [first, ...rest].join(" ") };
    if (layout === "bullets") return { ...base, layout, bullets: [first, ...rest] };
    if (layout === "callout") return { ...base, layout, statement: first, support: rest.join(" ") };
    return {
      ...base,
      layout: "diagram",
      figureId: layout,
      caption: heading === briefTitle ? title : briefTitle,
      points: [first, ...rest],
    };
  }
  return {
    ...build(id, title, lines),
    short: concise,
    discussion,
    expectedAnswer,
    variants: {
      shortened: build(id + "-s", briefTitle, concise),
      withExample: build(id + "-x", title, [...lines, example]),
      simplified: build(id + "-p", title, plain),
    },
  };
}

type Column = { heading: string; points: string[]; short: string[]; plain: string[] };
export function columns(
  id: string,
  ref: Ref,
  title: string,
  briefTitle: string,
  left: Column,
  right: Column,
  example: string,
  notes: string,
  discussion: string,
  expectedAnswer: string,
): SlideTemplate {
  const { citation } = context(ref);
  function build(key: string, heading: string, a: string[], b: string[]): Slide {
    return {
      origin: id,
      id: key,
      title: heading,
      layout: "two-column",
      leftHeading: left.heading,
      left: [...a],
      rightHeading: right.heading,
      right: [...b],
      notes,
      citation,
    };
  }
  return {
    ...build(id, title, left.points, right.points),
    short: [...left.short, ...right.short],
    discussion,
    expectedAnswer,
    variants: {
      shortened: build(id + "-s", briefTitle, left.short, right.short),
      withExample: build(id + "-x", title, left.points, [...right.points, example]),
      simplified: build(id + "-p", title, left.plain, right.plain),
    },
  };
}
