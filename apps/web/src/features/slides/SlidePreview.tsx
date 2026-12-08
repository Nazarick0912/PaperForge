import type {
  Slide,
  SlideColumn,
  SlideContent,
  SlideThemeId,
  TextInlineNode,
} from "@paperforge/shared";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { slideTextSizes, slideThemes, type SlideTextSize } from "./slide-themes";

function SlideText({ inlines }: { inlines: TextInlineNode[] }) {
  return inlines.map(({ text, marks }, index) => {
    let content: ReactNode = text;
    if (marks?.includes("bold")) content = <strong>{content}</strong>;
    if (marks?.includes("italic")) content = <em>{content}</em>;
    return <span key={index}>{content}</span>;
  });
}

function ContentBlocks({ content }: { content: SlideContent }) {
  return (
    <div className="space-y-[1.1cqw] wrap-anywhere whitespace-pre-wrap">
      {content.blocks.map((block, index) => {
        if (block.type === "paragraph") {
          return (
            <p key={index}>
              <SlideText inlines={block.inlines} />
            </p>
          );
        }

        const List = block.type === "orderedList" ? "ol" : "ul";
        const marker = block.type === "orderedList" ? "list-decimal" : "list-disc";

        return (
          <List key={index} className={`${marker} space-y-[0.6cqw] ps-[max(1rem,2.9cqw)]`}>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>
                <SlideText inlines={item.inlines} />
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}

function Column({ column }: { column: SlideColumn }) {
  return (
    <div className="min-w-0 border-t-2 border-[color:var(--slide-accent)]/55 bg-current/5 p-[2cqw]">
      {column.heading && (
        <h4
          className="mb-[0.8cqw] font-semibold wrap-anywhere"
          style={{ fontSize: "calc(var(--slide-body-size) * 1.15)" }}
        >
          {column.heading}
        </h4>
      )}
      <ContentBlocks content={column.content} />
    </div>
  );
}

export function SlidePreview({
  slide,
  theme,
  textSize,
}: {
  slide: Slide;
  theme: SlideThemeId;
  textSize: SlideTextSize;
}) {
  const titleId = useId();
  const warningId = useId();
  const canvasRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [hasOverflow, setHasOverflow] = useState(false);
  const isDivider = slide.layout === "sectionDivider";
  const isIntro = slide.layout === "title" || isDivider;
  const palette = slideThemes[theme];
  const { titlePt, bodyPt } = slideTextSizes[textSize];
  // A wide 16:9 slide is 960 points across. Scale to the browser canvas width.
  const titleSize = `max(${(titlePt / 40) * 0.9}rem, ${titlePt / 9.6}cqw)`;
  const bodySize = `max(${(bodyPt / 24) * 0.625}rem, ${bodyPt / 9.6}cqw)`;
  const presentationStyle = {
    backgroundColor: isDivider ? palette.divider : palette.background,
    color: isDivider ? palette.dividerText : palette.foreground,
    fontFamily: palette.body.family,
    "--slide-accent": palette.accent,
    "--slide-body-size": bodySize,
  } as CSSProperties;

  useEffect(() => {
    const canvas = canvasRef.current;
    const content = contentRef.current;
    if (!canvas || !content) return;

    const measure = () =>
      setHasOverflow(
        canvas.clientHeight > 0 &&
          canvas.clientWidth > 0 &&
          (canvas.scrollHeight > canvas.clientHeight + 1 ||
            canvas.scrollWidth > canvas.clientWidth + 1),
      );
    const initialMeasurement = requestAnimationFrame(measure);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(canvas);
    observer?.observe(content);
    return () => {
      cancelAnimationFrame(initialMeasurement);
      observer?.disconnect();
    };
  }, [slide, theme, textSize]);

  return (
    <>
      <article
        aria-labelledby={titleId}
        aria-describedby={hasOverflow ? warningId : undefined}
        className="@container aspect-video overflow-hidden rounded-lg shadow-sm ring-1 ring-black/10"
        style={presentationStyle}
      >
        <div
          ref={canvasRef}
          tabIndex={hasOverflow ? 0 : undefined}
          role={hasOverflow ? "region" : undefined}
          aria-label={hasOverflow ? "Scrollable slide content" : undefined}
          className="relative h-full overflow-auto border-s-[0.9cqw] border-[color:var(--slide-accent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pf-primary"
        >
          {isIntro && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 w-[29%] border-s-[0.15cqw] border-current/20 bg-[var(--slide-accent)]/15 text-[color:var(--slide-accent)]"
            >
              <div className="absolute inset-x-[20%] top-[34%] aspect-square rounded-full border-[0.25cqw] border-current/60" />
              <div className="absolute inset-x-[35%] top-[34%] aspect-square translate-y-1/2 rounded-full border-[0.25cqw] border-current/60" />
            </div>
          )}

          <div
            ref={contentRef}
            className={`relative flex min-h-full flex-col px-[6cqw] py-[5cqw] ${
              isIntro ? "w-[73%] justify-center" : "gap-[2.6cqw]"
            }`}
          >
            <h3
              id={titleId}
              className="leading-[1.08] font-semibold wrap-anywhere tracking-tight"
              style={{ fontFamily: palette.heading.family, fontSize: titleSize }}
            >
              {slide.title}
            </h3>
            {slide.subtitle && (
              <p
                className={`leading-snug wrap-anywhere opacity-85 ${isIntro ? "mt-[2cqw]" : ""}`}
                style={{ fontSize: bodySize }}
              >
                {slide.subtitle}
              </p>
            )}
            <div className="leading-snug" style={{ fontSize: bodySize }}>
              {slide.layout === "titleAndContent" && <ContentBlocks content={slide.body} />}
              {slide.layout === "twoColumn" && (
                <div className="grid grid-cols-2 gap-[2.5cqw]">
                  <Column column={slide.leftColumn} />
                  <Column column={slide.rightColumn} />
                </div>
              )}
            </div>
          </div>
        </div>
      </article>
      {hasOverflow && (
        <p
          id={warningId}
          role="status"
          className="mt-2.5 rounded-md border border-amber-200 bg-pf-warning-soft px-3 py-2 text-sm text-amber-950"
        >
          Some text does not fit the slide.{" "}
          {textSize === "large"
            ? "Try Standard size or shorten the text."
            : "Scroll inside the preview to read the rest."}
        </p>
      )}
    </>
  );
}
