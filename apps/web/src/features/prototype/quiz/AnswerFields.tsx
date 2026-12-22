import { useState, useRef } from "react";
import { ArrowDown, ArrowUp, Check, Ellipsis, Plus, Trash2 } from "lucide-react";
import { Button, Chip, IconButton, InlineText, Menu, RichTextField } from "../ui";
import type { QuizQuestion as Question } from "../types";
import { letter, move, normalise } from "./questions";

export type Change = (next: Question, field?: string) => void;
function Tags({
  label,
  items,
  change,
}: {
  label: string;
  items: string[];
  change: (items: string[]) => void;
}) {
  const [value, set] = useState("");
  function commit() {
    const next = value.trim();
    if (next && !items.some((t) => normalise(t) === normalise(next))) change([...items, next]);
    set("");
  }
  return (
    <div className="flex flex-wrap items-center gap-2 font-sans text-[13px]">
      <span className="font-medium text-ed-ink-2">{label}</span>
      {items.map((item) => (
        <Chip
          key={item}
          className="wrap-anywhere"
          onRemove={() => change(items.filter((t) => item !== t))}
        >
          {item}
        </Chip>
      ))}
      <div className="flex min-h-11 min-w-28 flex-1 items-center gap-1 sm:min-h-8">
        <Plus size={14} />
        <InlineText
          value={value}
          label={"Add " + label.toLowerCase()}
          placeholder="Type and press Enter"
          onChange={set}
          onBlur={commit}
          onEnter={commit}
        />
      </div>
    </div>
  );
}

export function AnswerFields({ q, change }: { q: Question; change: Change }) {
  const choices = useRef<HTMLDivElement>(null);
  function focus(index: number) {
    requestAnimationFrame(() =>
      choices.current?.querySelectorAll<HTMLElement>('[role="textbox"]')[index]?.focus(),
    );
  }
  switch (q.type) {
    case "trueFalse":
      return (
        <div className="flex gap-3">
          {[true, false].map((value) => (
            <button
              key={String(value)}
              aria-pressed={q.answer === value}
              className="inline-flex min-h-11 min-w-24 items-center justify-center gap-1 rounded-ed-control border border-ed-line hover:bg-ed-canvas aria-pressed:border-ed-accent/40 aria-pressed:bg-ed-accent-soft aria-pressed:text-ed-accent sm:min-h-9"
              onClick={() => change({ ...q, answer: value })}
            >
              {q.answer === value && <Check size={16} />}
              {value ? "True" : "False"}
            </button>
          ))}
        </div>
      );
    case "fillBlank":
      return (
        <Tags
          label="Accepted answers"
          items={q.answers}
          change={(answers) => change({ ...q, answers })}
        />
      );
    case "shortAnswer":
      return (
        <div className="grid gap-2">
          <div className="text-ed-redink">
            <p className="mb-1 font-sans text-[13px] font-medium">Model answer</p>
            <RichTextField
              label="Model answer"
              value={q.modelAnswer}
              onChange={(modelAnswer) => change({ ...q, modelAnswer }, "model")}
              placeholder="Write the model answer"
            />
          </div>
          <Tags
            label="Keywords"
            items={q.keywords}
            change={(keywords) => change({ ...q, keywords })}
          />
        </div>
      );
    case "mcq": {
      const add = () => {
        if (q.choices.length >= 26) return;
        change({ ...q, choices: [...q.choices, { text: "", id: crypto.randomUUID() }] });
        focus(q.choices.length);
      };
      return (
        <div ref={choices} className="grid gap-1">
          {q.choices.map((c, j) => {
            const selected = c.id === q.correctChoiceId;
            const name = letter(j);
            const remove = () => {
              if (q.choices.length <= 2) return;
              change({
                ...q,
                choices: q.choices.filter((x) => x.id !== c.id),
                correctChoiceId: selected ? "" : q.correctChoiceId,
              });
              focus(Math.max(j - 1, 0));
            };
            return (
              <div className="group/choice flex items-center gap-2 sm:gap-3" key={c.id}>
                <button
                  title={"Mark " + name + " as correct"}
                  aria-label={"Mark " + name + " as correct"}
                  aria-pressed={selected}
                  className="group/letter grid size-11 shrink-0 place-items-center rounded-full sm:size-7"
                  onClick={() => change({ ...q, correctChoiceId: c.id })}
                >
                  <span className="grid size-[30px] place-items-center rounded-full border border-ed-line-strong font-sans text-[13px] font-medium group-hover/letter:border-ed-accent group-aria-pressed/letter:border-ed-accent group-aria-pressed/letter:bg-ed-accent group-aria-pressed/letter:text-ed-on-accent sm:size-7">
                    {name}
                  </span>
                </button>
                <div className="min-w-0 flex-1">
                  <RichTextField
                    label={"Choice " + name}
                    value={c.text}
                    placeholder="Add choice text"
                    onEnter={() => (q.choices[j + 1] ? focus(j + 1) : add())}
                    onEmptyBackspace={remove}
                    onChange={(text) =>
                      change(
                        {
                          ...q,
                          choices: q.choices.map((item) =>
                            item.id === c.id ? { ...item, text } : item,
                          ),
                        },
                        c.id,
                      )
                    }
                  />
                </div>
                {selected && <Check className="text-ed-accent" size={17} aria-label="Correct" />}
                <Menu
                  label="Choice actions"
                  align="end"
                  trigger={
                    <IconButton
                      compact
                      className="font-sans sm:opacity-0 sm:group-hover/choice:opacity-100 sm:group-focus-within/choice:opacity-100 sm:aria-expanded:opacity-100"
                      label={"Choice " + name + " actions"}
                    >
                      <Ellipsis />
                    </IconButton>
                  }
                  items={[
                    {
                      label: "Move up",
                      icon: <ArrowUp />,
                      disabled: j === 0,
                      onSelect: () => change({ ...q, choices: move(q.choices, j, j - 1) }),
                    },
                    {
                      label: "Move down",
                      icon: <ArrowDown />,
                      disabled: j === q.choices.length - 1,
                      onSelect: () => change({ ...q, choices: move(q.choices, j, j + 1) }),
                    },
                    {
                      label: "Remove choice",
                      icon: <Trash2 />,
                      disabled: q.choices.length <= 2,
                      danger: true,
                      onSelect: remove,
                    },
                  ]}
                />
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-x-3 font-sans text-xs text-ed-ink-3">
            <Button variant="ghost" compact disabled={q.choices.length >= 26} onClick={add}>
              <Plus />
              Add choice
            </Button>
            {!q.correctChoiceId && "Select a letter to mark it correct."}
          </div>
        </div>
      );
    }
  }
}
