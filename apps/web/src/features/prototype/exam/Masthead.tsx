import { useState, useLayoutEffect, useRef } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { ExamPaper } from "../types";
import { Button, IconButton, toast } from "../ui";
import { Plain, Words, NumberInText } from "./Fields";
import { pageHeight } from "./pagination";
import type { Update } from "./Paper";
import { restoreAt, positionId } from "./restore";
import { duration, pageWords } from "./words";

export function Masthead({
  doc,
  update,
  scheme = false,
  count,
}: {
  doc: ExamPaper;
  update?: Update;
  scheme?: boolean;
  count: number;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const bm = doc.format.bilingual;
  const cover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = cover.current;
    if (update || !root) return;
    // Long bilingual instructions still belong on the single cover.
    function fit(el: HTMLElement) {
      el.style.fontSize = "";
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (el.offsetHeight > pageHeight)
        el.style.fontSize = Math.floor((size * pageHeight * 10) / el.offsetHeight) / 10 + "px";
    }
    fit(root);
    let active = true;
    void document.fonts?.ready.then(() => {
      if (active) fit(root);
    });
    return () => {
      active = false;
    };
  }, [doc, update, count, scheme]);
  function field(
    key:
      | "institution"
      | "school"
      | "heading"
      | "session"
      | "sitting"
      | "courseCode"
      | "courseTitle"
      | "courseTitleMalay"
      | "assessment",
    label: string,
    optional = false,
  ) {
    if (optional && !doc[key].trim() && editing !== label) return null;
    return (
      <Plain
        label={label}
        value={doc[key]}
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
  const single = doc.instructions.length === 1;
  return (
    <div className="ex-cover" ref={cover}>
      <header
        className="ex-head"
        onFocus={(e) => setEditing(e.target.getAttribute("aria-label"))}
        onBlur={() => setEditing(null)}
      >
        <div className="ex-university">{field("institution", "Institution")}</div>
        {field("school", "School", true)}
        <div className="ex-title">{field("heading", "Examination")}</div>
        <div>{field("session", "Academic session")}</div>
        <div className="ex-sitting">{field("sitting", "Month and year", true)}</div>
        <div className="ex-course">
          {field("courseCode", "Course code")}
          {(update || (doc.courseCode && doc.courseTitle)) && " \u2013 "}
          {field("courseTitle", "Course title")}
        </div>
        {bm && (doc.courseTitleMalay.trim() || editing === "Course title in Malay") && (
          <div>({field("courseTitleMalay", "Course title in Malay")})</div>
        )}
        {scheme && <div className="ex-key">Marking scheme</div>}
        <div className="ex-assessment">{field("assessment", "Assessment line", true)}</div>
        <div className="ex-duration">
          Duration :{" "}
          {update ? (
            <label
              className="group relative inline-block cursor-text"
              title="Edit duration in minutes"
            >
              <span className="group-focus-within:hidden">{duration(doc.durationMinutes)}</span>
              <span className="absolute inset-0 overflow-hidden whitespace-nowrap opacity-0 group-focus-within:static group-focus-within:opacity-100">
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
            duration(doc.durationMinutes)
          )}
        </div>
        {bm && <div>(Masa : {duration(doc.durationMinutes, true)})</div>}
      </header>
      {!scheme && (
        <>
          <div className="ex-notice">
            <p>
              Please ensure that this examination paper consists of{" "}
              <b>
                {pageWords(count)} ({count})
              </b>{" "}
              {count === 1 ? "page" : "pages"} of printed material before you begin the examination.
            </p>
            {bm && (
              <p>
                [Sila pastikan bahawa kertas peperiksaan ini mengandungi{" "}
                <b>
                  {pageWords(count, true)} ({count})
                </b>{" "}
                muka surat yang bercetak sebelum anda memulakan peperiksaan ini.]
              </p>
            )}
          </div>
          <div className="ex-instructions">
            {!single && (
              <b>
                <u>Instructions{bm ? " / Arahan" : ""}</u> :
              </b>
            )}
            <ol>
              {doc.instructions.map((instruction, i) => {
                const words = (key: "text" | "malay") => (
                  <Words
                    value={instruction[key]}
                    label={"Instruction " + (i + 1) + (key === "malay" ? " in Malay" : "")}
                    change={
                      update &&
                      ((v) =>
                        update(
                          (d) => {
                            d.instructions[i]![key] = v;
                          },
                          { coalesceKey: key + i },
                        ))
                    }
                  />
                );
                return (
                  <li key={instruction.id ?? String(i)}>
                    <div>
                      {single && (
                        <b>
                          <u>Instructions</u> :{" "}
                        </b>
                      )}
                      {words("text")}
                    </div>
                    {bm && (
                      <div data-field={"malay-" + i}>
                        [
                        {single && (
                          <b>
                            <u>Arahan</u> :{" "}
                          </b>
                        )}
                        {words("malay")}]
                      </div>
                    )}
                    {update && (
                      <IconButton
                        compact
                        label={"Remove instruction " + (i + 1)}
                        className="ex-remove"
                        onClick={() => {
                          update((d) => {
                            d.instructions.forEach((line, j) => {
                              line.id ??= positionId(line, j);
                            });
                            d.instructions.splice(i, 1);
                          });
                          toast("Instruction removed", () =>
                            update((d) => {
                              restoreAt(d.instructions, i, {
                                ...instruction,
                                id: instruction.id ?? String(i),
                              });
                            }),
                          );
                        }}
                      >
                        <Trash2 />
                      </IconButton>
                    )}
                  </li>
                );
              })}
            </ol>
            {update && (
              <Button
                compact
                variant="ghost"
                onClick={() => {
                  update((d) => {
                    d.instructions.push({ id: crypto.randomUUID(), text: "", malay: "" });
                  });
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLElement>(".ex-live li:last-child [contenteditable=true]")
                      ?.focus(),
                  );
                }}
              >
                <Plus />
                Add instruction
              </Button>
            )}
          </div>
          {doc.format.candidateBox && (
            <div className="ex-candidate">
              <span>Name</span>
              <span>Matric number</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
