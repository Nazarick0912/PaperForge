import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowDown,
  IndentIncrease,
  IndentDecrease,
  Trash2,
  Save,
  FileDown,
} from "lucide-react";
import {
  AssessmentSchema,
  QuizQuestionKindSchema,
  assessmentMarks,
  formatMarkUnits,
  type Assessment,
  type MoodleWarning,
  type PdfExportRequest,
  type PortableContent,
} from "@paperforge/shared";
import {
  exportAssessment,
  moodlePreflight,
  previewAssessment,
  saveAssessment,
} from "../../lib/api/assessments";
import { edit, newGroup, newQuestion, newQuiz, newSection, outline, type EditNode } from "./model";
import { Fields } from "./Fields";
import { mathIssues } from "./math";

type View = PdfExportRequest["view"];
function Preview({ draft, view }: { draft: Assessment; view: View }) {
  const [html, setHtml] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    previewAssessment(draft, view, controller.signal)
      .then((v) => setHtml(v.html))
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [draft, view]);
  if (error) return <p role="alert">{error}</p>;
  return html ? (
    <div className="overflow-auto rounded-lg bg-slate-200 p-3">
      <iframe
        title="A4 preview"
        sandbox=""
        srcDoc={html}
        className="mx-auto h-[297mm] w-[210mm] bg-white shadow-md [zoom:.78]"
      />
    </div>
  ) : (
    <p>Preparing preview…</p>
  );
}
function snippet(c?: PortableContent) {
  const b = c?.blocks[0];
  if (!b) return "";
  if (b.type === "blockMath") return b.latex;
  const nodes = b.type === "paragraph" ? b.inlines : b.items[0]?.inlines;
  return nodes?.map((n) => (n.type === "text" ? n.text : n.latex)).join("");
}
function name(n: EditNode) {
  if ("items" in n) return n.title;
  if (n.kind === "fillInBlank")
    return (
      n.blankSentence.before.map((v) => (v.type === "text" ? v.text : v.latex)).join("") + " ____"
    );
  return snippet(n.prompt) || (n.kind === "group" ? "Question group" : "Untitled question");
}
const tabs = ["Edit", "Answers & Marking Scheme", "A4 Print Preview"] as const;
const kinds = {
  trueFalse: "True / false",
  mcq: "Multiple choice",
  shortAnswer: "Short answer",
  fillInBlank: "Fill in the blank",
};
export function Workspace({ initial }: { initial: Assessment }) {
  const [saved, setSaved] = useState(initial);
  const [a, setDraft] = useState(initial);
  const [selection, select] = useState("");
  const [tab, setTab] = useState<(typeof tabs)[number]>("Edit");
  const [view, setView] = useState<View>("questionPaper");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<MoodleWarning[]>([]);
  const dirty = JSON.stringify(a) !== JSON.stringify(saved);
  const validation = AssessmentSchema.safeParse(a);
  const rows = useMemo(() => outline(a), [a]);
  const invalidMath = useMemo(() => mathIssues(rows), [rows]);
  const exportDisabled = dirty || invalidMath.length > 0;
  const fieldHeading = useRef<HTMLHeadingElement>(null);
  const row =
    rows.find((r) => r.node.id === selection) ?? rows.find((r) => "marksHundredths" in r.node)!;
  const node = row.node;
  const key = node.id;
  const answers = tab === tabs[1];
  useEffect(() => {
    if (!dirty) return;
    function unload(e: BeforeUnloadEvent) {
      e.preventDefault();
    }
    function navigation(e: MouseEvent) {
      if (
        e.target instanceof Element &&
        e.target.closest("a[href]") &&
        !window.confirm("Leave this draft and discard unsaved changes?")
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", navigation, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", navigation, true);
    };
  }, [dirty]);

  function update(next: Assessment) {
    setDraft(next);
    setWarnings([]);
    setError("");
  }
  function apply(action: Parameters<typeof edit>[2]) {
    select(key);
    update(edit(a, key, action));
  }
  function add(child: EditNode) {
    if (a.kind === "exam" && "items" in child) update({ ...a, sections: [...a.sections, child] });
    else if (a.kind === "quiz" && "explanation" in child)
      update({ ...a, questions: [...a.questions, child] });
    else if ("kind" in child && (child.kind === "question" || child.kind === "group")) {
      if ("items" in node) apply({ ...node, items: [...node.items, child] });
      else if (
        node.kind === "group" &&
        (child.kind === "question" || child.children.every((c) => c.kind === "question"))
      ) {
        apply({ ...node, children: [...node.children, child as (typeof node.children)[number]] });
      }
    }
    select(child.id);
    setTab("Edit");
  }

  async function perform(action: "save" | "moodle" | View, accepted = false) {
    setBusy(true);
    setError("");
    try {
      if (action === "save") {
        const result = await saveAssessment(a);
        setSaved(result);
        setDraft(result);
      } else {
        if (action === "moodle" && !accepted) {
          const result = await moodlePreflight(a.id);
          if (result.warnings.length) {
            setWarnings(result.warnings);
            return;
          }
        }
        await exportAssessment(a.id, action, accepted);
        setWarnings([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="panel space-y-4">
        <div className="bar">
          <input
            aria-label="Assessment title"
            className="flex-[1_1_16rem] text-lg font-semibold"
            value={a.title}
            onChange={(e) => update({ ...a, title: e.target.value })}
          />
          <strong>
            {validation.success ? formatMarkUnits(assessmentMarks(a)) + " marks" : "Check draft"}
          </strong>
          <span className={dirty ? "text-amber-700" : "text-green-700"}>
            {dirty ? "Unsaved changes" : "Saved"}
          </span>
          <button
            className="primary"
            disabled={!dirty || !validation.success}
            onClick={() => perform("save")}
          >
            <Save />
            Save
          </button>
        </div>
        <div className="bar">
          <div className="tools">
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  setTab(t);
                  if (t === tabs[1] && !("marksHundredths" in node)) select("");
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="tools">
            <button disabled={exportDisabled} onClick={() => perform("questionPaper")}>
              <FileDown />
              PDF Question Paper
            </button>
            <button disabled={exportDisabled} onClick={() => perform("markingScheme")}>
              PDF Marking Scheme
            </button>
            {a.kind === "quiz" && (
              <button disabled={exportDisabled} onClick={() => perform("moodle")}>
                Moodle XML
              </button>
            )}
          </div>
        </div>
        {dirty && <p className="text-pf-muted">Save changes before exporting.</p>}
        {busy && <p role="status">Working…</p>}
        {error && <p role="alert">{error}</p>}
        {invalidMath.length > 0 && (
          <div className="space-y-2 rounded-lg bg-amber-50 p-4 text-amber-900">
            <strong>Fix invalid LaTeX before exporting</strong>
            <ul aria-label="Invalid LaTeX locations" className="max-h-48 space-y-1 overflow-auto">
              {invalidMath.map(({ id, label, field, answers }) => (
                <li key={id + field}>
                  <button
                    onClick={() => {
                      select(id);
                      setTab(answers ? tabs[1] : tabs[0]);
                      requestAnimationFrame(() => fieldHeading.current?.focus());
                    }}
                  >
                    {label} · {field}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!validation.success && (
          <div role="alert">
            {validation.error.issues.slice(0, 6).map((issue, i) => (
              <p key={i}>
                {issue.path.map((p) => (typeof p === "number" ? p + 1 : String(p))).join(" › ")} —{" "}
                {issue.message}
              </p>
            ))}
          </div>
        )}
        {warnings.length > 0 && (
          <div className="space-y-2 rounded-lg bg-amber-50 p-4 text-amber-900">
            <strong>Review Moodle export</strong>
            {warnings.map((w, i) => (
              <p key={i}>
                {w.blocking ? "Blocked · " : ""}
                {w.message}
              </p>
            ))}
            {!warnings.some((w) => w.blocking) && (
              <button onClick={() => perform("moodle", true)}>Download XML</button>
            )}{" "}
            <button onClick={() => setWarnings([])}>Cancel</button>
          </div>
        )}
      </div>
      {tab === tabs[2] ? (
        <>
          <div className="tools">
            <button
              aria-pressed={view === "questionPaper"}
              onClick={() => setView("questionPaper")}
            >
              Question Paper
            </button>
            <button
              aria-pressed={view === "markingScheme"}
              onClick={() => setView("markingScheme")}
            >
              Marking Scheme
            </button>
            <small>Scroll horizontally for additional A4 pages.</small>
          </div>
          {validation.success && <Preview key={view} draft={a} view={view} />}
        </>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[17rem_minmax(0,1fr)]">
          <div className="panel min-w-0 space-y-3">
            <div className="bar">
              <strong>Outline</strong>
              {a.kind === "exam" ? (
                <button onClick={() => add(newSection())}>+ Section</button>
              ) : (
                <select
                  aria-label="Add question"
                  value=""
                  onChange={(e) => add(newQuiz(QuizQuestionKindSchema.parse(e.target.value)))}
                >
                  <option disabled value="">
                    + Question
                  </option>
                  {QuizQuestionKindSchema.options.map((k) => (
                    <option key={k} value={k}>
                      {kinds[k]}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="max-h-64 space-y-1 overflow-auto xl:max-h-[66vh]">
              {rows.map((r) => (
                <button
                  key={r.node.id}
                  className="row"
                  aria-pressed={key === r.node.id}
                  style={{ paddingLeft: r.level * 12 + 8 + "px" }}
                  onClick={() => select(r.node.id)}
                >
                  <b>{r.label}</b>
                  <span className="truncate">{name(r.node)}</span>
                </button>
              ))}
            </div>
            {a.kind === "exam" && <small>Select a section or group to add questions.</small>}
          </div>
          <div className="panel min-w-0 space-y-4" key={key}>
            <div className="bar">
              <h2 ref={fieldHeading} tabIndex={-1} className="text-lg font-semibold">
                {row.label}
                {" · "}
                {!("kind" in node)
                  ? "Section settings"
                  : node.kind === "group"
                    ? "Question group"
                    : node.kind === "question"
                      ? "Question"
                      : kinds[node.kind]}
              </h2>
              <div className="tools">
                <button disabled={!row.index} aria-label="Move up" onClick={() => apply("up")}>
                  <ArrowUp />
                </button>
                <button
                  disabled={row.index === row.count - 1}
                  aria-label="Move down"
                  onClick={() => apply("down")}
                >
                  <ArrowDown />
                </button>
                {row.level > 0 && (
                  <>
                    <button
                      disabled={!row.canIndent}
                      title="Indent into previous group"
                      aria-label="Indent"
                      onClick={() => apply("indent")}
                    >
                      <IndentIncrease />
                    </button>
                    <button
                      disabled={!row.canOutdent}
                      title="Move out of group"
                      aria-label="Outdent"
                      onClick={() => apply("outdent")}
                    >
                      <IndentDecrease />
                    </button>
                  </>
                )}
                <button
                  disabled={row.count === 1}
                  aria-label="Remove selected item"
                  onClick={() => {
                    if (window.confirm("Remove this item and its contents?")) {
                      apply("remove");
                      select("");
                    }
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            </div>
            {("items" in node || node.kind === "group") && (
              <div className="tools">
                <button onClick={() => add(newQuestion())}>+ Question</button>
                {row.level < 2 && <button onClick={() => add(newGroup())}>+ Group</button>}
              </div>
            )}
            <Fields node={node} answers={answers} change={apply} />
          </div>
        </div>
      )}
    </fieldset>
  );
}
