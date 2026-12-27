import {
  slidePresentation,
  type Slide,
  type SlideArtwork,
  type SlideParagraph,
  type SlidePage,
  type SlideTextArea,
  type SlideThemeId,
} from "@paperforge/shared";
import { Fragment, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button, IconButton } from "./Controls";
import { VisualPreview, measureEquation } from "./VisualPreview";
import type { ReactNode } from "react";

const { width, height } = slidePresentation;
const horizontal = (points: number) => `${(100 * points) / width}%`;
const vertical = (points: number) => `${(100 * points) / height}%`;
/** Type and strokes scale with the slide, not with the page. */
const scaled = (points: number) => `${(100 * points) / width}cqw`;

function PreviewText({ area, paragraph }: { area: SlideTextArea; paragraph: SlideParagraph }) {
  const { lines, list, indent } = paragraph;
  const title = area.role === "title" || area.role === "continuation";
  const bold = title || area.role === "statement" || paragraph.heading;
  const Tag = list ? "li" : title ? "h3" : paragraph.heading ? "h4" : "p";
  return (
    <Tag
      className={"absolute m-0 whitespace-pre " + (bold ? "font-bold" : "font-normal")}
      style={{
        left: horizontal(area.x + indent),
        top: vertical(paragraph.y),
        width: horizontal(area.width - indent),
        fontSize: scaled(area.pointSize),
        lineHeight: area.lineHeight / area.pointSize,
      }}
    >
      {list && (
        <span
          aria-hidden="true"
          className={lines[0]?.[0]?.marks?.includes("bold") ? "absolute font-bold" : "absolute"}
          style={{ left: `-${scaled(indent)}` }}
        >
          {list.type === "unorderedList" ? "•" : `${list.number}.`}
        </span>
      )}
      {lines.map((line, lineIndex) => (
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

function groupListItems(paragraphs: SlideParagraph[]) {
  const groups: SlideParagraph[][] = [];
  for (const paragraph of paragraphs) {
    const group = groups.at(-1);
    if (group && paragraph.list && group[0]!.list?.key === paragraph.list.key) {
      group.push(paragraph);
    } else {
      groups.push([paragraph]);
    }
  }
  return groups;
}

function Artwork({ shape, color }: { shape: SlideArtwork; color: string }) {
  return (
    <div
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
        opacity: shape.opacity,
        ...(shape.stroke
          ? { border: `${scaled(shape.stroke)} solid ${color}` }
          : { backgroundColor: color }),
      }}
    />
  );
}

function Footer({ theme, text, number }: { theme: SlideThemeId; text?: string; number: number }) {
  const footer = slidePresentation.footer(theme, text);
  const strip = [
    { ...footer.text, align: "text-left", text },
    { ...footer.number, align: "text-right", text: number },
  ];
  return strip.map((box) => (
    <p
      key={box.align}
      className={`absolute m-0 whitespace-pre ${box.align}`}
      style={{
        left: horizontal(box.x),
        top: vertical(box.y),
        width: horizontal(box.width),
        fontSize: scaled(footer.pointSize),
        lineHeight: scaled(box.height),
      }}
    >
      {box.text}
    </p>
  ));
}

export function SlidePreview({
  slide,
  theme,
  number,
  footer,
  thumbnail,
  canvas,
  pageSlot,
  editor,
}: {
  slide: Slide;
  theme: SlideThemeId;
  /** The PowerPoint slide number of the first page. Without it the preview has no footer strip. */
  number?: number;
  footer?: string;
  thumbnail?: boolean;
  canvas?: boolean;
  /** Omit for inline navigation. A hidden review layer has no slot. */
  pageSlot?: HTMLElement | null;
  editor?: {
    onCitation?: (text: string) => void;
    hideVisualPicture?: boolean;
    pages: SlidePage[];
    index: number;
    onPage: (index: number) => void;
    text: ReactNode;
  };
}) {
  const supplied = editor?.pages;
  const pages = useMemo(
    () => supplied ?? slidePresentation.layout(slide, theme, measureEquation),
    [supplied, slide, theme],
  );
  const [current, setCurrent] = useState(0);
  const index = editor?.index ?? current;
  const setIndex = editor?.onPage ?? setCurrent;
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
      {[...page.artwork, ...page.rules].map((shape, index) => (
        <Artwork key={index} shape={shape} color={page.accent} />
      ))}
      {page.visual && (
        <VisualPreview
          onCitation={editor?.onCitation}
          hidePicture={editor?.hideVisualPicture}
          area={page.visual}
          refs={slide.sourceReferences}
          theme={theme}
        />
      )}
      {page.areas
        .filter((area) => !editor || area.role === "continuation")
        .map((area) => (
          <div
            key={area.role}
            style={{
              fontFamily: ["title", "continuation", "statement"].includes(area.role)
                ? page.heading.family
                : undefined,
            }}
          >
            {groupListItems(area.paragraphs).map((group, index) => {
              const text = group.map((paragraph, item) => (
                <PreviewText key={item} area={area} paragraph={paragraph} />
              ));
              const list = group[0]!.list;
              if (!list) return <Fragment key={index}>{text}</Fragment>;
              const List = list.type === "orderedList" ? "ol" : "ul";
              return (
                <List key={index} role="list" className="m-0 list-none p-0">
                  {text}
                </List>
              );
            })}
          </div>
        ))}
      {editor?.text}
      {number !== undefined && <Footer theme={theme} text={footer} number={number + pageIndex} />}
    </article>
  );
  const controls = !thumbnail && pages.length > 1 && (
    <div
      className={
        pageSlot
          ? "flex items-center gap-1 whitespace-nowrap text-xs tabular-nums"
          : "mt-2.5 flex flex-wrap items-center justify-between gap-2 text-sm"
      }
      aria-label="Continuation pages"
      onMouseDown={(event) => {
        if (editor && document.activeElement?.closest(".ed-slide-canvas")) event.preventDefault();
      }}
    >
      <p role="status" className="text-ed-ink-2">
        PPTX page {pageIndex + 1} of {pages.length}
        {!pageSlot && " for this slide"}
      </p>
      {pageSlot ? (
        <>
          <IconButton
            compact
            label="Previous page"
            disabled={pageIndex === 0}
            onClick={() => setIndex(pageIndex - 1)}
          >
            <ChevronLeft />
          </IconButton>
          <IconButton
            compact
            label="Next page"
            disabled={pageIndex === pages.length - 1}
            onClick={() => setIndex(pageIndex + 1)}
          >
            <ChevronRight />
          </IconButton>
        </>
      ) : (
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
      )}
    </div>
  );
  return (
    <>
      {canvas ? <div className="ed-slide-canvas">{article}</div> : article}
      {pageSlot === undefined ? controls : pageSlot && createPortal(controls, pageSlot)}
    </>
  );
}
