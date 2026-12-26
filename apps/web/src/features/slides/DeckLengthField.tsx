import { useId, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { MAX_DECK_SLIDES, MAX_SLIDES_PER_REQUEST } from "@paperforge/shared";
import { IconButton } from "../../components/studio";

export const LECTURE_LENGTH_PRESETS = [
  { slides: 10, label: "Briefing" },
  { slides: 15, label: "30-min lecture" },
  { slides: 25, label: "1-hour lecture" },
  { slides: 40, label: "2-hour lecture" },
  { slides: 60, label: "Workshop" },
] as const;

export const SHORT_LENGTH_PRESETS = [
  { slides: 6, label: "Summary" },
  { slides: 8, label: "Short topic" },
  { slides: 10, label: "Briefing" },
  { slides: 12, label: "Short lecture" },
] as const;

export type DeckLengthMode = "automatic" | "atMost" | "exact";

const choices = [
  { mode: "automatic", title: "Automatic", caption: "Follows your material" },
  { mode: "atMost", title: "At most", caption: "Sets an upper limit" },
  { mode: "exact", title: "Exact", caption: "Sets the slide count" },
] as const;

type DeckLengthFieldProps = {
  mode: DeckLengthMode;
  onModeChange: (mode: DeckLengthMode) => void;
  slideCount: number;
  onSlideCountChange: (count: number) => void;
  max?: number;
  limitNote?: string;
  automaticNote?: string;
  disabled?: boolean;
};

function clampSlideCount(value: number, max: number) {
  return Math.max(1, Math.min(max, Math.round(value)));
}

function parseDraft(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function DeckLengthField({
  mode,
  onModeChange,
  slideCount,
  onSlideCountChange,
  max = MAX_DECK_SLIDES,
  limitNote,
  automaticNote,
  disabled = false,
}: DeckLengthFieldProps) {
  const headingId = useId();
  const choiceId = useId();
  const inputId = useId();
  const hintId = useId();
  const radioGroupRef = useRef<HTMLDivElement>(null);

  const displayedCount = Number.isFinite(slideCount) ? Math.max(1, Math.round(slideCount)) : 1;
  const [draft, setDraft] = useState<{ raw: string; committed: number } | null>(null);
  const activeDraft = draft && draft.committed === displayedCount ? draft : null;
  const inputValue = activeDraft ? activeDraft.raw : String(displayedCount);
  const parsedDraft = activeDraft ? parseDraft(activeDraft.raw) : undefined;
  const savedOverLimit = !activeDraft && displayedCount > max;
  const draftOutOfRange =
    parsedDraft !== undefined && (parsedDraft < 1 || parsedDraft > max)
      ? parsedDraft > max
        ? `Maximum is ${max} slides. This will use ${max}.`
        : "Minimum is 1 slide. This will use 1."
      : undefined;
  const draftNonInteger =
    !draftOutOfRange && parsedDraft !== undefined && !Number.isInteger(parsedDraft)
      ? `Enter a whole number. This will use ${clampSlideCount(parsedDraft, max)}.`
      : undefined;
  const warning =
    draftOutOfRange ??
    draftNonInteger ??
    (savedOverLimit
      ? `Saved count is ${displayedCount} slides, above the ${max}-slide limit. Lower it to ${max} or fewer, or switch to Automatic.`
      : undefined);

  const presets = (
    max <= MAX_SLIDES_PER_REQUEST ? SHORT_LENGTH_PRESETS : LECTURE_LENGTH_PRESETS
  ).filter((preset) => preset.slides <= max);

  function selectMode(next: DeckLengthMode) {
    setDraft(null);
    onModeChange(next);
  }

  function commitCount(next: number) {
    setDraft(null);
    onSlideCountChange(clampSlideCount(next, max));
  }

  return (
    <div className="mt-5 space-y-3 border-t border-ed-line pt-5">
      <div id={headingId} className="font-medium">
        Deck length
      </div>

      <div
        ref={radioGroupRef}
        role="radiogroup"
        aria-labelledby={headingId}
        className="grid gap-2 sm:grid-cols-3 sm:gap-2.5"
        onKeyDown={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey) return;
          const buttons = Array.from(
            radioGroupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]:enabled') ??
              [],
          );
          const index = buttons.indexOf(e.target as HTMLButtonElement);
          if (index < 0) return;
          const next: Record<string, number> = {
            Home: 0,
            End: buttons.length - 1,
            ArrowLeft: index - 1,
            ArrowRight: index + 1,
            ArrowUp: index - 1,
            ArrowDown: index + 1,
          };
          const target = next[e.key];
          if (typeof target !== "number") return;
          e.preventDefault();
          const button = buttons[(target + buttons.length) % buttons.length];
          button?.focus();
          button?.click();
        }}
      >
        {choices.map((choice) => {
          const selected = mode === choice.mode;
          const titleId = `${choiceId}-${choice.mode}`;
          return (
            <button
              key={choice.mode}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-labelledby={titleId}
              aria-describedby={`${titleId}-caption`}
              disabled={disabled}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectMode(choice.mode)}
              className={`flex min-h-11 items-start gap-2.5 rounded-ed-control border px-3 py-2.5 text-left transition-colors ${
                selected
                  ? "border-ed-accent bg-ed-accent-soft text-ed-ink ring-1 ring-ed-accent/20"
                  : "border-ed-line-strong bg-ed-surface text-ed-ink hover:enabled:border-ed-ink-3 hover:enabled:bg-ed-canvas"
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${
                  selected ? "border-ed-accent bg-ed-accent" : "border-ed-line-strong bg-ed-surface"
                }`}
              >
                {selected && <span className="size-1.5 rounded-full bg-ed-on-accent" />}
              </span>
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 sm:block">
                <span id={titleId} className="block leading-snug font-medium">
                  {choice.title}
                </span>
                <span id={`${titleId}-caption`} className="block text-xs text-ed-ink-2">
                  {choice.caption}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {mode === "automatic" ? (
        <p className="text-[13px] text-ed-ink-2">
          {automaticNote ?? "Matches your material; you can add or remove slides in the outline."}
        </p>
      ) : (
        <div className="space-y-3.5 rounded-ed-control border border-ed-line bg-ed-surface p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <label htmlFor={inputId} className="block font-medium text-ed-ink">
                {mode === "atMost" ? "Maximum slide count" : "Exact slide count"}
              </label>
              <p
                id={hintId}
                aria-live="polite"
                className={`text-[13px] ${warning ? "text-ed-warn" : "text-ed-ink-3"}`}
              >
                {warning ??
                  `${
                    mode === "atMost"
                      ? "Matches your material and stops at this number."
                      : "Sets an exact number of slides."
                  } ${limitNote ?? `Maximum ${max} slides.`}`}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <IconButton
                variant="secondary"
                label="Decrease slide count"
                disabled={disabled || displayedCount <= 1}
                onClick={() => commitCount(displayedCount - 1)}
              >
                <Minus size={15} />
              </IconButton>
              <input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={max}
                step={1}
                disabled={disabled}
                aria-describedby={hintId}
                aria-invalid={Boolean(warning)}
                className="ed-input ed-number w-20 text-center font-medium"
                value={inputValue}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = parseDraft(raw);
                  if (parsed === undefined) {
                    setDraft({ raw, committed: displayedCount });
                    return;
                  }
                  const clamped = clampSlideCount(parsed, max);
                  setDraft({ raw, committed: clamped });
                  if (clamped !== displayedCount) onSlideCountChange(clamped);
                }}
                onBlur={() => setDraft(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    setDraft(null);
                  }
                }}
              />
              <IconButton
                variant="secondary"
                label="Increase slide count"
                disabled={disabled || displayedCount >= max}
                onClick={() => commitCount(displayedCount + 1)}
              >
                <Plus size={15} />
              </IconButton>
              <span className="text-sm text-ed-ink-2">
                {displayedCount === 1 ? "slide" : "slides"}
              </span>
            </div>
          </div>

          {presets.length > 0 && (
            <div className="space-y-2 border-t border-ed-line pt-3">
              <div className="text-[13px] font-medium text-ed-ink-2">Common lecture lengths</div>
              <div
                role="group"
                aria-label="Common lecture lengths"
                className="flex flex-wrap gap-2"
              >
                {presets.map((preset) => {
                  const active = displayedCount === preset.slides;
                  return (
                    <button
                      key={preset.slides}
                      type="button"
                      disabled={disabled}
                      aria-label={`${preset.slides} slides, ${preset.label}`}
                      aria-pressed={active}
                      onClick={() => commitCount(preset.slides)}
                      className={`inline-flex min-h-11 items-center gap-1.5 rounded-ed-control border px-2.5 py-1 text-[13px] leading-tight transition-colors sm:min-h-8 ${
                        active
                          ? "border-ed-accent bg-ed-accent-soft font-medium text-ed-ink"
                          : "border-ed-line-strong bg-ed-canvas text-ed-ink hover:enabled:border-ed-ink-3 hover:enabled:bg-ed-sunken"
                      }`}
                    >
                      <span aria-hidden="true" className="font-semibold">
                        {preset.slides}
                      </span>
                      <span aria-hidden="true" className="text-ed-ink-3">
                        ·
                      </span>
                      <span aria-hidden="true" className="text-ed-ink-2">
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
