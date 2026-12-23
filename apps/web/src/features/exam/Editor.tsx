import { DraftConflict } from "../../components/studio/DraftConflict";
import { useState, useEffect, useLayoutEffect } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { ZoomIn, ZoomOut, Eye, PanelLeft, PenLine, Plus, SlidersHorizontal, X } from "lucide-react";
import { nextSectionTitle } from "./Plan";
import { type PdfExportRequest } from "@paperforge/shared";
import {
  Button,
  Checkbox,
  EditorBar,
  useEditorBack,
  EmptyState,
  IconButton,
  SegmentedControl,
  InlineText,
  RichTextField,
  ExportDialog,
  OutlineItem,
  SuggestionWaiting,
  outlineText,
  useEntryState,
  useEntryScroll,
  Drawer,
  RewriteNotice,
} from "../../components/studio";
import { count as describeCount } from "../../components/studio/documents";
import { PaperFormat } from "../../components/studio/PaperFormat";
import {
  newExamSection,
  newLeaf,
  withFreshIds,
  sectionMarks,
  paperMarks,
  questionMarks,
  getWorkspace,
  outstanding,
  issueSearch,
  useDraftEditor,
  useWorkspace,
  toCanonical,
  errorMessage,
  type ExamDoc,
  type Issue,
} from "../../lib/workspace";
import { numbered, tree, walk } from "./tree";
import { previewAssessment, exportAssessment } from "../../lib/api/assessments";
import { markLabel, Question, Operations, move, type Editor } from "./Question";
import "./editor.css";
type View = PdfExportRequest["view"];

function Preview({
  editor,
  doc,
  view,
  fit,
}: {
  editor: Editor;
  doc: ExamDoc;
  view: View;
  fit: boolean;
}) {
  const [attempt, retry] = useState(0);
  const [response, setResponse] = useState<{
    doc: ExamDoc;
    view: View;
    attempt: number;
    html?: string;
    error?: string;
  }>();
  const base = editor.base;
  useEffect(() => {
    const controller = new AbortController();
    const request = { doc, view, attempt };
    const timer = window.setTimeout(async () => {
      try {
        const result = toCanonical(doc, base);
        if (!result.ok)
          throw new Error(result.issues[0]?.text ?? "Check the exam before previewing.");
        const { html } = await previewAssessment(result.value, view, controller.signal);
        if (!controller.signal.aborted) setResponse({ ...request, html });
      } catch (e) {
        if (!controller.signal.aborted) setResponse({ ...request, error: errorMessage(e) });
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, doc, base, view]);
  const pending = response?.doc !== doc || response.view !== view || response.attempt !== attempt;
  const html = response?.view === view ? response.html : undefined;
  if (pending && !html)
    return (
      <p role="status" className="p-5">
        Preparing preview…
      </p>
    );
  if (!pending && response.error)
    return (
      <p role="alert" className="p-5">
        {response.error} <Button onClick={() => retry((n) => n + 1)}>Retry</Button>
      </p>
    );
  return (
    <div className="min-w-0 flex-1 overflow-auto bg-ed-desk" aria-busy={pending}>
      <iframe
        title={view === "questionPaper" ? "Question paper preview" : "Marking scheme preview"}
        sandbox=""
        className={"block size-full border-0" + (fit ? "" : " min-w-[820px]")}
        srcDoc={html}
      />
    </div>
  );
}
function focusItem({ itemId, field }: Issue) {
  const root = document.getElementById("ex-" + (itemId ?? "paper"));
  const holder = Array.from(root?.querySelectorAll<HTMLElement>("[data-field]") ?? []).find(
    (el) =>
      !el.closest("[inert], .ed-original") &&
      el.dataset.field === field &&
      el.closest("[id^=ex-]") === root,
  );
  const target =
    field === "rewrite"
      ? root?.querySelector<HTMLElement>('.ed-item-pill [aria-checked="true"]')
      : field === "documentTitle"
        ? document.querySelector<HTMLElement>('[aria-label="Document title"]')
        : (holder ?? root)?.querySelector<HTMLElement>(
            ":is(input,select,[contenteditable=true],button):not([inert] *, .ed-original *)",
          );
  target?.focus({ preventScroll: true });
  (target ?? root)?.scrollIntoView?.({ block: "center" });
}
const markingField = (field?: string) =>
  !!field && (["model", "guidance", "notes"].includes(field) || field.startsWith("marking-"));
function Desk({
  doc,
  editor,
  scheme,
  outline,
  mobile,
  close,
}: {
  doc: ExamDoc;
  editor: Editor;
  scheme: boolean;
  outline: boolean;
  mobile: boolean;
  close: () => void;
}) {
  const sections = numbered(doc);
  const { update } = editor;
  const restore = useEntryScroll("examDesk");
  const [params] = useSearchParams();
  const { reviews } = useWorkspace();
  const [focused, activate] = useState<string>();
  const leaves = sections.flatMap((s) =>
    s.questions.flatMap(({ q }) => walk(tree(q)).filter((b) => b.node.kind === "question")),
  );
  const active =
    leaves.find((b) => b.node.id === (focused ?? params.get("q")))?.node.id ?? leaves[0]?.node.id;
  const links = (
    <nav aria-label="Paper outline">
      {sections.map(({ section: s, questions }) => (
        <div key={s.id} className="mb-6">
          <button
            className="ex-jump font-semibold"
            onClick={() => {
              close();
              requestAnimationFrame(() => focusItem({ text: "", itemId: s.id, field: "title" }));
            }}
          >
            <span>{s.title || "Untitled section"}</span>
            <span>{markLabel(sectionMarks(s))}</span>
          </button>
          {questions.map(({ q, n }) => {
            const branches = walk(tree(q, n));
            const node = branches.find((x) => x.node.prompt)?.node ?? q;
            const pending = branches.find((x) => reviews[doc.id]?.[x.node.id]?.pending)?.node;
            const first = branches.find((x) => x.node.kind === "question")?.node;
            return (
              <button
                key={q.id}
                className="ex-jump"
                aria-current={branches.some((b) => b.node.id === active)}
                title={outlineText(node.prompt ?? "")}
                onClick={() => {
                  activate((pending ?? first ?? node).id);
                  close();
                  requestAnimationFrame(() =>
                    focusItem({
                      text: "",
                      itemId: (pending ?? node).id,
                      field: pending ? "rewrite" : "stem",
                    }),
                  );
                }}
              >
                <OutlineItem
                  number={n}
                  text={node.prompt ?? ""}
                  topic=""
                  detail={markLabel(questionMarks(q))}
                />
                {pending && <SuggestionWaiting />}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
  return (
    <>
      {outline && (
        <aside className="ex-outline hidden shrink-0 overflow-y-auto border-r border-ed-line bg-ed-surface p-3 md:block lg:p-4">
          {links}
        </aside>
      )}
      <div
        ref={(el) => (el ? restore(el) : undefined)}
        className="ex-desk min-w-0 flex-1 overflow-auto bg-ed-desk"
      >
        <div className="ex-editor-frame">
          <div
            id="ex-paper"
            className="ex-live mx-auto rounded-ed-paper bg-ed-surface font-ed-paper text-lg wrap-anywhere shadow-ed-paper"
          >
            <h1 className="text-center text-2xl font-bold">
              <InlineText
                label="Exam title"
                className="text-center text-ellipsis"
                title={doc.title}
                value={doc.title}
                placeholder="Untitled exam"
                onChange={(v) =>
                  update(
                    (d) => {
                      d.title = v;
                    },
                    { coalesceKey: "title" },
                  )
                }
              />
            </h1>
            <p className="mt-2 text-center">
              {doc.courseCode} {doc.courseCode && " · "}
              {markLabel(paperMarks(doc))}
            </p>
            {sections.map(({ section: s, questions, label }, i) => {
              const policy = s.answeringPolicy;
              return (
                <section
                  id={"ex-" + s.id}
                  key={s.id}
                  className="mt-8 border-t border-ed-line-strong pt-4"
                >
                  <div className="flex items-center gap-2">
                    <div data-field="title" className="min-w-0 flex-1 text-xl font-bold">
                      <InlineText
                        label={"Section " + label + " title"}
                        value={s.title}
                        placeholder={"Section " + label}
                        onChange={(v) =>
                          update(
                            (d) => {
                              d.sections[i]!.title = v;
                            },
                            { coalesceKey: s.id + "title" },
                          )
                        }
                      />
                    </div>
                    <b className="text-base">{markLabel(sectionMarks(s))}</b>
                    <div className="font-sans">
                      <Operations
                        label={"Section " + label}
                        index={i}
                        length={sections.length}
                        move={(by) => update((d) => move(d.sections, i, by))}
                        remove={() =>
                          update((d) => {
                            d.sections.splice(i, 1);
                          })
                        }
                        copy={() =>
                          update((d) => {
                            d.sections.splice(
                              i + 1,
                              0,
                              withFreshIds({ ...d, sections: [s] }).sections[0]!,
                            );
                          })
                        }
                      />
                    </div>
                  </div>
                  <div
                    data-field="answeringPolicy"
                    className="my-2 flex flex-wrap items-center gap-2 font-sans text-sm"
                  >
                    <select
                      className="ed-inline"
                      aria-label={"Section " + label + " answering rule"}
                      value={policy.mode}
                      onChange={(e) =>
                        update((d) => {
                          d.sections[i]!.answeringPolicy =
                            e.target.value === "choose"
                              ? { mode: "choose", requiredCount: 1 }
                              : { mode: "all" };
                        })
                      }
                    >
                      <option value="all">Answer all</option>
                      <option value="choose">Answer any</option>
                    </select>
                    {policy.mode === "choose" && (
                      <>
                        <input
                          className="ed-inline w-14"
                          aria-label={"Section " + label + " questions to answer"}
                          type="number"
                          min={1}
                          max={questions.length - 1}
                          value={policy.requiredCount || ""}
                          onChange={(e) =>
                            update(
                              (d) => {
                                d.sections[i]!.answeringPolicy = {
                                  mode: "choose",
                                  requiredCount: Number(e.target.value),
                                };
                              },
                              { coalesceKey: s.id + "rule" },
                            )
                          }
                        />
                        of {describeCount(questions.length, "question")}
                      </>
                    )}
                  </div>
                  <div data-field="instructions" className="italic">
                    <RichTextField
                      label={"Section " + label + " instructions"}
                      placeholder="Add instructions (optional)"
                      value={s.instructions ?? ""}
                      onChange={(v) =>
                        update(
                          (d) => {
                            if (v) d.sections[i]!.instructions = v;
                            else delete d.sections[i]!.instructions;
                          },
                          { coalesceKey: s.id + "instructions" },
                        )
                      }
                    />
                  </div>
                  {questions.map(({ q, n }) => (
                    <Question
                      key={q.id}
                      branch={tree(q, n)}
                      active={active}
                      activate={activate}
                      index={n - 1}
                      length={questions.length}
                      editor={editor}
                      scheme={scheme}
                      siblings={(d) => d.sections[i]!.items}
                    />
                  ))}
                  <div data-field="add" className="flex justify-center font-sans">
                    <Button
                      compact
                      variant="ghost"
                      onClick={() => {
                        const leaf = newLeaf();
                        update((d) => {
                          d.sections[i]!.items.push(leaf);
                        });
                        requestAnimationFrame(() =>
                          focusItem({ itemId: leaf.id, field: "stem", text: "" }),
                        );
                      }}
                    >
                      <Plus />
                      Add question
                    </Button>
                  </div>
                </section>
              );
            })}
            <div data-field="add" className="mt-6 text-center font-sans">
              <Button
                compact
                onClick={() =>
                  update((d) => {
                    d.sections.push(newExamSection(nextSectionTitle(d.sections)));
                  })
                }
              >
                <Plus />
                Add section
              </Button>
            </div>
          </div>
        </div>
      </div>
      {mobile && (
        <Drawer title="Outline" open onClose={close}>
          {links}
        </Drawer>
      )}
    </>
  );
}
export function ExamEditor() {
  const { id = "" } = useParams();
  const editor = useDraftEditor<ExamDoc>("exam", id);
  const navigate = useNavigate();
  const back = useEditorBack("/exams");
  if (editor.status === "loading")
    return (
      <p role="status" className="p-6">
        Loading exam…
      </p>
    );
  if (editor.status === "error")
    return (
      <p role="alert" className="p-6">
        {editor.error} <Button onClick={editor.retry}>Retry</Button>
      </p>
    );
  if (!editor.doc)
    return (
      <EmptyState
        title="Exam not found"
        action={<Button onClick={() => navigate("/exams")}>Go to exams</Button>}
      />
    );
  if (editor.conflict)
    return (
      <DraftConflict
        saved={editor.conflict}
        draft={editor.doc}
        onDiscard={editor.discard}
        onKeep={editor.keepDraft}
      />
    );
  return <Stage key={editor.doc.id} editor={editor} doc={editor.doc} back={back} />;
}
function Stage({ editor, doc, back }: { editor: Editor; doc: ExamDoc; back: () => void }) {
  const [params, setParams] = useSearchParams();
  const { key, state } = useLocation();
  const [outline, setOutline] = useEntryState("outline", true);
  const [scheme, setScheme] = useEntryState("scheme", false);
  const [fit, setFit] = useEntryState("fitPreview", true);
  const [exporting, setExporting] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [formatOpen, setFormatOpen] = useState(false);
  const [wide, setWide] = useState(() => window.innerWidth >= 1024);
  useEffect(() => {
    const resize = () => setWide(window.innerWidth >= 1024);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const { reviews } = useWorkspace();
  const issues = outstanding(doc, reviews).filter((item) => item.field !== "rewrite");
  const preview = params.get("view") === "preview";
  const field = params.get("field") ?? undefined;
  const selected = params.get("q") ?? undefined;
  const view: View = scheme ? "markingScheme" : "questionPaper";
  const { update } = editor;
  useLayoutEffect(() => {
    if (!field && !selected) return;
    const frame = requestAnimationFrame(() => {
      if (markingField(field)) setScheme(true);
      requestAnimationFrame(() => focusItem({ field, itemId: selected, text: "" }));
    });
    return () => cancelAnimationFrame(frame);
  }, [field, selected, key, setScheme]);
  function mode(next: boolean) {
    setParams(next ? { view: "preview" } : {}, { replace: true, state });
  }
  const format = (
    <PaperFormat
      value={doc.presentationProfile}
      courseCode={doc.courseCode}
      onChange={(presentationProfile, options) =>
        update((d) => {
          d.presentationProfile = presentationProfile;
        }, options)
      }
    />
  );
  return (
    <div className="ex-stage flex h-dvh min-w-0 flex-col">
      <EditorBar
        doc={doc}
        saving={editor.saving}
        saveError={editor.saveError}
        onCourseChange={(v) =>
          update((d) => {
            d.courseCode = v;
          })
        }
        onStatus={(v) =>
          update((d) => {
            d.status = v;
          })
        }
        onTitleChange={(v) =>
          update(
            (d) => {
              d.title = v;
            },
            { coalesceKey: "title" },
          )
        }
        onBack={back}
        dirty={editor.dirty}
        pending={editor.pending}
        canUndo={editor.canUndo}
        canRedo={editor.canRedo}
        onUndo={editor.undo}
        onRedo={editor.redo}
        onSave={editor.save}
        onExport={() => setExporting(true)}
        exportDisabled={editor.saving}
      >
        <IconButton
          label={preview ? "Edit" : "Print preview"}
          className="sm:hidden"
          onClick={() => mode(!preview)}
        >
          {preview ? <PenLine /> : <Eye />}
        </IconButton>
        <div className="max-sm:hidden">
          <SegmentedControl
            label="View"
            value={preview ? "preview" : "edit"}
            onChange={(v) => mode(v === "preview")}
            options={[
              { value: "edit", label: "Edit" },
              { value: "preview", label: "Print preview" },
            ]}
          />
        </div>
      </EditorBar>
      <div className="ex-options">
        {preview ? (
          <SegmentedControl
            label="Print version"
            value={view}
            onChange={(v) => setScheme(v === "markingScheme")}
            options={[
              { value: "questionPaper", label: "Question paper" },
              { value: "markingScheme", label: "Marking scheme" },
            ]}
          />
        ) : (
          <>
            <Button
              compact
              variant="ghost"
              aria-expanded={outline}
              className="hidden md:inline-flex"
              onClick={() => setOutline(!outline)}
            >
              <PanelLeft />
              Outline
            </Button>
            <IconButton label="Outline" className="md:hidden" onClick={() => setMobile(true)}>
              <PanelLeft />
            </IconButton>
            <Checkbox label="Marking scheme" checked={scheme} onChange={() => setScheme(!scheme)} />
          </>
        )}
        <Button
          compact
          variant="ghost"
          aria-expanded={formatOpen}
          className="aria-expanded:bg-ed-sunken aria-expanded:text-ed-ink"
          onClick={() => setFormatOpen(!formatOpen)}
        >
          <SlidersHorizontal className="max-sm:hidden" />
          Paper format
        </Button>
        {preview ? (
          <IconButton
            className="ml-auto"
            label={fit ? "Zoom to 100%" : "Fit width"}
            onClick={() => setFit(!fit)}
          >
            {fit ? <ZoomIn /> : <ZoomOut />}
          </IconButton>
        ) : (
          <span className="ml-auto whitespace-nowrap text-sm font-medium">
            {markLabel(paperMarks(doc))}
          </span>
        )}
      </div>
      {preview && <RewriteNotice doc={doc} />}
      {!!issues.length && (
        <details className="max-h-[24dvh] shrink-0 overflow-auto bg-ed-warn-soft px-4 py-2 text-sm">
          <summary className="cursor-pointer">
            {issues.length} {issues.length === 1 ? "thing" : "things"} to finish
          </summary>
          {issues.map((issue, i) => (
            <Link
              key={i}
              className="block py-1 underline"
              to={{ search: issueSearch(doc, issue) }}
              replace
              state={state}
              onClick={(e) => {
                e.currentTarget.closest("details")!.open = false;
              }}
            >
              {issue.text}
            </Link>
          ))}
        </details>
      )}
      <div className="flex min-h-0 flex-1">
        {preview ? (
          <Preview fit={fit} doc={doc} editor={editor} view={view} />
        ) : (
          <Desk
            doc={doc}
            editor={editor}
            scheme={scheme}
            outline={outline}
            mobile={mobile}
            close={() => setMobile(false)}
          />
        )}
        {formatOpen &&
          (wide ? (
            <aside
              aria-label="Paper format"
              className="w-80 shrink-0 overflow-y-auto overscroll-contain border-l border-ed-line bg-ed-surface p-4"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-semibold">Paper format</h2>
                <IconButton label="Close paper format" onClick={() => setFormatOpen(false)}>
                  <X />
                </IconButton>
              </div>
              {format}
            </aside>
          ) : (
            <Drawer title="Paper format" open onClose={() => setFormatOpen(false)}>
              {format}
            </Drawer>
          ))}
      </div>
      <ExportDialog<View>
        doc={doc}
        open={exporting}
        initialFormat={view}
        onClose={() => setExporting(false)}
        formats={[
          { id: "questionPaper", label: "Question paper (PDF)", filename: "question-paper.pdf" },
          { id: "markingScheme", label: "Marking scheme (PDF)", filename: "marking-scheme.pdf" },
        ]}
        perform={async (selected) => {
          if (editor.dirty && !(await editor.save()))
            throw new Error(getWorkspace().errors[doc.id] ?? "Save your changes before exporting.");
          if (getWorkspace().workingCopies[doc.id])
            throw new Error("Save your latest changes before exporting.");
          await exportAssessment(doc.id, selected);
        }}
      />
    </div>
  );
}
