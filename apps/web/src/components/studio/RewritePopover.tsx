import { useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Lightbulb,
  ListMinus,
  MessageSquareText,
  Shuffle,
  WandSparkles,
} from "lucide-react";
import {
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  type CognitiveLevel,
  type DifficultyLevel,
} from "@paperforge/shared";
import { Button, Select, TextArea } from "./Controls";
import { Popover } from "./Overlays";

export type Labels = { difficulty?: DifficultyLevel; cognitiveLevel?: CognitiveLevel };
export type RewriteRequest = {
  label: string;
  instruction: string;
  target?: Labels;
  clear?: (keyof Labels)[];
};

type Props = {
  onOpen?: () => void;
  trigger?: ReactElement<ComponentProps<"button">>;
  run: (request: RewriteRequest) => void | string;
} & (
  | { slide?: false; current: Labels; saveLabels: (next: Labels) => void; maxLength: number }
  | {
      slide: true;
      improve?: () => void;
      wordingError?: ReactNode;
      unavailable?: ReactNode;
      maxLength?: number;
    }
);

const questions = [
  ["Different question", Shuffle],
  ["Make it harder", ArrowUp],
  ["Make it easier", ArrowDown],
  ["Reword more clearly", MessageSquareText],
] as const;
const slides = [
  ["Shorten", ListMinus],
  ["Add an example", Lightbulb],
  ["Simplify language", MessageSquareText],
] as const;

function title(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function labelText({ difficulty, cognitiveLevel }: Labels) {
  return [difficulty, cognitiveLevel]
    .filter((value) => value !== undefined)
    .map(title)
    .join(" · ");
}

export function rewriteMeta(current: Labels, suggested?: Labels) {
  const before = labelText(current);
  const after = suggested && labelText(suggested);
  return after === undefined || before === after
    ? before
    : `${before || "Any"} → ${after || "Any"}`;
}

function rewriteTarget(current: Labels, next: Labels, preset?: string) {
  const target: Labels = {};
  const clear: (keyof Labels)[] = [];
  if (next.cognitiveLevel !== current.cognitiveLevel) {
    if (next.cognitiveLevel) target.cognitiveLevel = next.cognitiveLevel;
    else clear.push("cognitiveLevel");
  }
  const levels = DifficultyLevelSchema.options;
  const direction = preset === "Make it harder" ? 1 : preset === "Make it easier" ? -1 : 0;
  const from = levels.indexOf(current.difficulty ?? "medium");
  if (next.difficulty !== current.difficulty) {
    if (!next.difficulty) clear.push("difficulty");
    else if ((levels.indexOf(next.difficulty) - from) * direction < 0) return null;
    else target.difficulty = next.difficulty;
  } else if (direction && current.difficulty) {
    target.difficulty = levels[from + direction] ?? current.difficulty;
  }
  return {
    ...((target.difficulty || target.cognitiveLevel) && { target }),
    ...(clear.length && { clear }),
  };
}

export function RewritePopover(props: Props) {
  return (
    <Popover
      label="Rewrite"
      align="end"
      className="ed-rewrite-popover w-[344px]"
      trigger={
        props.trigger ?? (
          <Button variant="ghost" className="text-ed-accent" onClick={props.onOpen}>
            <WandSparkles />
            Rewrite
          </Button>
        )
      }
    >
      {(close) => <RewriteOptions {...props} close={close} />}
    </Popover>
  );
}

function RewriteOptions(props: Props & { close: () => void }) {
  const current = props.slide ? {} : props.current;
  const [next, setNext] = useState<Labels>({
    difficulty: current.difficulty,
    cognitiveLevel: current.cognitiveLevel,
  });
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const unavailable = props.slide ? props.unavailable : undefined;
  if (unavailable != null && !text) return unavailable;
  const changes = rewriteTarget(current, next);
  const target = changes?.target ? labelText(changes.target) : "";
  const custom = !!text.trim();
  const primary = target ? (custom ? "Rewrite for " : "Rewrite to match ") + target : "Rewrite";

  function submit(preset?: string) {
    const labels = rewriteTarget(current, next, preset);
    if (unavailable != null || !labels || (!preset && !target && !custom)) return;
    const instruction =
      [preset, custom ? text : ""].filter(Boolean).join("\n") ||
      "Rewrite this question to match the target level.";
    if (props.maxLength && instruction.length > props.maxLength) {
      const excess = instruction.length - props.maxLength;
      setError(
        `Shorten the instruction by ${excess} ${excess === 1 ? "character" : "characters"}.`,
      );
      return;
    }
    const message = props.run({ label: preset ?? primary, instruction, ...labels });
    if (message) setError(message);
    else props.close();
  }

  function change(labels: Labels) {
    setError("");
    setNext(labels);
  }

  return (
    <div className="grid gap-2.5 text-[13px]">
      {!props.slide && (
        <>
          <div className="grid grid-cols-2 gap-2 text-xs text-ed-ink-2">
            <Select
              label="Difficulty"
              value={next.difficulty ?? ""}
              data-edited={next.difficulty !== current.difficulty}
              onChange={(e) =>
                change({
                  ...next,
                  difficulty: DifficultyLevelSchema.options.find((v) => v === e.target.value),
                })
              }
            >
              <option value="">Any</option>
              {DifficultyLevelSchema.options.map((v) => (
                <option key={v} value={v}>
                  {title(v)}
                </option>
              ))}
            </Select>
            <Select
              label="Cognitive level"
              value={next.cognitiveLevel ?? ""}
              data-edited={next.cognitiveLevel !== current.cognitiveLevel}
              onChange={(e) =>
                change({
                  ...next,
                  cognitiveLevel: CognitiveLevelSchema.options.find((v) => v === e.target.value),
                })
              }
            >
              <option value="">Any</option>
              {CognitiveLevelSchema.options.map((v) => (
                <option key={v} value={v}>
                  {title(v)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex items-center justify-between gap-1 border-b border-ed-line pb-2 text-xs text-ed-ink-3">
            {target || changes?.clear ? (
              <>
                <span>
                  {target ? (
                    <>
                      Will target <strong className="font-semibold text-ed-accent">{target}</strong>
                    </>
                  ) : (
                    "Clear selected labels"
                  )}
                </span>
                <button
                  type="button"
                  className="shrink-0 text-ed-accent underline"
                  onClick={() => {
                    props.saveLabels(next);
                    props.close();
                  }}
                >
                  Save labels only
                </button>
              </>
            ) : (
              "Applies to every option below."
            )}
          </div>
        </>
      )}
      {unavailable ?? (
        <div className="grid gap-0.5">
          {(props.slide ? slides : questions).map(([name, Icon]) => {
            const labels = rewriteTarget(current, next, name);
            return (
              <Button
                key={name}
                compact
                variant="ghost"
                className="justify-start px-2 text-left"
                disabled={!labels}
                onClick={() => submit(name)}
              >
                <Icon />
                {name}{" "}
                {labels?.target && (
                  <span className="ml-auto rounded-full bg-ed-accent-soft px-1.5 py-0.5 text-[11px] text-ed-accent">
                    + {labelText(labels.target)}
                  </span>
                )}
              </Button>
            );
          })}
          {props.slide && props.wordingError}
          {props.slide && props.improve && (
            <Button
              variant="ghost"
              compact
              className="justify-start px-2"
              onClick={() => {
                if (custom) return submit("Improve wording");
                props.improve?.();
                props.close();
              }}
            >
              <WandSparkles />
              Improve wording
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-2 border-t border-ed-line pt-2.5">
        <TextArea
          aria-label="Or describe the change"
          placeholder="Or describe the change"
          className="resize-none"
          rows={2}
          maxLength={props.maxLength}
          value={text}
          onChange={(e) => {
            setError("");
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {error && (
          <p role="alert" className="text-ed-warn wrap-anywhere">
            {error}
          </p>
        )}
        <Button
          variant="primary"
          disabled={unavailable != null || (!custom && !target)}
          onClick={() => submit()}
        >
          <WandSparkles />
          {primary}
        </Button>
      </div>
    </div>
  );
}
