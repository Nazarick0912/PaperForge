import { Link } from "react-router";
import {
  Check,
  ChevronDown,
  Columns2,
  Image,
  LayoutTemplate,
  List,
  MessageSquare,
  Palette,
  Plus,
  TextCursorInput,
} from "lucide-react";
import type { FigureId, Slide, SlideDeck, Source } from "../types";
import { Figure, figureTitles } from "../figures";
import { Button, Dialog, Menu, Popover, RichTextView } from "../ui";
import { layoutKeys, layouts, type Layout } from "./deck";
import { ThemePicker } from "./SlideView";

const icons = {
  title: TextCursorInput,
  "two-column": Columns2,
  diagram: Image,
  bullets: List,
  callout: MessageSquare,
};
export function LayoutMenu({
  current,
  onChoose,
}: {
  current?: Layout;
  onChoose: (layout: Layout) => void;
}) {
  const label = current ? "Layout" : "Add slide";
  return (
    <Menu
      label={label}
      trigger={
        <Button
          title={label}
          aria-label={label}
          className="max-lg:w-11 max-lg:p-0"
          variant={current ? "ghost" : "secondary"}
        >
          {current ? <LayoutTemplate /> : <Plus />}
          <span className="max-lg:hidden">{label}</span>
          <ChevronDown className="max-lg:hidden" />
        </Button>
      }
      items={layoutKeys.map((k) => {
        const Icon = icons[k];
        return {
          label: layouts[k],
          icon: current === k ? <Check /> : <Icon />,
          onSelect: () => onChoose(k),
        };
      })}
    />
  );
}

export function Themes({
  slide,
  deck,
  number,
  onChange,
}: {
  slide: Slide;
  deck: SlideDeck;
  number: number;
  onChange: (id: string) => void;
}) {
  return (
    <Popover
      label="Theme"
      trigger={
        <Button title="Theme" aria-label="Theme" className="max-lg:w-11 max-lg:p-0" variant="ghost">
          <Palette />
          <span className="max-lg:hidden">Theme</span>
          <ChevronDown className="max-lg:hidden" />
        </Button>
      }
      className="w-[440px]"
    >
      {(close) => (
        <ThemePicker
          deck={deck}
          slide={slide}
          number={number}
          onChange={(v) => {
            onChange(v);
            close();
          }}
        />
      )}
    </Popover>
  );
}

export function Figures({
  active,
  choose,
  close,
}: {
  active: FigureId;
  choose: (id: FigureId) => void;
  close: () => void;
}) {
  return (
    <Dialog title="Choose a figure" open onClose={close}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {(Object.keys(figureTitles) as FigureId[]).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === active}
            className="flex flex-col gap-2 rounded-ed-control border border-ed-line p-2 text-[13px] hover:bg-ed-canvas aria-pressed:border-ed-accent aria-pressed:bg-ed-accent-soft"
            onClick={() => choose(id)}
          >
            <Figure id={id} />
            <span className="w-full">{figureTitles[id]}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

export function Citation({ slide, source }: { slide: Slide; source?: Source }) {
  const citation = slide.citation;
  if (!citation) return null;
  if (!source) return <span className="text-[13px] text-ed-ink-3">Source removed</span>;
  return (
    <Popover
      label="Source excerpt"
      align="end"
      className="w-80"
      trigger={
        <Button variant="ghost" compact className="text-[13px] text-ed-accent">
          {source.format === "pptx" ? "Source slide " : "Source p. "}
          {citation.page}
        </Button>
      }
    >
      <p className="mb-2 font-medium">{source.title}</p>
      <RichTextView value={citation.snippet} className="text-ed-ink-2" />
      <Link
        className="mt-3 block font-medium text-ed-accent hover:underline"
        to={"/prototype/sources?open=" + encodeURIComponent(source.id) + "&page=" + citation.page}
      >
        Open source
      </Link>
    </Popover>
  );
}
