import {
  Check,
  ChevronDown,
  Columns2,
  LayoutTemplate,
  List,
  PanelBottom,
  PanelTop,
  Palette,
  Quote,
  RotateCcw,
  Plus,
  TextCursorInput,
} from "lucide-react";
import {
  MAX_DECK_SLIDES,
  slidePresentation,
  SlideThemeIdSchema,
  type Slide,
  type SlideThemeId,
  type SlideLayoutKind as Layout,
} from "@paperforge/shared";
import { Button, DocThumb, Menu, Popover, TextField } from "../../components/studio";
import { layoutKeys, layouts } from "./deck";
import { SlidePreview } from "../../components/studio/SlidePreview";
const icons = {
  title: TextCursorInput,
  twoColumn: Columns2,

  titleAndContent: List,
  sectionDivider: PanelTop,
  callout: Quote,
};
export function LayoutMenu({
  current,
  reset,
  full = false,
  onChoose,
}: {
  current?: Layout;
  reset?: () => void;
  full?: boolean;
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
      notice={full ? () => `A deck can have up to ${MAX_DECK_SLIDES} slides.` : undefined}
      items={[
        ...layoutKeys.map((k) => {
          const Icon = icons[k];
          return {
            label: layouts[k],
            disabled: full,
            icon: current === k ? <Check /> : <Icon />,
            onSelect: () => onChoose(k),
          };
        }),
        ...(current
          ? [
              {
                label: "Reset layout",
                icon: <RotateCcw />,
                disabled: !reset,
                onSelect: () => reset?.(),
              },
            ]
          : []),
      ]}
    />
  );
}

export function Themes({
  disabled,
  slide,
  theme,
  onChange,
}: {
  disabled?: boolean;
  slide: (theme: SlideThemeId) => Slide;
  theme: SlideThemeId;
  onChange: (id: SlideThemeId) => void;
}) {
  return (
    <Popover
      label="Theme"
      trigger={
        <Button
          disabled={disabled}
          title="Theme"
          aria-label="Theme"
          className="max-lg:w-11 max-lg:p-0"
          variant="ghost"
        >
          <Palette />
          <span className="max-lg:hidden">Theme</span>
          <ChevronDown className="max-lg:hidden" />
        </Button>
      }
      className="w-[440px]"
    >
      {(close) => (
        <ThemePicker
          theme={theme}
          slide={slide}
          onChange={(v) => {
            onChange(v);
            close();
          }}
        />
      )}
    </Popover>
  );
}

export function FooterMenu({
  value,
  onChange,
}: {
  value?: string;
  onChange: (footer?: string) => void;
}) {
  return (
    <Popover
      label="Footer"
      className="w-80"
      trigger={
        <Button
          title="Footer"
          aria-label="Footer"
          className="max-lg:w-11 max-lg:p-0"
          variant="ghost"
        >
          <PanelBottom />
          <span className="max-lg:hidden">Footer</span>
          <ChevronDown className="max-lg:hidden" />
        </Button>
      }
    >
      <TextField
        label="Footer text"
        hint="Shows on every slide beside the slide number."
        placeholder="Optional, such as the course code"
        maxLength={80}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value.trimStart() || undefined)}
      />
    </Popover>
  );
}

export function ThemePicker({
  slide,
  theme,
  onChange,
}: {
  slide: Slide | ((theme: SlideThemeId) => Slide);
  theme: SlideThemeId;
  onChange: (v: SlideThemeId) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3" aria-label="Theme">
      {SlideThemeIdSchema.options.map((id) => (
        <button
          type="button"
          key={id}
          aria-pressed={theme === id}
          onClick={() => onChange(id)}
          className="group min-w-0 rounded-sm text-[13px] aria-pressed:font-semibold aria-pressed:text-ed-accent"
        >
          <DocThumb
            width={960}
            height={540}
            className="mb-1 w-full outline-ed-accent outline-offset-2 group-hover:outline group-aria-pressed:outline-2"
          >
            <SlidePreview
              thumbnail
              slide={typeof slide === "function" ? slide(id) : slide}
              theme={id}
            />
          </DocThumb>
          {slidePresentation.themes[id].label}
        </button>
      ))}
    </div>
  );
}
