import { useId, useState, type ReactNode } from "react";
import {
  ChartColumn,
  Lightbulb,
  List,
  ListMinus,
  MessageSquareText,
  Network,
  Table2,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import { Button, Popover, TextArea } from "../../components/studio";
import type { RefineChoice, RefineMenu, RefineSelection } from "./refineOptions";

/** Marks the panel as part of the slide selection it works on. */
export const refinePanel = "ed-refine-popover";

const MAX_INSTRUCTION = 1600;
const wording: [string, LucideIcon][] = [
  ["Shorten", ListMinus],
  ["Add an example", Lightbulb],
  ["Simplify language", MessageSquareText],
];
const icons: Partial<Record<string, LucideIcon>> = {
  "to-table": Table2,
  "to-chart": ChartColumn,
  "to-diagram": Network,
  "diagram-style": Network,
  "to-text": List,
};

interface Props {
  menu?: RefineMenu;
  selection: RefineSelection;
  unavailable?: ReactNode;
  /** Shown instead of Improve wording when its source check fails. */
  wordingError?: ReactNode;
  improve?: () => void;
  onOpen: () => void;
  run: (choice: RefineChoice) => void;
}

export function RefinePopover(props: Props) {
  return (
    <Popover
      label="Refine"
      align="end"
      className={`ed-rewrite-popover ${refinePanel} w-[344px]`}
      trigger={
        <Button variant="ghost" className="text-ed-accent" onClick={props.onOpen}>
          <WandSparkles />
          Refine
        </Button>
      }
    >
      {(close) => <RefineOptions {...props} close={close} />}
    </Popover>
  );
}

function Choice({
  icon: Icon,
  label,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <Button compact variant="ghost" className="justify-start px-2 text-left" onClick={onClick}>
      <Icon />
      {label}
    </Button>
  );
}

function RefineOptions({
  menu,
  selection,
  unavailable,
  wordingError,
  improve,
  run,
  close,
}: Props & { close: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  if (unavailable != null && !text) return unavailable;
  const custom = text.trim();

  function submit(choice: RefineChoice) {
    if (unavailable != null) return;
    const instruction = [choice.instruction, custom].filter(Boolean).join("\n");
    if (!instruction) return;
    const excess = instruction.length - MAX_INSTRUCTION;
    if (excess > 0) {
      setError(
        `Shorten the instruction by ${excess} ${excess === 1 ? "character" : "characters"}.`,
      );
      return;
    }
    run({ ...choice, instruction });
    close();
  }
  const rewrite = (label: string) => submit({ label, instruction: label });
  const typed = () => submit({ label: "Refine", instruction: "", refine: { selection } });

  return (
    <div className="grid gap-2.5 text-[13px]">
      {unavailable ??
        (menu && (
          <>
            <p className="text-xs text-ed-ink-3">
              Refining the <strong className="font-semibold text-ed-ink-2">{menu.subject}</strong>
            </p>
            {menu.wording && (
              <div className="grid gap-0.5">
                {wording.map(([label, icon]) => (
                  <Choice key={label} icon={icon} label={label} onClick={() => rewrite(label)} />
                ))}
                {wordingError}
                {improve && (
                  <Choice
                    icon={WandSparkles}
                    label="Improve wording"
                    onClick={() => {
                      if (custom) return rewrite("Improve wording");
                      improve();
                      close();
                    }}
                  />
                )}
              </div>
            )}
            {menu.groups.map(({ heading, choices }, i) => (
              <div
                key={heading ?? i}
                role={heading && "group"}
                aria-labelledby={heading && id + i}
                className="grid gap-0.5 not-first:border-t not-first:border-ed-line not-first:pt-2"
              >
                {heading && (
                  <span id={id + i} className="px-2 text-xs text-ed-ink-3">
                    {heading}
                  </span>
                )}
                {choices.map((choice) => (
                  <Choice
                    key={choice.label}
                    icon={icons[choice.refine?.action ?? ""] ?? ListMinus}
                    label={choice.label}
                    onClick={() => submit(choice)}
                  />
                ))}
              </div>
            ))}
            {menu.note && <p className="text-xs text-ed-ink-3">{menu.note}</p>}
          </>
        ))}
      <div className="grid gap-2 border-t border-ed-line pt-2.5">
        <TextArea
          aria-label="Or describe the change"
          placeholder="Or describe the change"
          className="resize-none"
          rows={2}
          maxLength={MAX_INSTRUCTION}
          value={text}
          onChange={(e) => {
            setError("");
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              typed();
            }
          }}
        />
        {error && (
          <p role="alert" className="text-ed-warn wrap-anywhere">
            {error}
          </p>
        )}
        <Button variant="primary" disabled={unavailable != null || !custom} onClick={typed}>
          <WandSparkles />
          Refine
        </Button>
      </div>
    </div>
  );
}
