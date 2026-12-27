import type { ProgressReporter } from "../../components/studio/Steps";
import { GenerationPreview } from "../../components/studio/GenerationPreview";
import { count as questionCount } from "../../components/studio/documents";
import { outcomeUnknown, isApiClientError } from "../../lib/api/errors";
import { useState, useEffect, useId, useRef, type ComponentProps, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  ExamBlueprintDraftDetailResponseSchema,
  AssessmentPresentationProfileSchema,
  newExamProfile,
  type AssessmentPresentationProfile,
  type ExamBlueprintDraftDetailResponse as Detail,
  type ExamBlueprintDraftSummary,
  type ExamBlueprintExtractionResponse,
  type ExamAssessment,
  type ExamBlueprint,
} from "@paperforge/shared";
import {
  Composer,
  Button,
  Select,
  Details,
  SourceField,
  MiniSheet,
  GenerationProgress,
  type ProgressStep,
  useSourceDetails,
  useGenerationTask,
  useEntryState,
  Dialog,
} from "../../components/studio";
import {
  createDoc,
  starterText,
  rememberDoc,
  loadDocument,
  metadata,
  newExam,
  useLibrary,
  sourceTitle,
  canUseForStructure,
  errorMessage,
} from "../../lib/workspace";
import { setAssessmentCourse } from "../../lib/api/assessments";
import { PaperFormatSection } from "../../components/studio/PaperFormat";
import {
  getExamBlueprintExtractionCapabilities,
  getExamGenerationCapabilities,
  confirmExamBlueprintDraft,
  saveExamBlueprintDraft,
  getExamBlueprintDraft,
  listExamBlueprintDrafts,
  extractExamBlueprintCandidate,
  createExamBlueprintDraft,
  generateExamAssessment,
} from "../../lib/api/exams";
import { Plan, PlanPreview, blueprint, usePlan } from "./Plan";
import {
  Structure,
  Findings,
  useReview,
  readCarriedNotes,
  ReviewPreview,
  type CarriedNotes,
} from "./Review";

// A cancelled request can still finish on the server. Keep looking up the
// original operation on Retry, including after dismissing the progress dialog.
async function recoverable<T>(
  signal: AbortSignal,
  pending: boolean,
  send: (recoverOnly: boolean) => Promise<T>,
  track: (pending: boolean) => void,
  keepPendingOnSuccess = false,
) {
  if (!pending) {
    track(true);
    try {
      const result = await send(false);
      if (!keepPendingOnSuccess) track(false);
      return result;
    } catch (error) {
      if (
        !outcomeUnknown(error) &&
        !(isApiClientError(error) && error.apiCode === "INTERNAL_ERROR")
      ) {
        track(false);
        throw error;
      }
      if (signal.aborted) throw error;
    }
  }
  try {
    const result = await send(true);
    if (!keepPendingOnSuccess) track(false);
    return result;
  } catch (error) {
    if (isApiClientError(error) && error.status === 404 && error.apiCode) {
      track(false);
      return undefined;
    }
    throw error;
  }
}

type Task = {
  title: string;
  steps?: ProgressStep[];
  preview?: ReactNode;
  sources?: string[];
  run: (signal: AbortSignal, progress: ProgressReporter) => Promise<() => void>;
  fallback?: ComponentProps<typeof GenerationProgress>["fallback"];
};
type Start = (task: Task) => void;
type DetailsState = ReturnType<typeof useSourceDetails>;
function readDetail(raw: string) {
  try {
    return raw ? ExamBlueprintDraftDetailResponseSchema.safeParse(JSON.parse(raw)).data : undefined;
  } catch {
    return undefined;
  }
}
function blank(details: DetailsState, presentationProfile?: AssessmentPresentationProfile) {
  const doc = newExam(details.title.trim() || "Untitled exam", details.courseCode.trim());
  doc.presentationProfile = newExamProfile(presentationProfile);
  const section = doc.sections[0]!;
  section.title = "Section A";
  section.items[0] = {
    id: crypto.randomUUID(),
    kind: "question",
    prompt: starterText.prompt,
    marksHundredths: 100,
    sourceReferences: [],
    marking: {
      mode: "descriptive",
      modelAnswer: starterText.modelAnswer,
      guidance: starterText.guidance,
    },
  };
  return doc;
}

function Generate({
  start,
  details,
  problem,
  plan,
  presentationProfile,
  blueprintId,
  sections,
  count,
}: {
  start: Start;
  details: DetailsState;
  problem: string;
  plan?: ReturnType<typeof usePlan>;
  presentationProfile?: AssessmentPresentationProfile;
  blueprintId?: string;
  sections?: string[];
  count: number;
}) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [permission, setPermission] = useState<Task>();
  const [pending, setPending] = useEntryState("pendingExam", "");
  const previous = useRef<
    | {
        key: string;
        requestId: string;
        recovering?: boolean;
        plan?: ExamBlueprint;
        assessment?: ExamAssessment;
        mode?: "live-gemini" | "openai-compatible" | "mock";
      }
    | undefined
  >(undefined);
  function generate() {
    const instructionalReferences = details.scope.references;
    const keyParts = [instructionalReferences, blueprintId, plan?.rows, details.title];
    const key = JSON.stringify(presentationProfile ? [...keyParts, presentationProfile] : keyParts);
    if (previous.current?.key !== key) {
      const recover = blueprintId && pending.endsWith(":" + key);
      previous.current = {
        key,
        requestId: recover ? pending.split(":")[0]! : crypto.randomUUID(),
        ...(recover ? { mode: "live-gemini", recovering: true } : {}),
        plan: plan && blueprint(details.title, plan.rows, presentationProfile),
      };
    }
    const attempt = previous.current;
    const requestId = attempt.requestId;
    const courseCode = details.courseCode.trim();
    const display: Omit<Task, "run"> = {
      title: "Creating your exam",
      sources: details.selected.map(sourceTitle),
      steps: [
        { id: "plan", label: "Plan ready", state: "done" },
        { id: "exam", label: "Creating " + questionCount(count, "question"), state: "active" },
        ...(courseCode ? [{ id: "save", label: "Save course", state: "next" as const }] : []),
      ],
      preview: (
        <GenerationPreview
          title={details.title}
          rows={
            sections ??
            plan?.rows.map((row) => row.title + " · " + questionCount(row.count, "question")) ??
            []
          }
        />
      ),
    };
    async function run(signal: AbortSignal, progress: ProgressReporter): Promise<() => void> {
      if (!attempt.assessment) {
        if (!attempt.mode) {
          progress.working("Checking exam generation options");
          const caps = await getExamGenerationCapabilities(
            { blueprintId, instructionalReferences },
            signal,
          );
          const live =
            !!blueprintId && caps.liveAvailable && caps.selectionAuthorization?.authorized === true;
          if (live)
            return () =>
              setPermission({
                ...display,
                run: (s, report) => {
                  attempt.mode = "live-gemini";
                  return run(s, report);
                },
              });
          attempt.mode = caps.defaultMode;
        }
        const mode = attempt.mode;
        const live = mode === "live-gemini";
        const base = { instructionalReferences, requestId };
        const send = (recoverOnly: boolean) => {
          progress.working(
            recoverOnly
              ? "Looking for your saved exam"
              : "Creating " + questionCount(count, "question"),
          );
          return generateExamAssessment(
            blueprintId
              ? {
                  ...base,
                  recoverOnly,
                  blueprintId,
                  ...(live
                    ? { mode: "live-gemini" as const, externalProviderAcknowledged: true }
                    : { mode }),
                }
              : { ...base, plan: attempt.plan!, mode: live ? undefined : mode },
            signal,
          );
        };
        const result = live
          ? await recoverable(signal, !!attempt.recovering, send, (recovering) => {
              attempt.recovering = recovering;
              setPending(recovering ? requestId + ":" + key : "");
            })
          : await send(false);
        if (!result) {
          attempt.mode = undefined;
          throw new Error("No saved exam was found. Check Exams before starting again.");
        }
        attempt.assessment = result.assessment;
      }
      const exam = attempt.assessment;
      if (courseCode) progress.saving("Saving course");
      const meta = courseCode ? await setAssessmentCourse(exam.id, courseCode, signal) : undefined;
      const saved = meta
        ? await loadDocument({ ...meta, kind: "exam", courseCode: meta.courseCode ?? "" }, signal)
        : undefined;
      return () => {
        if (saved) rememberDoc(saved.value, metadata(saved.doc));
        else rememberDoc(exam);
        navigate("/exams/" + exam.id, { replace: true, state });
      };
    }
    start({ ...display, run });
  }
  return (
    <>
      <Button variant="primary" disabled={!!problem} onClick={generate}>
        Generate {count} {count === 1 ? "question" : "questions"}
      </Button>
      <Permission task={permission} clear={() => setPermission(undefined)} start={start}>
        Send the selected material and confirmed plan to the external AI service? This may incur
        charges.
      </Permission>
    </>
  );
}
function Permission({
  task,
  clear,
  start,
  children,
}: {
  task?: Task;
  clear: () => void;
  start: Start;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={!!task}
      title="Use AI assistance?"
      onClose={clear}
      footer={
        <>
          <Button onClick={clear}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              clear();
              if (task) start(task);
            }}
          >
            Allow and continue
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
function Materials({ details, pastId }: { details: DetailsState; pastId: string }) {
  return <SourceField excludeId={pastId} details={details} />;
}
function PastSelection({
  details,
  pastId,
  setPast,
  open,
  start,
}: {
  details: DetailsState;
  pastId: string;
  setPast: (id: string) => void;
  open: (detail: Detail, resume?: boolean) => void;
  start: Start;
}) {
  const [drafts, setDrafts] = useState<ExamBlueprintDraftSummary[]>([]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const unreadableId = useId();
  useEffect(() => {
    const controller = new AbortController();
    void listExamBlueprintDrafts(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setDrafts(result.drafts);
      },
      (e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      },
    );
    return () => controller.abort();
  }, [retry]);
  return (
    <>
      <Select
        label="Past paper for structure (optional)"
        aria-describedby={details.sources.every(canUseForStructure) ? undefined : unreadableId}
        value={pastId}
        onChange={(e) => setPast(e.target.value)}
      >
        <option value="">No past paper</option>
        {details.sources.map((s) => {
          const readable = canUseForStructure(s);
          const taken = details.selected.includes(s);
          return (
            <option key={s.id} value={s.id} disabled={!readable || taken}>
              {sourceTitle(s)}
              {!readable ? " (no readable text)" : taken ? " (in Sources)" : ""}
            </option>
          );
        })}
      </Select>
      {!details.sources.every(canUseForStructure) && (
        <p id={unreadableId} className="text-sm text-ed-ink-2">
          Files marked “no readable text” can't provide a structure. Upload the scan again with
          “Read figures and scanned pages” on, or use a copy with selectable text.
        </p>
      )}
      <p className="text-sm text-ed-ink-2">
        Use a different file from your teaching sources. Only the structure comes from the past
        paper.
      </p>
      {error && (
        <p role="alert">
          {error}{" "}
          <Button
            onClick={() => {
              setError("");
              setRetry((n) => n + 1);
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {!!drafts.length && (
        <Select
          label="Resume a saved plan"
          value=""
          onChange={(e) => {
            const id = e.target.value;
            if (id)
              start({
                title: "Opening your plan",
                run: async (signal) => {
                  const result = await getExamBlueprintDraft(id, signal);
                  return () => open(result, true);
                },
              });
          }}
        >
          <option value="">Choose a plan</option>
          {drafts.map((d) => (
            <option
              key={d.id}
              value={d.id}
              disabled={details.selected.some((s) => s.id === d.sourceDocumentId)}
            >
              {d.title || d.sourceFileName} · {d.isCurrentRevisionConfirmed ? "Confirmed" : "Draft"}{" "}
              · {d.sourceFileName}
            </option>
          ))}
        </Select>
      )}
    </>
  );
}
function Extract({
  pastId,
  examTitle,
  start,
  open,
  problem,
}: {
  pastId: string;
  examTitle: string;
  start: Start;
  open: (detail: Detail) => void;
  problem: string;
}) {
  const [permission, setPermission] = useState<Task>();
  const [pending, setPending, clearPending] = useEntryState("pendingExtraction:" + pastId, "");
  const request = useRef(pending);
  const triedAI = useRef(!!pending);
  const lastMode = useRef<ExamBlueprintExtractionResponse["mode"]>(undefined);
  const [offline, setOffline] = useState<Task>();
  const staged = useRef<ExamBlueprintExtractionResponse | undefined>(undefined);
  const title = "Reading the past paper";
  async function extract(
    mode: ExamBlueprintExtractionResponse["mode"],
    signal: AbortSignal,
    progress: ProgressReporter,
  ) {
    let result = staged.current;
    lastMode.current = mode;
    if (!result) {
      if (mode === "offline")
        result = await extractExamBlueprintCandidate(pastId, signal, { mode });
      else {
        triedAI.current = true;
        const requestId = request.current.split(":")[1] || crypto.randomUUID();
        result = await recoverable(
          signal,
          !!request.current,
          (recoverOnly) =>
            extractExamBlueprintCandidate(pastId, signal, {
              mode,
              requestId,
              externalProviderAcknowledged: true,
              recoverOnly,
            }),
          (recovering) => {
            request.current = recovering ? mode + ":" + requestId : "";
            setPending(request.current);
          },
          true,
        );
      }
      if (!result) throw new Error("No saved result was found. Retry to check extraction options.");
      staged.current = result;
    }
    progress.saving("Saving your plan");
    const detail = await createExamBlueprintDraft(pastId, signal, {
      mode: result.mode,
      stagedCandidateId: result.stagedCandidateId,
      // The review reports a title that can't be saved.
      title: titleProblem(examTitle) ? undefined : examTitle,
    });
    return () => {
      request.current = "";
      clearPending();
      open(detail);
    };
  }
  const offlineTask: Task = {
    title: "Reading the past paper offline",
    run: (signal, progress) => extract("offline", signal, progress),
  };
  // The AI service answered and refused this paper, so sending it again is unlikely to help.
  const fallback: Task["fallback"] = (error) =>
    isApiClientError(error) &&
    error.status === 422 &&
    lastMode.current &&
    lastMode.current !== "offline" &&
    !staged.current
      ? { label: "Try offline extraction", onSelect: () => start(offlineTask) }
      : undefined;
  async function run(signal: AbortSignal, progress: ProgressReporter): Promise<() => void> {
    lastMode.current = undefined;
    if (staged.current) return extract(staged.current.mode, signal, progress);
    if (request.current)
      return extract(
        request.current.startsWith("openai-compatible:") ? "openai-compatible" : "live-gemini",
        signal,
        progress,
      );
    const caps = await getExamBlueprintExtractionCapabilities(pastId, signal);
    if (!caps.aiAssistAvailable || caps.documentAuthorization?.authorized === false) {
      if (
        triedAI.current ||
        caps.aiAssistEnabled ||
        caps.documentAuthorization ||
        caps.unavailableCode === "authorization-already-consumed"
      )
        return () => setOffline(offlineTask);
      return extract("offline", signal, progress);
    }
    const { defaultMode } = await getExamGenerationCapabilities(undefined, signal);
    const mode = defaultMode === "openai-compatible" ? defaultMode : "live-gemini";
    let approved = true;
    return () =>
      setPermission({
        title,
        fallback,
        run: (s, report) => {
          // Approval covers one dispatch. Retry rechecks pending recovery or asks again.
          if (!approved) return run(s, report);
          approved = false;
          return extract(mode, s, report);
        },
      });
  }
  return (
    <>
      <Button
        variant="primary"
        disabled={!!problem}
        onClick={() => start({ title, run, fallback })}
      >
        Extract structure
      </Button>
      <Dialog
        open={!!offline}
        title="Use offline extraction?"
        onClose={() => setOffline(undefined)}
        footer={
          <>
            <Button onClick={() => setOffline(undefined)}>Cancel</Button>
            <Button
              onClick={() => {
                if (offline) start(offline);
                setOffline(undefined);
              }}
            >
              Extract offline
            </Button>
          </>
        }
      >
        AI assistance is unavailable for this paper. Offline extraction uses only the text and
        layout of the document.
      </Dialog>
      <Permission task={permission} clear={() => setPermission(undefined)} start={start}>
        Send this past paper to the configured AI service to read its structure? This may incur
        charges.
      </Permission>
    </>
  );
}
function titleProblem(title: string) {
  if (!title.trim()) return "Enter a title.";
  if (title.length > 2000) return "Shorten the title to 2,000 characters or fewer.";
  return "";
}
/**
 * The title the educator gave a saved plan. Older plans started with the past paper's title, so an
 * untouched one counts as having none.
 */
function ownTitle({ draft, eligibility }: Detail) {
  const { title } = draft.workingDraft;
  const inherited =
    draft.revision === 1 &&
    !eligibility.isCurrentRevisionConfirmed &&
    title === draft.originalCandidate.title;
  return inherited ? "" : title.trim() && title;
}
function sourceError(details: DetailsState, pastId: string) {
  if (details.selected.some((s) => s.id === pastId))
    return "Remove the past paper from Sources before continuing.";
  if (details.courseCode.trim().length > 32) return "Course codes can have up to 32 characters.";
  if (!details.selected.length) return "Choose at least one source.";
  if (details.scope.problem) return details.scope.problem;
  if (!details.title.trim()) return "Enter an exam title.";
  return titleProblem(details.title);
}
function Review({
  details,
  detail,
  back,
  start,
  save,
  carried,
}: {
  details: DetailsState;
  detail: Detail;
  back: () => void;
  start: Start;
  save: (detail: Detail, notes?: CarriedNotes) => void;
  carried?: CarriedNotes;
}) {
  const state = useReview(detail, details.title, carried);
  const { draft, eligibility, confirmations } = detail;
  const titleField = useRef<HTMLInputElement>(null);
  const [titleChecked, setTitleChecked] = useState(false);
  const titleError = titleProblem(details.title);
  // A blank title waits for Save, so a new plan doesn't open with an error.
  const showTitleError = titleChecked || !!details.title.trim();
  const current =
    eligibility.isCurrentRevisionConfirmed &&
    confirmations.find((c) => c.draftRevision === draft.revision);
  const count = state.evaluation.counts.leaves;
  const ready = current && !state.dirty;
  const problem = ready
    ? sourceError(details, draft.sourceDocumentId) ||
      (count > 64 ? "Choose at most 64 questions." : "")
    : state.dirty
      ? "Save the changes before confirming."
      : !eligibility.eligible
        ? "Review the plan and resolve the findings below."
        : "";
  return (
    <Composer
      title="Review exam plan"
      previousStep
      backLabel="exam setup"
      back={back}
      problem={problem}
      preview={
        <MiniSheet title={details.title} course={details.courseCode}>
          <ReviewPreview state={state} />
        </MiniSheet>
      }
      action={
        ready ? (
          <Generate
            start={start}
            count={count}
            problem={problem}
            details={details}
            blueprintId={current.blueprintId}
            sections={state.draft.sections.map(
              (section) => section.title + " · " + questionCount(section.items.length, "question"),
            )}
          />
        ) : state.dirty ? (
          <Button
            variant="primary"
            onClick={() => {
              setTitleChecked(true);
              if (titleError) {
                titleField.current?.focus();
                return;
              }
              start({
                title: "Saving your plan",
                run: async (signal) => {
                  if (
                    state.input.reviewDecisions.some(
                      (x) => x.status === "resolved" && x.note.trim().length < 3,
                    )
                  )
                    throw new Error("Add at least three characters to each resolution note.");
                  const next = await saveExamBlueprintDraft(draft.id, state.input, signal);
                  const { id: draftId, revision } = next.draft;
                  return () => save(next, { draftId, revision, decisions: state.staleNotes });
                },
              });
            }}
          >
            Save plan
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={!eligibility.eligible}
            onClick={() =>
              start({
                title: "Confirming your plan",
                run: async (signal) => {
                  const {
                    draft: record,
                    eligibility,
                    confirmations,
                  } = await confirmExamBlueprintDraft(draft.id, draft.revision, signal);
                  return () => save({ draft: record, eligibility, confirmations });
                },
              })
            }
          >
            Confirm plan
          </Button>
        )
      }
    >
      <Materials details={details} pastId={draft.sourceDocumentId} />
      <Details
        kind="Exam"
        details={details}
        titleRef={titleField}
        titleError={showTitleError ? titleError : undefined}
      />
      <section className="grid gap-4 border-t border-ed-line pt-4">
        <h2 className="text-xl font-semibold">{ready ? "Confirmed plan" : "Sections"}</h2>
        <p className="wrap-anywhere">Based on {draft.sourceFileName}</p>
        <Structure state={state} />
        <Findings state={state} />
      </section>
      <PaperFormatSection
        value={newExamProfile(state.draft.presentationProfile)}
        courseCode={details.courseCode}
        notice={
          draft.originalCandidate.presentationProfile &&
          "Detected from the past paper. Check it before confirming."
        }
        onChange={(presentationProfile) => state.change({ ...state.draft, presentationProfile })}
      />
    </Composer>
  );
}
export function ExamComposer() {
  const details = useSourceDetails("exam");
  const plan = usePlan();
  const [rawProfile, setProfile] = useEntryState("paperFormat", "");
  let presentationProfile: AssessmentPresentationProfile | undefined;
  try {
    if (rawProfile)
      presentationProfile = AssessmentPresentationProfileSchema.safeParse(
        JSON.parse(rawProfile),
      ).data;
  } catch {
    // An unreadable entry opens with the standard format.
  }
  const [pastId, setPast] = useEntryState("pastId", "");
  const [saved, setSaved] = useEntryState("examReview", "");
  const [carried, setCarried] = useEntryState("examReviewNotes", "");
  const detail = readDetail(saved);
  const navigate = useNavigate();
  const { state } = useLocation();
  const library = useLibrary("sources");
  const [task, start, trigger] = useGenerationTask<Task>();
  // The title that came with the last plan. Any other title is the educator's own, and resuming a
  // plan keeps it.
  const [planTitle, setPlanTitle] = useEntryState("planTitle", "");
  const save = (detail: Detail, notes?: CarriedNotes) => {
    setSaved(JSON.stringify(detail));
    setPlanTitle(detail.draft.workingDraft.title);
    if (notes) setCarried(notes.decisions.length ? JSON.stringify(notes) : "");
  };
  function open(detail: Detail, resume = false) {
    const custom = !!details.name?.trim() && details.name !== planTitle;
    const title = (resume && !custom && ownTitle(detail)) || details.title;
    setPast(detail.draft.sourceDocumentId);
    // Set even a suggested title, so changing the sources later can't rename the plan.
    details.setTitle(title);
    save(detail);
    // A suggested title can differ from the one an older plan was saved with.
    if (!custom) setPlanTitle(title);
  }
  const issue = sourceError(details, pastId);
  const chosen = details.sources.find((s) => s.id === pastId);
  const past = chosen && canUseForStructure(chosen) ? chosen : undefined;
  const problem = pastId
    ? details.selected.some((s) => s.id === pastId)
      ? issue
      : !past
        ? chosen
          ? "This past paper has no readable text. Choose another file."
          : "Choose an available past paper."
        : ""
    : issue || plan.error;
  return (
    <>
      <fieldset className="contents" disabled={!!task} inert={!!task}>
        {detail ? (
          <Review
            key={detail.draft.id + ":" + detail.draft.revision}
            details={details}
            detail={detail}
            back={() => setSaved("")}
            start={start}
            save={save}
            carried={readCarriedNotes(carried)}
          />
        ) : (
          <Composer
            title="New exam"
            backLabel="exams"
            back={() => navigate("/exams")}
            problem={problem}
            preview={
              <MiniSheet title={details.title} course={details.courseCode}>
                {past ? (
                  <p className="mt-5 border-t pt-4">Structure from {sourceTitle(past)}</p>
                ) : (
                  <PlanPreview {...plan} />
                )}
              </MiniSheet>
            }
            action={
              <>
                {pastId ? (
                  <Extract
                    key={pastId}
                    pastId={pastId}
                    examTitle={details.title}
                    start={start}
                    open={open}
                    problem={problem}
                  />
                ) : (
                  <Generate
                    start={start}
                    details={details}
                    problem={problem}
                    plan={plan}
                    presentationProfile={presentationProfile}
                    count={plan.count}
                  />
                )}
                <Button
                  onClick={() => {
                    const draft = blank(details, presentationProfile);
                    start({
                      title: "Creating your exam",
                      run: async (signal) => {
                        if (details.courseCode.trim().length > 32)
                          throw new Error("Course codes can have up to 32 characters.");
                        const doc = await createDoc(draft, signal);
                        return () => navigate("/exams/" + doc.id, { replace: true, state });
                      },
                    });
                  }}
                >
                  Start with a blank exam
                </Button>
              </>
            }
          >
            {library.error && (
              <p role="alert">
                {library.error} <Button onClick={library.reload}>Retry</Button>
              </p>
            )}
            <Materials details={details} pastId={pastId} />
            <Details kind="Exam" details={details} />
            <section className="space-y-4 border-t border-ed-line pt-5">
              <h2 className="text-xl font-semibold">Sections</h2>
              <PastSelection {...{ details, pastId, setPast, open, start }} />
              {!pastId && <Plan plan={plan} />}
            </section>
            {!pastId && (
              <PaperFormatSection
                value={newExamProfile(presentationProfile)}
                courseCode={details.courseCode}
                onChange={(profile) => setProfile(JSON.stringify(profile))}
              />
            )}
          </Composer>
        )}
      </fieldset>
      {task && (
        <GenerationProgress
          key={task.title}
          {...task}
          returnFocus={trigger}
          delay={!task.steps}
          onCancel={() => start(undefined)}
          onComplete={(finish) => {
            start(undefined);
            finish();
          }}
        />
      )}
    </>
  );
}
