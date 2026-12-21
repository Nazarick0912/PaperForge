import { SlideThemeIdSchema, type SlideThemeId } from "@paperforge/shared";
import { useId } from "react";

import { slideThemes } from "./slide-themes";

export function SlideThemePicker({
  label,
  theme,
  onChange,
  disabled,
}: {
  label: string;
  theme: SlideThemeId;
  onChange: (theme: SlideThemeId) => void;
  disabled?: boolean;
}) {
  const groupId = useId();

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">{label}</legend>
      <div className="grid grid-cols-2 gap-2.5">
        {SlideThemeIdSchema.options.map((id) => {
          const design = slideThemes[id];
          const optionId = `${groupId}-${id}`;
          return (
            <label key={id} className="relative min-w-0">
              <input
                type="radio"
                name={groupId}
                value={id}
                checked={theme === id}
                onChange={() => onChange(id)}
                aria-labelledby={`${optionId}-title`}
                aria-describedby={`${optionId}-fonts`}
                className="peer sr-only"
              />
              <div className="h-full cursor-pointer rounded-lg border border-pf-border bg-pf-surface p-1.5 peer-checked:border-pf-primary peer-checked:bg-pf-primary-soft peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-pf-primary peer-disabled:cursor-not-allowed peer-disabled:opacity-60 hover:border-pf-primary">
                <div
                  aria-hidden="true"
                  className="flex min-h-12 items-center gap-2 rounded-md border-s-4 px-2 py-1.5"
                  style={{
                    backgroundColor: design.background,
                    color: design.foreground,
                    borderColor: design.accent,
                  }}
                >
                  <span
                    className="text-lg leading-none font-semibold"
                    style={{ fontFamily: design.heading.family }}
                  >
                    Aa
                  </span>
                  <span
                    className="text-[0.625rem] leading-tight"
                    style={{ fontFamily: design.body.family }}
                  >
                    Body text
                  </span>
                </div>
                <p id={`${optionId}-title`} className="mt-1.5 px-0.5 text-xs font-semibold">
                  {design.label}
                </p>
                <p
                  id={`${optionId}-fonts`}
                  className="px-0.5 text-[0.6875rem] leading-4 wrap-anywhere text-pf-muted"
                >
                  {design.heading.label} / {design.body.label}
                </p>
              </div>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
