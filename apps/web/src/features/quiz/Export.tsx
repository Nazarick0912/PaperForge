import { useEffect, useState } from "react";
import type { MoodlePreflight, PdfExportRequest, QuizAssessment } from "@paperforge/shared";
import { Button, Checkbox, Dialog } from "../../components/studio";
import { exportAssessment, moodlePreflight, previewAssessment } from "../../lib/api/assessments";
import { errorMessage } from "../../lib/workspace";

type Format = PdfExportRequest["view"] | "moodle";
const formats: { value: Format; label: string }[] = [
  { value: "questionPaper", label: "Question paper PDF" },
  { value: "markingScheme", label: "Marking scheme PDF" },
  { value: "moodle", label: "Moodle XML" },
];
type Preview = { html: string } | MoodlePreflight;

export function QuizExport({
  assessment,
  close,
  jump,
}: {
  assessment: QuizAssessment;
  close: () => void;
  jump: (questionId: string) => void;
}) {
  const [format, select] = useState<Format>("questionPaper");
  const [preview, setPreview] = useState<Preview>();
  const [prepareError, setPrepareError] = useState("");
  const [attempt, retry] = useState(0);
  const [accepted, accept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const request =
      format === "moodle"
        ? moodlePreflight(assessment.id)
        : previewAssessment(assessment, format, controller.signal);
    void request.then(
      (value) => {
        if (!controller.signal.aborted) setPreview(value);
      },
      (error) => {
        if (!controller.signal.aborted) setPrepareError(errorMessage(error));
      },
    );
    return () => controller.abort();
  }, [assessment, format, attempt]);

  const warnings = preview && "warnings" in preview ? preview.warnings : [];
  const blocking = warnings.some((warning) => warning.blocking);

  async function download() {
    setBusy(true);
    setDownloadError("");
    try {
      await exportAssessment(assessment.id, format, accepted);
      close();
    } catch (error) {
      setDownloadError(errorMessage(error));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title="Export"
      className="w-[720px] max-w-[calc(100vw-1.5rem)]"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !preview || blocking || (!!warnings.length && !accepted)}
            onClick={() => void download()}
          >
            {busy ? "Preparing export…" : downloadError ? "Retry download" : "Download"}
          </Button>
        </>
      }
    >
      <fieldset className="divide-y divide-ed-line" disabled={busy}>
        <legend className="sr-only">Format</legend>
        {formats.map(({ value, label }) => (
          <label key={value} className="flex cursor-pointer items-center gap-3 py-3">
            <input
              name="quiz-export-format"
              type="radio"
              checked={value === format}
              onChange={() => {
                setPreview(undefined);
                setPrepareError("");
                setDownloadError("");
                accept(false);
                select(value);
              }}
            />{" "}
            {label}
          </label>
        ))}
      </fieldset>
      {downloadError && (
        <p role="alert" className="my-2 text-ed-warn">
          {downloadError}
        </p>
      )}
      {prepareError ? (
        <div className="my-2">
          <p role="alert" className="text-ed-warn">
            {prepareError}
          </p>
          <Button
            compact
            onClick={() => {
              setPrepareError("");
              retry(attempt + 1);
            }}
          >
            Retry preview
          </Button>
        </div>
      ) : !preview ? (
        <p role="status">
          {format === "moodle" ? "Checking Moodle export…" : "Loading PDF preview…"}
        </p>
      ) : "html" in preview ? (
        <iframe
          title="PDF preview"
          sandbox=""
          srcDoc={preview.html}
          className="mt-3 block h-[min(46dvh,420px)] w-full rounded-ed-control border border-ed-line bg-ed-desk"
        />
      ) : warnings.length ? (
        <div className="mt-3 rounded-ed-control bg-ed-warn-soft p-3 text-sm">
          {blocking && (
            <p className="font-semibold text-ed-warn">Fix these issues before exporting.</p>
          )}
          <ul className="mt-2 grid gap-2">
            {warnings.map(({ message, questionId, blocking }, index) => {
              const number = assessment.questions.findIndex(
                (question) => question.id.toLowerCase() === questionId?.toLowerCase(),
              );
              const detail = number >= 0 ? message.replace(/^Q\d+ · /u, "") : message;
              const text = blocking ? "Error: " + detail : detail;
              return (
                <li key={index}>
                  {number >= 0 ? (
                    <a
                      href={"?q=" + encodeURIComponent(assessment.questions[number]!.id)}
                      onClick={(event) => {
                        event.preventDefault();
                        jump(assessment.questions[number]!.id);
                      }}
                      className="underline underline-offset-2"
                    >
                      Question {number + 1}: {text}
                    </a>
                  ) : (
                    text
                  )}
                </li>
              );
            })}
          </ul>
          {!blocking && (
            <Checkbox
              className="mt-2"
              label="I accept these export warnings"
              checked={accepted}
              disabled={busy}
              onChange={(event) => accept(event.target.checked)}
            />
          )}
        </div>
      ) : (
        <p role="status" className="mt-3 text-ed-ink-2">
          Ready to export to Moodle.
        </p>
      )}
    </Dialog>
  );
}
