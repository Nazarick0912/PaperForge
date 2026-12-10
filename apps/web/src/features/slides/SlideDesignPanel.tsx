import type { SlideThemeId } from "@paperforge/shared";
import { ChevronDown, Palette } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/Button";
import { slideTextSizes, type SlideTextSize } from "./slide-themes";
import { SlideThemePicker } from "./SlideThemePicker";

export function SlideDesignPanel({
  theme,
  onThemeChange,
  textSize,
  onTextSizeChange,
  locked,
}: {
  theme: SlideThemeId;
  onThemeChange: (theme: SlideThemeId) => void;
  textSize: SlideTextSize;
  onTextSizeChange: (size: SlideTextSize) => void;
  locked: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <div className="border-t border-pf-border px-4 py-2 sm:px-5">
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <Palette aria-hidden="true" className="size-4 text-pf-primary" />
        Slide design
        <ChevronDown
          aria-hidden="true"
          className={`size-4 text-pf-muted ${open ? "rotate-180" : ""}`}
        />
      </Button>
      {open && (
        <div
          id={id}
          className="grid items-start gap-4 px-0.5 pt-2 pb-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,0.55fr)]"
        >
          <SlideThemePicker
            label="Slide theme"
            theme={theme}
            onChange={onThemeChange}
            disabled={locked}
          />
          <fieldset aria-describedby={`${id}-size-hint`} className="min-w-0">
            <legend className="mb-2 text-sm font-semibold">Text size preview</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["standard", "large"] as const).map((size) => {
                const option = slideTextSizes[size];
                return (
                  <label
                    key={size}
                    className="cursor-pointer rounded-md border border-pf-border px-2 py-1.5 text-sm has-checked:border-pf-primary has-checked:bg-pf-primary-soft has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pf-primary"
                  >
                    <input
                      type="radio"
                      name={`${id}-size`}
                      value={size}
                      checked={textSize === size}
                      onChange={() => onTextSizeChange(size)}
                      aria-label={option.label}
                      aria-describedby={`${id}-${size}`}
                      className="sr-only"
                    />
                    <span className="block font-medium">{option.label}</span>
                    <span id={`${id}-${size}`} className="text-xs text-pf-muted">
                      {option.titlePt} / {option.bodyPt} pt
                    </span>
                  </label>
                );
              })}
            </div>
            <p id={`${id}-size-hint`} className="mt-2 text-xs leading-5 text-pf-muted">
              Title / body starting sizes. PPTX uses Standard.
            </p>
          </fieldset>
        </div>
      )}
    </div>
  );
}
