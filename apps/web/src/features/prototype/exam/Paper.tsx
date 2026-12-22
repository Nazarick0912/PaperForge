import { count as describeCount } from "../documents";
import { useState, type ReactNode } from "react";
import { answerLines } from "../data";
import { Words, Plain, NumberInText } from "./Fields";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Figure } from "../figures";
import { paperMarks, sectionMarks, type useDraftEditor } from "../store";
import type { ExamPaper, ExamPart, ExamQuestion, ExamSection } from "../types";
import { durationText, Button, IconButton, toast } from "../ui";
import { uid } from "./generation";
import "./paper.css";

export type Update = ReturnType<typeof useDraftEditor<ExamPaper>>["update"];
export type Change<T> = (edit: (draft: T) => void, key?: string) => void;
export function Masthead({
  doc,
  update,
  scheme = false,
  candidate = false,
}: {
  doc: ExamPaper;
  update?: Update;
  scheme?: boolean;
  candidate?: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  function field(
    key: "institution" | "school" | "title" | "session" | "courseCode" | "courseTitle",
    label: string,
  ) {
    return (
      <Plain
        value={doc[key]}
        label={label}
        change={
          update &&
          ((v) =>
            update(
              (d) => {
                d[key] = v;
              },
              { coalesceKey: key },
            ))
        }
      />
    );
  }
  return (
    <>
      <header
        className="ex-head"
        onFocus={(event) => setEditing(event.target.getAttribute("aria-label"))}
        onBlur={() => setEditing(null)}
      >
        <div className="ex-university">{field("institution", "Institution")}</div>
        {(doc.school.trim() || editing === "School") && <div>{field("school", "School")}</div>}
        <div className="ex-title">{field("title", "Exam title")}</div>
        <div>{field("session", "Academic session")}</div>
        {(doc.courseTitle.trim() || editing === "Course title") && (
          <div className="ex-course">{field("courseTitle", "Course title")}</div>
        )}
        {scheme && <div className="ex-key">Marking scheme</div>}
        <div className="ex-meta">
          <div>
            {(doc.courseCode.trim() || editing === "Course code") &&
              field("courseCode", "Course code")}
          </div>
          <div>
            {update ? (
              <label
                className="group relative inline-grid place-items-center rounded-sm hover:bg-ed-canvas"
                title="Edit duration in minutes"
              >
                <span className="col-start-1 row-start-1 group-focus-within:invisible">
                  {durationText(doc.durationMinutes)}
                </span>
                <span className="col-start-1 row-start-1 opacity-0 group-focus-within:opacity-100">
                  <NumberInText
                    label="Duration in minutes"
                    value={doc.durationMinutes}
                    change={(n) =>
                      update(
                        (d) => {
                          d.durationMinutes = n;
                        },
                        { coalesceKey: "duration" },
                      )
                    }
                  />{" "}
                  minutes
                </span>
              </label>
            ) : (
              durationText(doc.durationMinutes)
            )}
          </div>
          <div>{describeCount(paperMarks(doc), "mark")}</div>
        </div>
      </header>
      {candidate && !scheme && (
        <div className="ex-candidate">
          <span>Candidate name</span>
          <span>Student number</span>
        </div>
      )}
      {!scheme && (
        <div className="ex-instructions">
          <b>Instructions to candidates</b>
          <ol>
            {doc.instructions.map((value, i) => (
              <li key={i}>
                <Words
                  value={value}
                  label={"Instruction " + (i + 1)}
                  change={
                    update &&
                    ((v) =>
                      update(
                        (d) => {
                          d.instructions[i] = v;
                        },
                        { coalesceKey: "instruction" + i },
                      ))
                  }
                />
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

export function SectionHeading({
  section,
  index,
  change,
  remove,
}: {
  section: ExamSection;
  remove?: () => void;
  index: number;
  change?: Change<ExamSection>;
}) {
  return (
    <div className="ex-section">
      <div>
        <Plain
          value={section.title}
          label={"Section " + (index + 1) + " title"}
          change={
            change &&
            ((v) =>
              change((s) => {
                s.title = v;
              }, "title"))
          }
        />
        <span>{describeCount(sectionMarks(section), "mark")}</span>
        {remove && (
          <IconButton
            compact
            label={"Remove section " + (index + 1)}
            onClick={remove}
            className="ex-section-remove"
          >
            <Trash2 />
          </IconButton>
        )}
      </div>
      <Words
        value={section.instructions}
        label={"Section " + (index + 1) + " instructions"}
        change={
          change &&
          ((v) =>
            change((s) => {
              s.instructions = v;
            }, "instructions"))
        }
      />
    </div>
  );
}

interface PartProps {
  part: ExamPart;
  label: string;
  change?: Change<ExamPart>;
  scheme: boolean;
}

function Marking({ part, change, label }: Omit<PartProps, "scheme">) {
  const total = part.marking.reduce((n, p) => n + p.marks, 0);
  return (
    <div className="ex-marking">
      {part.marking.map((point, i) => {
        const name = label + " marking point " + (i + 1);
        return (
          <div key={point.id} className="ex-point">
            <Words
              value={point.text}
              label={name}
              hint="Describe what earns the mark"
              change={
                change &&
                ((v) =>
                  change((p) => {
                    p.marking[i]!.text = v;
                  }, point.id + "text"))
              }
            />
            <label>
              [
              <NumberInText
                label={name + " marks"}
                value={point.marks}
                change={
                  change &&
                  ((v) =>
                    change((p) => {
                      p.marking[i]!.marks = v;
                    }, point.id + "marks"))
                }
              />
              ]
            </label>
            {change && (
              <IconButton
                compact
                className="ex-remove"
                label={"Remove " + name}
                onClick={() =>
                  change((p) => {
                    p.marking.splice(i, 1);
                  })
                }
              >
                <Minus />
              </IconButton>
            )}
          </div>
        );
      })}
      {change && (
        <div className="ex-point-controls">
          {total !== part.marks && (
            <span role="status">
              Points add up to {total} of {part.marks} {part.marks === 1 ? "mark" : "marks"}.
            </span>
          )}
          <Button
            compact
            variant="ghost"
            onClick={() =>
              change((p) => {
                p.marking.push({ id: uid(), text: "", marks: Math.max(1, p.marks - total) });
              })
            }
          >
            <Plus />
            Add point
          </Button>
        </div>
      )}
    </div>
  );
}

function Response({ part, scheme, change, label, extra = 0 }: PartProps & { extra?: number }) {
  if (scheme) return <Marking part={part} change={change} label={label} />;
  if (change) return null;
  return (
    <div className="ex-lines">
      {Array.from({ length: part.answerLines + extra }, (_, i) => (
        <div key={i} />
      ))}
    </div>
  );
}
function Prompt({
  part,
  change,
  label,
  showMarks = true,
}: Omit<PartProps, "scheme"> & { showMarks?: boolean }) {
  return (
    <>
      <Words
        label={label}
        value={part.stem}
        hint="Write a question"
        change={
          change &&
          ((v) =>
            change((p) => {
              p.stem = v;
            }, part.id + "stem"))
        }
      />
      {showMarks && (
        <label className="ex-marks">
          [
          <NumberInText
            value={part.marks}
            label={label + " marks"}
            change={
              change &&
              ((n) =>
                change((p) => {
                  p.marks = n;
                  p.answerLines = answerLines(n);
                }, part.id + "marks"))
            }
          />{" "}
          {part.marks === 1 ? "mark" : "marks"}]
        </label>
      )}
    </>
  );
}
export function Question({
  q,
  n,
  scheme,
  citations,
  change,
  extraLines,
}: {
  q: ExamQuestion;
  citations?: ReactNode;
  n: number;
  scheme: boolean;
  change?: Change<ExamQuestion>;
  extraLines?: number[];
}) {
  const label = "Question " + n;
  return (
    <div className="ex-body">
      <div className="ex-row">
        <b>{n}.</b>
        <Prompt label={label} part={q} change={change} showMarks={!q.parts.length} />
        {citations}
      </div>
      {q.figureId && <Figure id={q.figureId} className="ex-figure" question={!scheme} />}
      {!q.parts.length && (
        <Response part={q} label={label} scheme={scheme} change={change} extra={extraLines?.[0]} />
      )}
      {q.parts.map((part, i) => {
        const letter = String.fromCharCode(97 + i);
        const props: PartProps = {
          part,
          label: label + " part " + letter,
          scheme,
          change: change && ((edit, key) => change((item) => edit(item.parts[i]!), key)),
        };
        return (
          <div key={part.id} className="ex-part">
            <div className="ex-row">
              <span>({letter})</span>
              <Prompt {...props} />
              {change && (
                <IconButton
                  compact
                  className="ex-remove"
                  label={"Remove " + props.label}
                  onClick={() => {
                    toast("Part removed", () =>
                      change((item) => {
                        if (item.parts.some((p) => p.id === part.id)) return;
                        if (!item.parts.length) {
                          const other = q.parts.find((p) => p.id !== part.id);
                          if (other) {
                            item.parts.push({
                              id: other.id,
                              stem: item.stem,
                              marks: item.marks,
                              marking: item.marking,
                              answerLines: item.answerLines,
                            });
                            item.stem = q.stem;
                          }
                          item.answerLines = 0;
                          item.marks = 0;
                          item.marking = [];
                        }
                        item.parts.splice(i, 0, part);
                      }),
                    );
                    change((item) => {
                      item.parts.splice(i, 1);
                      if (
                        item.parts.length === 1 &&
                        ["Answer both parts.", "Answer all parts."].includes(item.stem)
                      ) {
                        const remaining = item.parts[0]!;
                        Object.assign(item, remaining, { id: item.id, parts: [] });
                      } else if (!item.parts.length) {
                        item.marks = 1;
                        item.marking = [];
                        item.answerLines = 3;
                      }
                    });
                  }}
                >
                  <Trash2 />
                </IconButton>
              )}
            </div>
            <Response {...props} extra={extraLines?.[i]} />
          </div>
        );
      })}
    </div>
  );
}
