import {
  slidePresentation,
  type PlacedSlideText,
  type Slide,
  type SlideTextSize,
  type SlideThemeId,
} from "@paperforge/shared";
import { Fragment, useMemo, useState } from "react";

import { Button } from "../../components/studio";
import type { ReactNode } from "react";

const { width, height } = slidePresentation;
const horizontal = (points: number) => `${(100 * points) / width}%`;
const vertical = (points: number) => `${(100 * points) / height}%`;

function PreviewText({ box, font }: { box: PlacedSlideText; font: string }) {
  const Tag = box.list
    ? "li"
    : box.role === "title"
      ? "h3"
      : box.role === "columnHeading"
        ? "h4"
        : "p";
  return (
    <Tag
      className="absolute m-0 whitespace-pre font-normal"
      style={{
        left: horizontal(box.x + box.indent),
        top: vertical(box.y),
        width: horizontal(box.width - box.indent),
        fontFamily: font,
        fontSize: `${(100 * box.pointSize) / width}cqw`,
        lineHeight: box.lineHeight / box.pointSize,
      }}
    >
      {box.marker !== undefined && (
        <span
          aria-hidden="true"
          className={box.lines[0]?.[0]?.marks?.includes("bold") ? "absolute font-bold" : "absolute"}
          style={{ left: `-${(100 * box.indent) / width}cqw` }}
        >
          {box.marker === "bullet" ? "•" : `${box.marker}.`}
        </span>
      )}
      {box.lines.map((line, lineIndex) => (
        <Fragment key={lineIndex}>
          {lineIndex > 0 && <br />}
          {line.length === 0 && "\u00a0"}
          {line.map(({ text, marks }, runIndex) => {
            const inline = marks?.includes("italic") ? <em>{text}</em> : text;
            return (
              <Fragment key={runIndex}>
                {marks?.includes("bold") ? <strong>{inline}</strong> : inline}
              </Fragment>
            );
          })}
        </Fragment>
      ))}
    </Tag>
  );
}

function groupListItems(text: PlacedSlideText[]) {
  const groups: PlacedSlideText[][] = [];
  for (const box of text) {
    const group = groups.at(-1);
    const first = group?.[0];
    if (group && box.list && first?.list?.key === box.list.key && first.x === box.x) {
      group.push(box);
    } else {
      groups.push([box]);
    }
  }
  return groups;
}

export function SlidePreview({
  slide,
  theme,
  textSize = "standard",
  thumbnail,
  canvas,
  overlay,
}: {
  slide: Slide;
  theme: SlideThemeId;
  textSize?: SlideTextSize;
  thumbnail?: boolean;
  canvas?: boolean;
  overlay?: (boxes: PlacedSlideText[]) => ReactNode;
}) {
  const pages = useMemo(
    () => slidePresentation.layout(slide, theme, textSize),
    [slide, theme, textSize],
  );
  const [index, setIndex] = useState(0);
  const pageIndex = Math.min(index, pages.length - 1);
  const page = pages[pageIndex]!;
  const article = (
    <article
      aria-label={slide.title}
      className="@container relative text-left aspect-video overflow-hidden rounded-lg shadow-sm ring-1 ring-black/10"
      style={{
        backgroundColor: page.background,
        color: page.foreground,
        fontFamily: page.body.family,
      }}
    >
      {page.decorations.map((shape, index) => (
        <div
          key={index}
          aria-hidden="true"
          className={
            shape.shape === "ellipse"
              ? "pointer-events-none absolute rounded-full"
              : "pointer-events-none absolute"
          }
          style={{
            left: horizontal(shape.x),
            top: vertical(shape.y),
            width: horizontal(shape.width),
            height: vertical(shape.height),
            backgroundColor: shape.fill,
            opacity: shape.opacity,
            border: shape.stroke
              ? `${(100 * (shape.strokeWidth ?? 1)) / width}cqw solid ${shape.stroke}`
              : undefined,
          }}
        />
      ))}
      {groupListItems(page.text).map((group, index) => {
        const first = group[0]!;
        if (!first.list)
          return (
            <PreviewText
              key={index}
              box={first}
              font={first.role === "title" ? page.heading.family : page.body.family}
            />
          );
        const List = first.list.type === "orderedList" ? "ol" : "ul";
        return (
          <List key={index} role="list" className="m-0 list-none p-0">
            {group.map((box, item) => (
              <PreviewText key={item} box={box} font={page.body.family} />
            ))}
          </List>
        );
      })}
      {overlay?.(page.text)}
    </article>
  );
  return (
    <>
      {canvas ? <div className="ed-slide-canvas">{article}</div> : article}
      {!thumbnail && pages.length > 1 && (
        <div
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2"
          aria-label="Continuation pages"
        >
          <p role="status" className="text-sm text-ed-ink-2">
            {textSize === "standard" ? "PPTX" : "Preview"} page {pageIndex + 1} of {pages.length}{" "}
            for this slide
          </p>
          <div className="flex gap-2">
            <Button
              compact
              variant="secondary"
              disabled={pageIndex === 0}
              onClick={() => setIndex(pageIndex - 1)}
            >
              Previous page
            </Button>
            <Button
              compact
              variant="secondary"
              disabled={pageIndex === pages.length - 1}
              onClick={() => setIndex(pageIndex + 1)}
            >
              Next page
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
