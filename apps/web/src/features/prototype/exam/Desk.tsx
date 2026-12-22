import { count } from "../documents";
import { OutlineItem, outlineText } from "../ui/OutlineItem";
import { toast } from "../ui";
import { useLayoutEffect, useState } from "react";
import { useEntryScroll } from "../ui/entry";
import { useLocation, useSearchParams } from "react-router";
import { questionMarks, sectionMarks, useWorkspace } from "../store";
import type { ExamPaper, ExamQuestion } from "../types";
import { Masthead, SectionHeading, type Update } from "./Paper";
import { AddQuestion, EditableQuestion } from "./QuestionTools";

function jump(id: string) {
  document.getElementById("ex-" + id)?.scrollIntoView?.({ block: "start" });
}
function Outline({
  doc,
  selected,
  choose,
}: {
  doc: ExamPaper;
  selected: string;
  choose: (id: string) => void;
}) {
  let n = 0;
  return (
    <nav
      aria-label="Paper outline"
      className="ex-outline hidden shrink-0 overflow-y-auto border-r border-ed-line bg-ed-surface p-3 md:block lg:p-4"
    >
      {doc.sections.map((s) => (
        <div key={s.id} className="mb-6">
          <button
            type="button"
            onClick={() => {
              choose("");
              jump(s.id);
            }}
            className="ex-jump font-semibold"
          >
            <span>{s.title || "Untitled section"}</span>
            <span>{count(sectionMarks(s), "mark")}</span>
          </button>
          {s.questions.map((q) => (
            <button
              type="button"
              key={q.id}
              className="ex-jump"
              title={outlineText(q.stem)}
              aria-current={selected === q.id}
              onClick={() => {
                choose(q.id);
                jump(q.id);
              }}
            >
              <OutlineItem
                number={++n}
                text={q.stem}
                topic={q.topic}
                detail={questionMarks(q) + (questionMarks(q) === 1 ? " mark" : " marks")}
              />
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}
export function Desk({
  doc,
  update,
  scheme,
  outline,
}: {
  doc: ExamPaper;
  update: Update;
  scheme: boolean;
  outline: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const restore = useEntryScroll("desk");
  const selected = params.get("q") ?? "";
  const [initial] = useState(params.has("field") ? "" : selected);
  const { key } = useLocation();
  const field = params.get("field");
  useLayoutEffect(() => {
    if (!field) return;
    const q = document.getElementById("ex-" + selected);
    const [kind, part, point] = field.split("-");
    let target = q?.querySelector("[contenteditable=true]");
    if (kind === "documentTitle") target = document.querySelector('[aria-label="Document title"]');
    if (kind === "marks") target = document.querySelector('[aria-label="Target marks"]');
    if (kind === "add") target = document.querySelector(".ex-add button");
    if (kind === "part")
      target = q?.querySelectorAll(".ex-part .ex-row [contenteditable=true]").item(Number(part));
    if (kind === "marking") {
      const marking = q?.querySelectorAll(".ex-marking").item(Number(part));
      target =
        marking?.querySelectorAll("[contenteditable=true]").item(Number(point)) ??
        marking?.querySelector(".ex-point-controls button");
    }
    if (target instanceof HTMLElement) {
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "center" });
    }
  }, [key, field, selected]);
  useLayoutEffect(() => {
    if (initial) jump(initial);
  }, [initial]);
  useLayoutEffect(() => {
    const desk = document.querySelector<HTMLElement>(".ex-desk");
    if (desk && !field) return restore(desk);
  }, [restore, field]);
  function choose(id: string) {
    if (id === selected) return;
    const next = new URLSearchParams(params);
    next.delete("field");
    if (id) next.set("q", id);
    else next.delete("q");
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const { sources } = useWorkspace();
  const questions = doc.sections.flatMap((s) => s.questions);
  const cited = new Set(questions.flatMap((q) => q.citations.map((c) => c.sourceId)));
  const available = sources.filter(
    (s) =>
      doc.sourceIds.includes(s.id) &&
      s.sections.length &&
      (s.kind !== "Past paper" || cited.has(s.id) || doc.sourceIds.length === 1),
  );
  function focus(id: string, edit = false) {
    choose(id);
    requestAnimationFrame(() => {
      jump(id);
      if (edit)
        document
          .getElementById("ex-" + id)
          ?.querySelector<HTMLElement>("[contenteditable=true]")
          ?.focus({ preventScroll: true });
    });
  }
  function move(from: string, to: string) {
    if (!from || from === to) return;
    update((d) => {
      const src = d.sections.find((s) => s.questions.some((q) => q.id === from));
      const dst = d.sections.find((s) => s.questions.some((q) => q.id === to));
      if (!src || !dst) return;
      const index = dst.questions.findIndex((q) => q.id === to);
      const [item] = src.questions.splice(
        src.questions.findIndex((q) => q.id === from),
        1,
      );
      const after = Number(d.sections.indexOf(src) < d.sections.indexOf(dst));
      dst.questions.splice(index + after, 0, item!);
    });
    focus(from);
  }
  return (
    <div className="flex min-h-0 flex-1 print:hidden">
      {outline && <Outline doc={doc} selected={selected} choose={choose} />}
      <div className="ex-frame flex min-w-0 flex-1 flex-col bg-ed-desk">
        <div
          className="ex-scroll ex-desk min-w-0 flex-1 overflow-y-auto"
          onPointerDown={(e) => {
            if (e.target instanceof Element && !e.target.closest(".ex-edit-question,.ed-floating"))
              choose("");
          }}
        >
          <article className="ex-live ex-paper mx-auto rounded-ed-paper bg-ed-surface shadow-ed-paper">
            <Masthead doc={doc} update={update} />
            {doc.sections.map((s, i) => {
              const insert = (at: number) => (q: ExamQuestion) => {
                update((d) => {
                  d.sections[i]!.questions.splice(at, 0, q);
                });
                focus(q.id, !q.stem);
              };
              return (
                <section key={s.id} id={"ex-" + s.id}>
                  <SectionHeading
                    section={s}
                    index={i}
                    remove={
                      doc.sections.length > 1
                        ? () => {
                            update((d) => {
                              d.sections.splice(i, 1);
                            });
                            if (s.questions.some((q) => q.id === selected)) choose("");
                            toast("Section removed", () =>
                              update((d) => {
                                if (!d.sections.some((item) => item.id === s.id))
                                  d.sections.splice(i, 0, s);
                              }),
                            );
                          }
                        : undefined
                    }
                    change={(edit, key) =>
                      update((d) => edit(d.sections[i]!), { coalesceKey: s.id + key })
                    }
                  />
                  {!s.questions.length && (
                    <AddQuestion
                      section={s.questions}
                      show
                      questions={questions}
                      sources={available}
                      insert={insert(0)}
                    />
                  )}
                  {s.questions.map((q, j) => (
                    <div key={q.id}>
                      <EditableQuestion
                        docId={doc.id}
                        q={q}
                        selected={selected === q.id}
                        select={() => choose(q.id)}
                        scheme={scheme}
                        questions={questions}
                        sources={available}
                        insert={insert(j + 1)}
                        move={move}
                        remove={() => {
                          toast("Question removed", () =>
                            update((d) => {
                              const section = d.sections.find((item) => item.id === s.id);
                              if (
                                section &&
                                !d.sections.some((item) =>
                                  item.questions.some((existing) => existing.id === q.id),
                                )
                              )
                                section.questions.splice(j, 0, q);
                            }),
                          );
                          update((d) => {
                            d.sections[i]!.questions.splice(j, 1);
                          });
                          choose("");
                        }}
                        replace={(next) =>
                          update((d) => {
                            d.sections[i]!.questions[j] = next;
                          })
                        }
                        change={(edit, key) =>
                          update(
                            (d) => {
                              const item = d.sections
                                .flatMap((s) => s.questions)
                                .find((item) => item.id === q.id);
                              if (item) edit(item);
                            },
                            { coalesceKey: key },
                          )
                        }
                      />
                      <AddQuestion
                        section={s.questions}
                        show={false}
                        questions={questions}
                        sources={available}
                        insert={insert(j + 1)}
                      />
                    </div>
                  ))}
                </section>
              );
            })}
            <p className="pt-10 text-center text-[15px] font-bold tracking-wide uppercase">
              End of paper
            </p>
          </article>
        </div>
      </div>
    </div>
  );
}
