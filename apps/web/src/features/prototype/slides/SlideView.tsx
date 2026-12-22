import { useLayoutEffect, useRef } from "react";
import type { SlideDeck, Slide } from "../types";
import { Figure } from "../figures";
import { DocThumb, InlineText, RichTextField, RichTextView } from "../ui";
import { themes } from "./deck";
import { SlideList } from "./SlideList";
import "./slide.css";

const units =
  /(\b\p{L}{1,6}-\p{L}{1,6}\b|\bRM[ \t]+\d+(?:\.\d+)?|(?:\b\p{L}+[ \t]+(?=[−+-]\d+(?:\.\d+)?%))?[−+-]?\d+(?:\.\d+)?(?:[ \t]*(?:%|°[CF])|[ \t]+(?:[µμmknc]?(?:mol|m|g|s|M|L|l|Pa|W|J|V|Hz)|min|h|N|A)\b)[.,;:!?]?)/gu;

type SlideProps = {
  slide: Slide;
  deck: Pick<SlideDeck, "themeId" | "courseCode">;
  number: number;
  editable?: (next: Slide, key?: string) => void;
  editCourse?: (code: string) => void;
  pickFigure?: () => void;
};

// Measure with the actual typeface and equations. A long edit can change the line
// count even when the size of the outer slide hasn't changed.
function useFit(slide: Slide, theme: string) {
  // The draft editor clones the whole deck on each keystroke. Refit only
  // slides whose rendered content changed.
  const content = JSON.stringify(slide);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    function fit() {
      if (!box || !box.clientHeight) return;
      box.style.setProperty("--fit", "1");
      for (
        let i = 1;
        i < 17 &&
        (box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1);
        i++
      )
        box.style.setProperty("--fit", String(0.91 ** i));
    }
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [content, theme]);
  return ref;
}

export function SlideView({
  slide: s,
  deck,
  number,
  editable,
  editCourse,
  pickFigure,
}: SlideProps) {
  const box = useFit(s, deck.themeId);
  function text(field: string, label: string, value: string) {
    return editable ? (
      <RichTextField
        multiline={false}
        wordGroups={units}
        value={value}
        label={label}
        placeholder={label}
        onChange={(v) => editable({ ...s, [field]: v }, field)}
      />
    ) : (
      <RichTextView value={value} wordGroups={units} />
    );
  }
  function list(key: "points" | "left" | "right" | "bullets", items: string[]) {
    if (editable)
      return (
        <SlideList
          name={key}
          items={items}
          wordGroups={units}
          update={(values, editKey) => editable({ ...s, [key]: values }, editKey)}
        />
      );
    const visible = items.filter((item) => item.trim());
    return (
      <ul data-list={key} style={{ fontSize: visible.length >= 5 ? "0.84em" : undefined }}>
        {visible.map((item, i) => (
          <li key={i}>
            <RichTextView value={item} wordGroups={units} />
          </li>
        ))}
      </ul>
    );
  }
  function body() {
    switch (s.layout) {
      case "title":
        return <div className="pf-subtitle">{text("subtitle", "Subtitle", s.subtitle)}</div>;
      case "bullets":
        return list("bullets", s.bullets);
      case "two-column":
        return (
          <div className="pf-pair">
            {(["left", "right"] as const).map((side) => (
              <div key={side}>
                <div className="pf-subhead">
                  {text(
                    side + "Heading",
                    side === "left" ? "Left heading" : "Right heading",
                    s[side === "left" ? "leftHeading" : "rightHeading"],
                  )}
                </div>
                {list(side, s[side])}
              </div>
            ))}
          </div>
        );
      case "callout":
        return (
          <div>
            <div className="pf-statement">{text("statement", "Statement", s.statement)}</div>
            {text("support", "Supporting detail", s.support)}
          </div>
        );
      case "diagram":
        return (
          <div className="pf-chart">
            <div>
              {editable ? (
                <button
                  type="button"
                  title="Choose a figure"
                  aria-label="Choose a figure"
                  className="block w-full rounded-sm"
                  onClick={pickFigure}
                >
                  <Figure id={s.figureId} />
                </button>
              ) : (
                <Figure id={s.figureId} />
              )}
              <div className="pf-caption">{text("caption", "Caption", s.caption)}</div>
            </div>
            {list("points", s.points)}
          </div>
        );
    }
  }
  return (
    <div className="pf-slide" data-theme={deck.themeId} data-layout={s.layout}>
      <div className="pf-face">
        <div className="pf-folio">
          <i aria-hidden />
          {editable && editCourse ? (
            <InlineText
              label="Course code"
              title="Course code on all slides"
              placeholder="Course code"
              value={deck.courseCode}
              maxLength={40}
              className="max-w-[70%] tracking-[.13em]"
              onChange={editCourse}
            />
          ) : (
            deck.courseCode
          )}
          <span>{String(number).padStart(2, "0")}</span>
        </div>
        <div className="pf-fit" ref={box}>
          <div className="pf-head">{text("title", "Slide title", s.title)}</div>
          <div className="pf-body">{body()}</div>
        </div>
      </div>
    </div>
  );
}

export function SlidesCover({ doc, className }: { doc: SlideDeck; className?: string }) {
  return (
    <DocThumb width={1280} height={720} className={className}>
      {doc.slides[0] && <SlideView slide={doc.slides[0]} deck={doc} number={1} />}
    </DocThumb>
  );
}

export function ThemePicker({
  slide,
  deck,
  number,
  onChange,
}: SlideProps & { onChange: (id: string) => void }) {
  return (
    <div className="grid grid-cols-3 gap-x-3 gap-y-2" aria-label="Theme">
      {Object.entries(themes).map(([id, name]) => (
        <button
          type="button"
          key={id}
          aria-pressed={deck.themeId === id}
          onClick={() => onChange(id)}
          className="group rounded-sm text-[13px] aria-pressed:font-semibold aria-pressed:text-ed-accent"
        >
          <DocThumb
            width={1280}
            height={720}
            className="mb-1 w-full outline-ed-accent outline-offset-2 group-hover:outline group-aria-pressed:outline-2"
          >
            <SlideView slide={slide} number={number} deck={{ ...deck, themeId: id }} />
          </DocThumb>
          {name}
        </button>
      ))}
    </div>
  );
}
