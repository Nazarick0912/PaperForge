import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft, FileText, ListChecks, Trash2 } from "lucide-react";
import type { Assessment, AssessmentList } from "@paperforge/shared";
import { PageHeader } from "../../components/layout/PageHeader";
import {
  deleteAssessment,
  getAssessment,
  listAssessments,
  seedAssessments,
} from "../../lib/api/assessments";
import "./editor.css";

const Workspace = lazy(async () => ({ default: (await import("./Workspace")).Workspace }));

function OpenDraft({ id }: { id: string }) {
  const [draft, setDraft] = useState<Assessment>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    getAssessment(id)
      .then((a) => {
        if (active) setDraft(a);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : "Failed to load assessment.");
      });
    return () => {
      active = false;
    };
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  return draft ? (
    <Suspense fallback={<p>Opening editor…</p>}>
      <Workspace initial={draft} />
    </Suspense>
  ) : (
    <p>Opening draft…</p>
  );
}

function Drafts() {
  const [list, setList] = useState<AssessmentList>();
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    listAssessments()
      .then((items) => {
        if (active) setList(items);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  async function change(id?: string) {
    setBusy(true);
    setError("");
    try {
      if (id) await deleteAssessment(id);
      else {
        await seedAssessments();
        setFilter("all");
      }
      refresh((n) => n + 1);
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Request failed.");
    }
  }
  const items = list?.filter((item) => filter === "all" || item.kind === filter);
  return (
    <div className="space-y-5">
      <div className="bar">
        <div className="tools">
          {["all", "exam", "quiz"].map((kind, i) => (
            <button key={kind} aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
              {["All drafts", "Exams", "Quizzes"][i]}
            </button>
          ))}
        </div>
        {import.meta.env.DEV && (
          <button className="primary" disabled={busy} onClick={() => change()}>
            Load Sample Exam &amp; Quiz
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2">
          {error}
        </p>
      )}
      <div className="panel">
        {!items?.length ? (
          <div className="py-10 text-center">
            <FileText className="mx-auto mb-3 text-pf-primary" />
            <h2 className="mb-2 text-lg font-semibold">
              {list ? "No matching drafts" : error ? "Drafts unavailable" : "Loading drafts…"}
            </h2>
            <ul className="space-y-1 text-pf-muted">
              <li>Open a saved exam or quiz to edit questions and answers.</li>
              <li>Check the A4 preview before exporting PDF or Moodle XML.</li>
            </ul>
          </div>
        ) : (
          items.map((item) => {
            const Icon = item.kind === "exam" ? FileText : ListChecks;
            return (
              <div
                key={item.id}
                className="flex items-center gap-4 border-b border-pf-border py-4 last:border-0"
              >
                <Icon className="shrink-0 text-pf-primary" />
                <Link
                  className="min-w-0 flex-1 hover:text-pf-primary"
                  to={"/editor/" + item.id}
                  reloadDocument
                >
                  <strong className="block break-words text-base">{item.title}</strong>
                  <span className="text-pf-muted">
                    {item.kind === "exam" ? "Exam" : "Quiz"} · {item.questionCount} questions ·{" "}
                    {item.totalMarks} marks
                  </span>
                </Link>
                <button
                  disabled={busy}
                  aria-label={"Delete " + item.title}
                  onClick={() => {
                    if (window.confirm("Permanently delete " + item.title + "?"))
                      void change(item.id);
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export function EditorPage() {
  const { assessmentId } = useParams();
  return (
    <div className="editor text-sm">
      <PageHeader
        title="Unified Assessment Editor"
        description={
          assessmentId
            ? "Review questions, mark allocations and answer keys."
            : "Select a saved examination or quiz."
        }
        action={
          <Link
            className="inline-flex items-center gap-2 font-medium text-pf-primary"
            to={assessmentId ? "/editor" : "/"}
          >
            <ArrowLeft size={16} />
            {assessmentId ? "All drafts" : "Back to Dashboard"}
          </Link>
        }
      />
      {assessmentId ? <OpenDraft key={assessmentId} id={assessmentId} /> : <Drafts />}
    </div>
  );
}
