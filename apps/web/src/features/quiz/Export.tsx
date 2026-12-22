import { useEffect, useRef, useState } from "react";
import type {
  AssessmentPresentationProfile,
  MoodlePreflight,
  PdfExportRequest,
  QuizAssessment,
} from "@paperforge/shared";
import { Button, Checkbox, Dialog } from "../../components/studio";
import { PaperFormatSection } from "../../components/studio/PaperFormat";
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
  presentationProfile,
  courseCode,
  save,
  onFormatChange,
  close,
  jump,
}: {
  assessment: QuizAssessment;
  presentationProfile?: AssessmentPresentationProfile;
  courseCode: string;
  save: () => Promise<QuizAssessment>;
  onFormatChange: (
    profile: AssessmentPresentationProfile,
    options?: { coalesceKey?: string },
  ) => void;
  close: () => void;
  jump: (questionId: string) => void;
}) {
  const [format, select] = useState<Format>("questionPaper");
  const [response, setResponse] = useState<{
    key: string;
    preview?: Preview;
    error?: string;
  }>();
  const [attempt, retry] = useState(0);
  const [accepted, accept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const dismissed = useRef(false);
  const profile = format === "moodle" ? undefined : presentationProfile;
  const requestKey = JSON.stringify([format, attempt, profile]);
  const current = response?.key === requestKey ? response : undefined;
  const { preview, error: prepareError } = current ?? {};

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      async () => {
        try {
          const value =
            format === "moodle"
              ? await moodlePreflight(assessment.id)
              : await previewAssessment(
                  { ...assessment, presentationProfile: profile },
                  format,
                  controller.signal,
                );
          if (!controller.signal.aborted) setResponse({ key: requestKey, preview: value });
        } catch (error) {
          if (!controller.signal.aborted)
            setResponse({ key: requestKey, error: errorMessage(error) });
        }
      },
      format === "moodle" ? 0 : 250,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [assessment, format, profile, requestKey]);

  const warnings = preview && "warnings" in preview ? preview.warnings : [];
  const blocking = warnings.some((warning) => warning.blocking);

  function dismiss() {
    dismissed.current = true;
    close();
  }

  async function download() {
    if (busy) return;
    setBusy(true);
    setDownloadError("");
    try {
      const saved = await save();
      if (dismissed.current) return;
      if (
        format !== "moodle" &&
        JSON.stringify(saved.presentationProfile) !== JSON.stringify(profile)
      )
        throw new Error("The paper format changed while preparing the export. Try again.");
      await exportAssessment(saved.id, format, accepted);
      if (!dismissed.current) close();
    } catch (error) {
      if (dismissed.current) return;
      setDownloadError(errorMessage(error));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title="Export"
      className="w-[720px] max-w-[calc(100vw-1.5rem)]"
      onClose={dismiss}
      footer={
        <>
          {downloadError && (
            <p role="alert" className="w-full text-sm wrap-anywhere text-ed-warn">
              {downloadError}
            </p>
          )}
          <Button onClick={dismiss}>Close</Button>
          <Button
            variant="primary"
            disabled={busy || !preview || blocking || (!!warnings.length && !accepted)}
            onClick={() => void download()}
          >
            {busy ? "Working…" : "Download"}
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
                setDownloadError("");
                accept(false);
                select(value);
                retry((n) => n + 1);
              }}
            />{" "}
            {label}
          </label>
        ))}
      </fieldset>
      {format !== "moodle" && (
        <fieldset className="min-w-0" disabled={busy}>
          <PaperFormatSection
            quiz
            value={profile}
            courseCode={courseCode}
            onChange={(next, options) => {
              setDownloadError("");
              onFormatChange(next, options);
            }}
          />
        </fieldset>
      )}
      {prepareError ? (
        <div className="my-2">
          <p role="alert" className="text-ed-warn">
            {prepareError}
          </p>
          <Button compact onClick={() => retry((n) => n + 1)}>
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
                        dismiss();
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
