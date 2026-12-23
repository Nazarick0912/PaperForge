import { slidePresentation, type PlacedSlideText, type SlideThemeId } from "@paperforge/shared";
import { useState, useLayoutEffect, useRef } from "react";
import { Button, RichTextField } from "../../components/studio";
import type { SlideDoc } from "../../lib/workspace";
import { previewSlide } from "./deck";
import { SlidePreview } from "../../components/studio/SlidePreview";

const labels = {
  title: "Slide title",
  subtitle: "Subtitle",
  body: "Slide body",
  leftHeading: "Left heading",
  rightHeading: "Right heading",
  leftColumn: "Left column",
  rightColumn: "Right column",
};
type Field = keyof typeof labels;
function fieldAt(box: PlacedSlideText, columns: boolean): Field | undefined {
  if (box.role === "continuation") return;
  if (box.role === "subtitle" || box.role === "title") return box.role;
  if (!columns) return "body";
  const side = box.x < slidePresentation.width / 2 ? "left" : "right";
  return box.role === "columnHeading"
    ? side === "left"
      ? "leftHeading"
      : "rightHeading"
    : side === "left"
      ? "leftColumn"
      : "rightColumn";
}
function fields(slide: SlideDoc): Partial<Record<Field, string>> {
  const common = { title: slide.title, subtitle: slide.subtitle ?? "" };
  if (slide.layout === "titleAndContent") return { ...common, body: slide.body };
  if (slide.layout === "twoColumn")
    return {
      ...common,
      leftHeading: slide.leftColumn.heading ?? "",
      leftColumn: slide.leftColumn.content,
      rightHeading: slide.rightColumn.heading ?? "",
      rightColumn: slide.rightColumn.content,
    };
  return common;
}
function change(slide: SlideDoc, key: Field, value: string): SlideDoc {
  if (key === "title") return { ...slide, title: value };
  if (key === "subtitle") return { ...slide, subtitle: value || undefined };
  if (slide.layout === "titleAndContent") return { ...slide, body: value };
  if (slide.layout !== "twoColumn") return slide;
  const side = key.startsWith("left") ? "leftColumn" : "rightColumn";
  return {
    ...slide,
    [side]: {
      ...slide[side],
      ...(key.endsWith("Heading") ? { heading: value || undefined } : { content: value }),
    },
  };
}

export function Canvas({
  slide,
  theme,
  replace,
  readOnly,
  focus,
}: {
  slide: SlideDoc;
  theme: SlideThemeId;
  replace: (s: SlideDoc, k: string) => void;
  readOnly?: boolean;
  focus?: string;
}) {
  const values = fields(slide);
  const [editing, setEditing] = useState<Field | undefined>(() =>
    focus && Object.hasOwn(values, focus) ? (focus as Field) : undefined,
  );
  const panel = useRef<HTMLDivElement>(null);
  const rich = editing === "body" || editing === "leftColumn" || editing === "rightColumn";
  useLayoutEffect(() => {
    if (editing) panel.current?.querySelector<HTMLElement>("[role=textbox],textarea")?.focus();
  }, [editing]);
  function overlay(boxes: PlacedSlideText[]) {
    const areas = new Map<Field, { box: PlacedSlideText; bottom: number }>();
    for (const box of boxes) {
      const key = fieldAt(box, slide.layout === "twoColumn");
      if (key)
        areas.set(key, {
          box: areas.get(key)?.box ?? box,
          bottom: box.y + box.lines.length * box.lineHeight,
        });
    }
    const selected = editing && areas.get(editing)?.box;
    const style = selected
      ? {
          top: Math.min(46, (100 * selected.y) / slidePresentation.height) + "%",
          left: Math.min(48, (100 * selected.x) / slidePresentation.width) + "%",
          width: Math.max(49, (100 * selected.width) / slidePresentation.width) + "%",
        }
      : { top: "22%", left: "5%", width: "90%" };
    return (
      <>
        {Array.from(areas, ([key, { box, bottom }]) => (
          <button
            key={key}
            type="button"
            aria-label={"Edit " + labels[key].toLowerCase()}
            className="absolute cursor-text rounded-sm hover:outline hover:outline-current focus-visible:outline-2"
            style={{
              left: (100 * box.x) / slidePresentation.width + "%",
              width: (100 * box.width) / slidePresentation.width + "%",
              top: (100 * box.y) / slidePresentation.height + "%",
              height: (100 * (bottom - box.y)) / slidePresentation.height + "%",
            }}
            onClick={() => setEditing(key)}
          />
        ))}
        {editing && (
          <div
            ref={panel}
            key={editing}
            className="absolute z-10 max-h-[53%] overflow-auto rounded-ed-control bg-ed-surface p-2 font-sans text-base text-ed-ink shadow-lg ring-2 ring-ed-accent max-sm:inset-2! max-sm:max-h-none max-sm:w-auto!"
            style={style}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setEditing(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setEditing(undefined);
              }
            }}
          >
            <div className="mb-1 flex items-center justify-between text-xs font-semibold">
              {labels[editing]}
              <Button compact variant="ghost" onClick={() => setEditing(undefined)}>
                Done
              </Button>
            </div>
            {rich ? (
              <>
                <RichTextField
                  equations={false}
                  label={labels[editing]}
                  value={values[editing] ?? ""}
                  onChange={(text) => replace(change(slide, editing, text), editing)}
                  className="min-h-12! p-1"
                />
                <p className="pt-1 text-xs text-ed-ink-3">
                  Start lines with “- ” for bullets or “1. ” for a numbered list.
                </p>
              </>
            ) : (
              <textarea
                aria-label={labels[editing]}
                className="block w-full resize-y rounded-sm p-1"
                rows={2}
                value={values[editing] ?? ""}
                onChange={(e) => replace(change(slide, editing, e.target.value), editing)}
              />
            )}
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <SlidePreview
        canvas
        slide={previewSlide(slide)}
        theme={theme}
        overlay={readOnly ? undefined : overlay}
      />
      <div className="row-start-3 flex h-11 overflow-x-auto items-center justify-center-safe gap-x-3 px-2 py-1 text-[13px] text-ed-ink-2">
        {!readOnly &&
          (Object.keys(values) as Field[])
            .filter((key) => !values[key])
            .map((key) => (
              <button
                key={key}
                className="min-h-9 shrink-0 hover:underline"
                onClick={() => setEditing(key)}
              >
                + {labels[key]}
              </button>
            ))}
      </div>
    </>
  );
}
