import { Check, List, Pilcrow } from "lucide-react";
import type { ExamQuestion } from "../types";
import { IconButton, RichTextField, RichTextView, toast } from "../ui";
import { restoreAt } from "./restore";
import { letter } from "./tree";
import type { Change } from "./Paper";

interface Props {
  q: ExamQuestion;
  change?: Change<ExamQuestion>;
  label: string;
}
function focus(id: string) {
  requestAnimationFrame(() =>
    document
      .getElementById("ex-" + id)
      ?.querySelector<HTMLElement>("[contenteditable=true]")
      ?.focus(),
  );
}
export function Scenario({ q, change, label }: Props) {
  return q.scenario?.map(({ id, kind, text }, i) => (
    <div
      key={id}
      id={change ? "ex-" + id : undefined}
      data-field={"scenario-" + i}
      className="ex-scenario"
      data-bullet={kind === "bullet"}
    >
      {change ? (
        <>
          <RichTextField
            label={label + " scenario " + (i + 1)}
            placeholder="Describe the scenario"
            value={text}
            onChange={(v) =>
              change((item) => {
                item.scenario![i]!.text = v;
              }, id)
            }
            onEnter={() => {
              const next = crypto.randomUUID();
              change((item) => {
                item.scenario!.splice(i + 1, 0, { id: next, kind, text: "" });
              });
              focus(next);
            }}
            onEmptyBackspace={() => {
              change((item) => {
                item.scenario!.splice(i, 1);
              });
              toast("Scenario block removed", () =>
                change((item) => {
                  restoreAt((item.scenario ??= []), i, { id, kind, text });
                }),
              );
              focus(q.scenario?.[i - 1]?.id ?? q.id);
            }}
          />
          <IconButton
            compact
            className="ex-remove"
            label={kind === "bullet" ? "Use paragraph" : "Use bullet"}
            onClick={() => {
              change((item) => {
                item.scenario![i]!.kind = kind === "bullet" ? "text" : "bullet";
              });
              focus(id);
            }}
          >
            {kind === "bullet" ? <Pilcrow /> : <List />}
          </IconButton>
        </>
      ) : (
        <RichTextView value={text} />
      )}
    </div>
  ));
}
export function Objective({ q, scheme, change, label }: Props & { scheme: boolean }) {
  const { choices, correctId } = q.objective!;
  return (
    <div
      className="ex-options-list"
      data-field="marking-correct"
      role={scheme && change ? "radiogroup" : undefined}
      aria-label={scheme && change ? label + " correct answer" : undefined}
    >
      {choices.map((choice, i) => {
        const correct = scheme && choice.id === correctId;
        const prefix = letter(i) + ")";
        const name = label + " option " + letter(i);
        return (
          <div
            className={"ex-choice" + (correct ? " ex-correct" : "")}
            key={choice.id}
            id={change ? "ex-" + choice.id : undefined}
            data-field={"option-" + i}
          >
            {scheme && change ? (
              <label>
                <input
                  type="radio"
                  name={"correct-" + q.id}
                  className="sr-only"
                  aria-label={"Mark " + name + " correct"}
                  checked={correct}
                  onChange={() =>
                    change((item) => {
                      item.objective!.correctId = choice.id;
                    })
                  }
                />
                {prefix}
              </label>
            ) : (
              <span>{prefix}</span>
            )}
            {change ? (
              <RichTextField
                label={name}
                placeholder="Option"
                value={choice.text}
                onChange={(v) =>
                  change((item) => {
                    item.objective!.choices[i]!.text = v;
                  }, choice.id)
                }
                onEnter={() => {
                  if (i === choices.length - 1 && choices.length < 6) {
                    const id = crypto.randomUUID();
                    change((item) => {
                      item.objective!.choices.push({ id, text: "" });
                    });
                    focus(id);
                  } else if (choices[i + 1]) focus(choices[i + 1]!.id);
                }}
                onEmptyBackspace={() => {
                  if (choices.length <= 2) return;
                  change((item) => {
                    item.objective!.choices.splice(i, 1);
                    if (correctId === choice.id) item.objective!.correctId = "";
                  });
                  toast("Option removed", () =>
                    change((item) => {
                      const obj = item.objective!;
                      if (
                        obj.choices.length < 6 &&
                        restoreAt(obj.choices, i, choice) &&
                        !obj.correctId &&
                        correctId === choice.id
                      )
                        obj.correctId = choice.id;
                    }),
                  );
                  focus(choices[Math.max(0, i - 1)]!.id);
                }}
              />
            ) : (
              <RichTextView value={choice.text} />
            )}
            {correct && <Check size={16} aria-label="Correct" />}
          </div>
        );
      })}
    </div>
  );
}
