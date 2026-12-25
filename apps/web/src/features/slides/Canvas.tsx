import {
  slidePresentation,
  type SlideBoxRole,
  type SlideTextArea,
  type SlidePage,
  type SlideThemeId,
  type SlideParagraph,
} from "@paperforge/shared";
import { useState, useRef } from "react";
import { Bold, Italic, List, ListOrdered } from "lucide-react";
import { IconButton } from "../../components/studio";
import { EditableText, scale, type TextTools } from "./EditableText";
import type { SlideDoc } from "../../lib/workspace";
import { BoxFrame, Guides, handleHoles, type Drag } from "./BoxFrame";
import { sameBox, withBox } from "./boxes";
import { previewSlide } from "./deck";
import { SlidePreview } from "../../components/studio/SlidePreview";
import { measureEquation } from "../../components/studio/VisualPreview";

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
type Box = Pick<SlideTextArea, "x" | "width" | "lineHeight" | "pointSize" | "paragraphs">;

function targets(pages: SlidePage[], values: Partial<Record<Field, string>>) {
  const boxes = pages.map((page) => {
    const found = new Map<Field, Box>();
    for (const area of page.areas) {
      if (area.role === "continuation") continue;
      for (const p of area.paragraphs) {
        const key = !p.heading
          ? area.role
          : area.role === "leftColumn"
            ? "leftHeading"
            : "rightHeading";
        if (!found.has(key)) found.set(key, { ...area, paragraphs: [] });
        found.get(key)!.paragraphs.push(p);
      }
    }
    return found;
  });
  // Empty fields borrow space between measured areas without changing the slide.
  for (const [index, page] of boxes.entries()) {
    const header = page.get("subtitle") ?? page.get("title");
    const last = header?.paragraphs.at(-1);
    const bottom = last && header ? last.y + last.lines.length * header.lineHeight : 0;
    const boundary =
      pages[index]!.rules[0]?.y ??
      page.get("body")?.paragraphs[0]?.y ??
      slidePresentation.height - 36;
    const subtitle = values.subtitle === "" && page.has("title") && !boxes[index + 1]?.has("title");
    const headings = (["left", "right"] as const).filter(
      (side) =>
        values[`${side}Heading`] === "" &&
        page.has(`${side}Column`) &&
        !boxes.slice(0, index).some((p) => p.has(`${side}Column`)),
    );
    if (!subtitle && !headings.length) continue;
    const gap = boundary - bottom;
    const both = subtitle && headings.length > 0;
    // On dense pages keep the hints side by side instead of shrinking two rows.
    const shared = both && gap < 46 ? page.get("title") : undefined;
    const space = both && !shared ? gap / 2 : gap;
    const lineHeight = Math.max(16, Math.min(26, space * 0.8));
    const inset = Math.max(0, Math.min(10, (space - lineHeight) / 2));
    function add(key: Field, box: Box, y: number) {
      const empty: SlideParagraph = {
        inlines: [],
        lines: [[]],
        lineStarts: [0],
        indent: 0,
        gapAfter: 0,
        y,
      };
      page.set(key, { ...box, lineHeight, pointSize: lineHeight / 1.2, paragraphs: [empty] });
    }
    if (subtitle) {
      const title = page.get("title")!;
      add(
        "subtitle",
        shared ? { ...title, width: title.width / 3 } : title,
        Math.min(494 - lineHeight, bottom + inset),
      );
    }
    for (const side of headings) {
      const column = page.get(`${side}Column`)!;
      const box = shared
        ? {
            ...column,
            x: shared.x + ((side === "left" ? 1 : 2) * shared.width) / 3,
            width: shared.width / 3,
          }
        : column;
      add(`${side}Heading`, box, Math.max(0, column.paragraphs[0]!.y - 12 - inset - lineHeight));
    }
  }
  return boxes;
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
  if (key === "subtitle")
    return { ...(value ? slide : withBox(slide, "subtitle")), subtitle: value || undefined };
  if (key === "body") return slide.layout === "titleAndContent" ? { ...slide, body: value } : slide;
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
  number,
  footer,
  update,
  readOnly,
  focus,
}: {
  slide: SlideDoc;
  theme: SlideThemeId;
  number?: number;
  footer?: string;
  update: (change: (current: SlideDoc) => SlideDoc, key?: string) => void;
  readOnly?: boolean;
  focus?: string;
}) {
  const [position, setPosition] = useState<
    number | { field: string; at: number } | { page: number; role: SlideBoxRole }
  >(() => (focus ? { field: focus, at: 0 } : 0));
  const [editing, setEditing] = useState<Field>();
  const tools = useRef<TextTools | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [gripSlot, setGripSlot] = useState<HTMLSpanElement | null>(null);
  const values = fields(slide);
  const [citation, setCitation] = useState("");
  const [selected, setSelected] = useState<SlideBoxRole>();
  const [drag, setDrag] = useState<Drag>();
  const preview = previewSlide(drag ? withBox(slide, drag.role, drag.box) : slide);
  const pages = slidePresentation.layout(preview, theme, measureEquation);
  const boxes = targets(pages, values);
  const requested =
    typeof position === "number"
      ? position
      : "page" in position
        ? position.page
        : boxes.reduce((match, page, i) => {
            const first = page.get(position.field as Field)?.paragraphs[0];
            return first && first.lineStarts[0]! <= position.at ? i : match;
          }, 0);
  // Reflow can leave this page in the deck but move the active column off it.
  // Keep its keyed frame mounted so pointer capture and keyboard focus survive.
  const follow =
    drag?.role ?? (typeof position === "object" && "role" in position ? position.role : undefined);
  let index = Math.min(requested, pages.length - 1);
  if (follow && !slidePresentation.pageBoxes(pages[index]!)[follow]) {
    const candidates = pages.flatMap((p, i) => (slidePresentation.pageBoxes(p)[follow] ? [i] : []));
    index = candidates.filter((i) => i < index).at(-1) ?? candidates[0] ?? index;
  }
  const page = pages[index]!;
  const rects = slidePresentation.pageBoxes(page);
  const active =
    selected ??
    (editing === "leftHeading"
      ? "leftColumn"
      : editing === "rightHeading"
        ? "rightColumn"
        : editing);
  const current = active && rects[active];
  const frames = (Object.keys(slidePresentation.boxLimits) as SlideBoxRole[])
    .filter((role) => rects[role])
    .map((role) => (
      <BoxFrame
        key={role}
        role={role}
        boxes={rects}
        label={role === "visual" ? "Visual" : labels[role]}
        active={role === active}
        gripSlot={gripSlot}
        select={(on) => setSelected(on ? role : undefined)}
        preview={setDrag}
        fits={(box) => {
          if (role !== "visual" || !page.visual) return true;
          if (
            page.visual.citation &&
            box.width < page.visual.width &&
            (!citation ||
              slidePresentation.wrapCitation(citation, box.width, page.body.label).length > 2)
          )
            return false;
          return !slidePresentation.visualArea(
            page.visual.visual,
            box,
            page.body.label,
            !!page.visual.citation,
            measureEquation,
          ).error;
        }}
        commit={(box, key) => {
          setPosition({ page: index, role });
          update((current) => {
            if (current.boxes?.[role]) {
              const reset = withBox(current, role);
              const automatic = slidePresentation.layout(
                previewSlide(reset),
                theme,
                measureEquation,
              )[index];
              const original = automatic && slidePresentation.pageBoxes(automatic)[role];
              if (original && sameBox(original, box)) return reset;
            }
            return withBox(current, role, box);
          }, key);
        }}
      />
    ));
  const text = (Object.keys(values) as Field[]).map((key) => {
    const box = boxes[index]!.get(key);
    if (!box) return null;
    return (
      <EditableText
        key={key}
        label={labels[key]}
        value={values[key]!}
        paragraphs={box.paragraphs}
        autoFocus={key === focus}
        tools={tools}
        toolbar={toolbar}
        title={key === "title"}
        rich={key === "body" || key.endsWith("Column")}
        holes={current && handleHoles(current, box.x, box.paragraphs[0]!.y)}
        style={{
          left: scale(box.x),
          width: scale(box.width),
          top: scale(box.paragraphs[0]!.y),
          fontFamily: key === "title" ? page.heading.family : page.body.family,
          fontWeight: key === "title" || key.endsWith("Heading") ? 700 : 400,
          fontSize: scale(box.pointSize),
          lineHeight: box.lineHeight / box.pointSize,
        }}
        onActive={(active) => setEditing(active ? key : undefined)}
        onChange={(value, at) => {
          setPosition({ field: key, at });
          update((current) => change(current, key, value), key);
        }}
      />
    );
  });
  return (
    <>
      <SlidePreview
        canvas
        slide={preview}
        theme={theme}
        number={number}
        footer={footer}
        editor={
          readOnly
            ? undefined
            : {
                pages,
                index,
                onCitation: setCitation,
                onPage: (next) => {
                  if (editing && !boxes[next]?.has(editing)) setEditing(undefined);
                  setPosition(next);
                },
                text: (
                  <>
                    {frames}
                    {text}
                    {drag && <Guides drag={drag} />}
                  </>
                ),
              }
        }
      />
      <div
        ref={toolbar}
        onBlur={(e) => {
          if (
            e.currentTarget.contains(e.relatedTarget) ||
            e.relatedTarget === tools.current?.editor
          )
            return;
          tools.current = null;
          setEditing(undefined);
        }}
        onKeyDown={(e) => {
          const bar = e.currentTarget;
          const active = tools.current;
          if (!active) return;
          if (
            e.key === "Escape" ||
            (e.key === "Tab" && e.shiftKey && e.target === bar.firstElementChild)
          ) {
            e.preventDefault();
            active.restore();
          } else if (e.key === "Tab" && !e.shiftKey && e.target === bar.lastElementChild) {
            const next = active.editor.nextElementSibling;
            if (next instanceof HTMLElement && next.matches("[contenteditable]")) {
              e.preventDefault();
              next.focus();
            }
          }
        }}
        className="row-start-3 flex h-11 items-center justify-center gap-1 text-sm text-ed-ink-2"
      >
        <span className="sr-only" aria-live="polite">
          {selected &&
            current &&
            !drag &&
            `Position ${Math.round(current.x)}, ${Math.round(current.y)}. Width ${Math.round(current.width)}, height ${Math.round(current.height)} points.`}
        </span>
        <span className="contents" ref={setGripSlot} />
        {editing === "title" && slide.title === "Untitled" && (
          <span role="status">A title is required. Type to replace “Untitled”.</span>
        )}
        {(editing === "body" || editing?.endsWith("Column")) &&
          (
            [
              ["bold", "Bold", Bold],
              ["italic", "Italic", Italic],
              ["unorderedList", "Bulleted list", List],
              ["orderedList", "Numbered list", ListOrdered],
            ] as const
          ).map(([command, label, Icon]) => (
            <IconButton
              key={command}
              label={label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => tools.current?.run(command)}
            >
              <Icon size={16} />
            </IconButton>
          ))}
      </div>
    </>
  );
}
