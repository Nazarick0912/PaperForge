import { useEffect, useState } from "react";
import {
  AssessmentPresentationProfileSchema,
  exportFilename,
  type AssessmentPresentationProfile,
  type MoodlePreflight,
  type PdfExportRequest,
  type QuizAssessment,
} from "@paperforge/shared";
import { pdfFormats } from "../../components/studio/Workflow";
import { Checkbox, ExportDialog } from "../../components/studio";
import { ExportNote, HeaderNote } from "../../components/studio/PaperFormat";
import { exportAssessment, moodlePreflight, previewAssessment } from "../../lib/api/assessments";
import { errorMessage, getWorkspace, toCanonical, type QuizDoc } from "../../lib/workspace";

type Format = PdfExportRequest["view"] | "moodle";
type Preview = { html: string } | MoodlePreflight;

type WarningGroup = { message: string; blocking: boolean; questions: number[] };
function groupWarnings(warnings: MoodlePreflight["warnings"], doc: QuizAssessment) {
  const groups = new Map<string, WarningGroup>();
  for (const { message, questionId, blocking } of warnings) {
    const index = doc.questions.findIndex(
      (question) => question.id.toLowerCase() === questionId?.toLowerCase(),
    );
    const text = index < 0 ? message : message.replace(/^Q\d+ · /u, "");
    const key = JSON.stringify([text, blocking, index < 0]);
    const group = groups.get(key) ?? { message: text, blocking, questions: [] };
    if (index >= 0 && !group.questions.includes(index)) group.questions.push(index);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function QuizExport({
  doc,
  dirty,
  blocked,
  save,
  close,
  jump,
  changeFormat,
  editHeader,
}: {
  doc: QuizDoc;
  dirty: boolean;
  blocked: boolean;
  save: (signal: AbortSignal) => Promise<QuizAssessment>;
  close: () => void;
  jump: (questionId: string) => void;
  changeFormat: (profile: AssessmentPresentationProfile) => void;
  editHeader: () => void;
}) {
  // Keep the preview stable while saving replaces the workspace copy.
  const [local, setLocal] = useState(() => toCanonical(doc, getWorkspace().bases[doc.id]));
  const assessment = local.ok ? local.value : undefined;
  const [format, select] = useState<Format>("questionPaper");
  const [preview, setPreview] = useState<Preview>();
  const [prepareError, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [accepted, accept] = useState(false);
  const [deferred, defer] = useState(false);
  const waiting = format === "moodle" && deferred;

  useEffect(() => {
    if (blocked || !assessment || waiting) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const value =
          format === "moodle"
            ? await moodlePreflight(assessment.id, signal)
            : await previewAssessment(assessment, format, signal, doc.courseCode);
        if (!signal.aborted) setPreview(value);
      } catch (error) {
        if (!signal.aborted) setError(errorMessage(error));
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [blocked, assessment, format, waiting, attempt, doc.courseCode]);

  const warnings = preview && "warnings" in preview ? preview.warnings : [];
  const blocking = warnings.some((warning) => warning.blocking);

  function resetPreview(id: Format) {
    select(id);
    setPreview(undefined);
    setError("");
    accept(false);
    defer(dirty);
  }

  function addAnswerLines() {
    const presentationProfile = AssessmentPresentationProfileSchema.parse({
      ...doc.presentationProfile,
      writeInSpace: "ruled",
    });
    changeFormat(presentationProfile);
    setLocal(toCanonical({ ...doc, presentationProfile }, getWorkspace().bases[doc.id]));
    resetPreview(format);
  }
  const needsLines =
    format === "questionPaper" &&
    (doc.presentationProfile?.writeInSpace ?? "none") === "none" &&
    doc.questions.some((question) => question.kind === "shortAnswer");

  async function download(view: Format, signal: AbortSignal) {
    const saved = await save(signal);
    signal.throwIfAborted();
    if (
      view !== "moodle" &&
      JSON.stringify(saved.presentationProfile) !== JSON.stringify(assessment?.presentationProfile)
    )
      throw new Error("The paper format changed while preparing the export. Try again.");
    if (view === "moodle" && !preview) {
      const result = await moodlePreflight(saved.id, signal);
      signal.throwIfAborted();
      setPreview(result);
      if (result.warnings.length) return "review" as const;
    }
    await exportAssessment(saved.id, view, signal, accepted);
  }

  return (
    <ExportDialog<Format>
      open
      doc={doc}
      onClose={close}
      formats={[
        ...pdfFormats(doc.title, doc.questions.length),
        {
          id: "moodle",
          label: "Moodle XML",
          filename: exportFilename(doc.title, "moodle"),
          count: doc.questions.length,
          unit: "question",
        },
      ]}
      onSelect={resetPreview}
      onRefresh={() => {
        const current = getWorkspace();
        const saved = current.docs[doc.id];
        if (saved?.kind === "quiz") setLocal(toCanonical(saved, current.bases[doc.id]));
        resetPreview(format);
      }}
      disabled={
        !assessment || (!preview && !waiting) || blocking || (!!warnings.length && !accepted)
      }
      previewFailure={
        prepareError
          ? {
              message: prepareError,
              retry: () => {
                setError("");
                retry((n) => n + 1);
              },
            }
          : undefined
      }
      perform={download}
      notes={(view) =>
        view !== "moodle" && (
          <>
            {needsLines && (
              <ExportNote action="Add answer lines" onAction={addAnswerLines}>
                Short-answer questions have no space for answers.
              </ExportNote>
            )}
            <HeaderNote
              doc={doc}
              view={view}
              edit={() => {
                close();
                editHeader();
              }}
            />
          </>
        )
      }
    >
      {!local.ok ? (
        <p role="alert">{local.issues[0]?.text}</p>
      ) : prepareError ? null : !preview ? (
        <p role="status" className="mt-3 text-sm text-ed-ink-2">
          {waiting
            ? "Moodle checks run when you select Download."
            : format === "moodle"
              ? "Checking Moodle export…"
              : "Loading PDF preview…"}
        </p>
      ) : "html" in preview ? (
        <iframe
          title="PDF preview"
          sandbox=""
          srcDoc={preview.html}
          className="mt-3 block h-[min(46dvh,420px)] w-full rounded-ed-control border border-ed-line bg-ed-desk"
        />
      ) : warnings.length ? (
        <div aria-live="polite" className="mt-3 rounded-ed-control bg-ed-warn-soft p-3 text-sm">
          {blocking && (
            <p className="font-semibold text-ed-warn">Fix these issues before exporting.</p>
          )}
          <ul className="mt-2 grid gap-2">
            {groupWarnings(warnings, local.value).map(({ message, blocking, questions }, index) => (
              <li key={index}>
                {blocking && "Error: "}
                {message}
                {questions.length > 0 && (
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-1 text-ed-ink-2">
                    {questions.length === 1 ? "Question" : "Questions"}
                    {questions.map((number) => {
                      const { id } = local.value.questions[number]!;
                      return (
                        <a
                          key={id}
                          href={"?q=" + encodeURIComponent(id)}
                          aria-label={"Go to question " + (number + 1)}
                          onClick={(event) => {
                            event.preventDefault();
                            close();
                            jump(id);
                          }}
                          className="grid min-h-6 min-w-6 place-items-center font-medium text-ed-accent underline underline-offset-2 max-sm:min-h-11 max-sm:min-w-11"
                        >
                          {number + 1}
                        </a>
                      );
                    })}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {!blocking && (
            <Checkbox
              className="mt-2"
              label="I accept these export warnings"
              checked={accepted}
              onChange={(event) => accept(event.target.checked)}
            />
          )}
        </div>
      ) : (
        <p role="status" className="mt-3 text-ed-ink-2">
          Ready to export to Moodle.
        </p>
      )}
    </ExportDialog>
  );
}
