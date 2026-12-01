import type {
  Slide,
  SlideColumn,
  SlideContent,
  SlideThemeId,
  TextInlineNode,
} from "@paperforge/shared";
import { useId, type CSSProperties, type ReactNode } from "react";

import { slideThemes } from "./slide-themes";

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
        <h4 className="mb-[0.8cqw] text-[max(0.7rem,2.9cqw)] font-semibold wrap-anywhere">
          {column.heading}
        </h4>
      )}
      <ContentBlocks content={column.content} />
    </div>
  );
}

export function SlidePreview({ slide, theme }: { slide: Slide; theme: SlideThemeId }) {
  const titleId = useId();
  const isDivider = slide.layout === "sectionDivider";
  const isIntro = slide.layout === "title" || isDivider;
  const palette = slideThemes[theme];
  const colors = {
    backgroundColor: isDivider ? palette.divider : palette.background,
    color: isDivider ? palette.dividerText : palette.foreground,
    "--slide-accent": palette.accent,
  } as CSSProperties;

  return (
    <article
      aria-labelledby={titleId}
      className="@container aspect-video overflow-hidden rounded-lg shadow-sm ring-1 ring-black/10"
      style={colors}
    >
      <div className="relative h-full overflow-auto border-s-[0.9cqw] border-[color:var(--slide-accent)]">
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
          className={`relative flex min-h-full flex-col px-[6cqw] py-[5cqw] ${
            isIntro ? "w-[73%] justify-center" : "gap-[2.6cqw]"
          }`}
        >
          <h3
            id={titleId}
            className={`font-serif leading-[1.08] font-semibold wrap-anywhere tracking-tight ${
              isIntro ? "text-[max(1rem,6.6cqw)]" : "text-[max(0.9rem,5cqw)]"
            }`}
          >
            {slide.title}
          </h3>
          {slide.subtitle && (
            <p
              className={`text-[max(0.625rem,2.75cqw)] leading-snug wrap-anywhere opacity-85 ${isIntro ? "mt-[2cqw]" : ""}`}
            >
              {slide.subtitle}
            </p>
          )}
          <div className="text-[max(0.625rem,2.55cqw)] leading-snug">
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
  );
}
