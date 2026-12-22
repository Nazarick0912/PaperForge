import { count } from "../documents";
import { OutlineItem, outlineText } from "../ui/OutlineItem";
import { toast } from "../ui";
import { useLayoutEffect, useState } from "react";
import { useEntryScroll } from "../ui/entry";
import { useLocation, useSearchParams } from "react-router";
import { questionMarks, sectionMarks, useWorkspace } from "../store";
import type { ExamPaper, ExamQuestion } from "../types";
import { Masthead } from "./Masthead";
import { restoreAt } from "./restore";
import { AddSection, nextSectionTitle } from "./Sections";
import { numbered } from "./tree";
import { SectionHeading, type Update } from "./Paper";
import { AddQuestion, EditableQuestion } from "./QuestionTools";

function jump(id: string) {
  document.getElementById("ex-" + id)?.scrollIntoView?.({ block: "start" });
}
function outlinePrompt(q: ExamQuestion) {
  const part = q.parts[0];
  return (
    q.scenario?.find((b) => b.text.trim())?.text ||
    q.stem.trim() ||
    part?.stem.trim() ||
    part?.subparts?.[0]?.stem.trim() ||
    ""
  );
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
  return (
    <nav
      aria-label="Paper outline"
      className="ex-outline hidden shrink-0 overflow-y-auto border-r border-ed-line bg-ed-surface p-3 md:block lg:p-4"
    >
      {numbered(doc).map(({ section: s, questions }) => (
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
          {questions.map(({ q, n }) => (
            <button
              type="button"
              key={q.id}
              className="ex-jump"
              title={outlineText(outlinePrompt(q))}
              aria-current={selected === q.id}
              onClick={() => {
                choose(q.id);
                jump(q.id);
              }}
            >
              <div className="min-w-0 flex-1">
                {q.group && <strong>{q.group}</strong>}
                <OutlineItem
                  number={n}
                  text={outlinePrompt(q)}
                  topic={q.topic}
                  detail={questionMarks(q) + (questionMarks(q) === 1 ? " mark" : " marks")}
                />
              </div>
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}
export function Desk({
  count,
  showScheme,
  doc,
  update,
  scheme,
  outline,
}: {
  doc: ExamPaper;
  update: Update;
  count: number;
  showScheme: () => void;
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

    let target = q?.querySelector("[contenteditable=true]");
    if (field === "documentTitle") target = document.querySelector('[aria-label="Document title"]');
    if (field === "marks") target = document.querySelector('[aria-label="Target marks"]');
    if (field === "add") target = document.querySelector(".ex-add button");
    const scope = field.startsWith("malay-") ? document : q;
    const holder = Array.from(scope?.querySelectorAll("[data-field]") ?? []).find(
      (el) => el.getAttribute("data-field") === field,
    );
    if (holder)
      target =
        holder.querySelector(
          field === "marking-correct" || field.startsWith("score-")
            ? "input"
            : "[contenteditable=true]",
        ) ?? holder.querySelector("button");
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
      if (!src || !dst || src.kind !== dst.kind) return;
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
    <div className="flex min-h-0 min-w-0 flex-1 print:hidden">
      {outline && <Outline doc={doc} selected={selected} choose={choose} />}
      <div className="ex-editor-frame flex min-w-0 flex-1 flex-col bg-ed-desk">
        <div
          className="ex-scroll ex-desk min-w-0 flex-1 overflow-y-auto"
          onPointerDown={(e) => {
            if (e.target instanceof Element && !e.target.closest(".ex-edit-question,.ed-floating"))
              choose("");
          }}
        >
          <article className="ex-live ex-paper mx-auto rounded-ed-paper bg-ed-surface shadow-ed-paper">
            <Masthead doc={doc} update={update} count={count} />
            <footer className="mt-auto pt-6 text-right">
              {count > 1 && <div>...2/-</div>}
              {doc.format.confidential && (
                <b>
                  <u>SULIT</u>
                </b>
              )}
            </footer>
          </article>
          <article className="ex-live ex-paper mx-auto rounded-ed-paper bg-ed-surface shadow-ed-paper">
            {numbered(doc).map(({ section: s, questions: items }, i) => {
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
                                restoreAt(d.sections, i, s);
                              }),
                            );
                          }
                        : undefined
                    }
                    change={(edit, key) =>
                      update((d) => edit(d.sections[i]!), {
                        coalesceKey: key ? s.id + key : undefined,
                      })
                    }
                  />
                  {!s.questions.length && (
                    <AddQuestion
                      section={s.questions}
                      kind={s.kind}
                      show
                      questions={questions}
                      sources={available}
                      insert={insert(0)}
                    />
                  )}
                  {items.map(({ q, n }, j) => (
                    <div key={q.id}>
                      <EditableQuestion
                        n={n}
                        format={doc.format}
                        total={doc.targetMarks}
                        space={s.answerSpace}
                        showScheme={showScheme}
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
                        kind={s.kind}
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
            <div className="mt-6 text-center">
              <AddSection
                add={(kind) => {
                  const id = crypto.randomUUID();
                  update((d) => {
                    d.sections.push({
                      id,
                      kind,
                      title:
                        nextSectionTitle(d.sections) +
                        (kind === "objective"
                          ? " (Objective Questions)"
                          : " (Structured Questions)"),
                      instructions: "",
                      questions: [],
                    });
                  });
                  requestAnimationFrame(() => jump(id));
                }}
              />
            </div>
            <p className="ex-end">- oooOooo -</p>
          </article>
        </div>
      </div>
    </div>
  );
}
