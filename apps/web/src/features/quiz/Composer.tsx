import { GenerationPreview } from "../../components/studio/GenerationPreview";
import { useRef, useState } from "react";
import { outcomeUnknown } from "../../lib/api/errors";
import { Link, useLocation, useNavigate } from "react-router";
import {
  CognitiveLevelSchema,
  CourseCodeSchema,
  DifficultyLevelSchema,
  QuizGenerationConfigSchema,
  type CognitiveLevel,
  type DifficultyLevel,
  type QuizAssessment,
  type QuizGenerationConfig,
  type QuizQuestionKind,
} from "@paperforge/shared";
import {
  Button,
  Checkbox,
  Composer,
  Details,
  Dialog,
  GenerationProgress,
  Metadata,
  MiniSheet,
  SegmentedControl,
  SourceField,
  Stepper,
  TextField,
  useEntryState,
  useSourceDetails,
  useGenerationTask,
} from "../../components/studio";
import { count } from "../../components/studio/documents";
import { saveAssessment } from "../../lib/api/assessments";
import { requestQuizGeneration, setGeneratedQuizCourse } from "../../lib/api/quizzes";
import { useGenerationProvider } from "../../lib/api/use-generation-provider";
import {
  createDoc,
  formatMarks,
  sourceTitle,
  starterText,
  getWorkspace,
  newQuiz,
  newQuizQuestion,
  rememberDoc,
  loadDocument,
  metadata,
  sameValue,
  useLibrary,
  type QuizDoc,
} from "../../lib/workspace";
import { hub } from "./Hub";
import { capitalise, kinds, labels, readMarks } from "./questions";

type Creation =
  | { kind: "blank"; draft: QuizDoc }
  | {
      kind: "generate";
      config: QuizGenerationConfig;
      course: string;
      generator: "mock" | "openai-compatible";
    };

export function QuizComposer() {
  const go = useNavigate();
  const { state } = useLocation();
  const [creation, setCreation, trigger] = useGenerationTask<Creation>();
  const [uncertain, setUncertain] = useState<Creation>();
  const details = useSourceDetails("quiz", !creation && !uncertain);
  const { selected, title, courseCode } = details;
  const library = useLibrary("sources");
  const { provider, retry } = useGenerationProvider();
  const [mcq, setMcq] = useEntryState("mcq", 4);
  const [trueFalse, setTrueFalse] = useEntryState("trueFalse", 2);
  const [fillInBlank, setFillInBlank] = useEntryState("fillInBlank", 2);
  const [shortAnswer, setShortAnswer] = useEntryState("shortAnswer", 2);
  const counts: Record<QuizQuestionKind, number> = { mcq, trueFalse, fillInBlank, shortAnswer };
  const setCounts = {
    mcq: setMcq,
    trueFalse: setTrueFalse,
    fillInBlank: setFillInBlank,
    shortAnswer: setShortAnswer,
  };
  const [difficulty, setDifficulty] = useEntryState<DifficultyLevel | "mixed">(
    "difficulty",
    "mixed",
  );
  const [levelSelection, setLevels] = useEntryState("levels", "");
  const levels: CognitiveLevel[] = CognitiveLevelSchema.options.filter((level) =>
    levelSelection.split(",").includes(level),
  );
  const [savedMarks, setMarks] = useEntryState<string | undefined>("marks", undefined);
  const [ownShortMarks, setShortMarks] = useEntryState<string | undefined>(
    "shortAnswerMarks",
    undefined,
  );
  const [topic, setTopic] = useEntryState("topic", "");
  const generated = useRef<QuizAssessment>(undefined);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const course = courseCode.trim();
  const courseValid = !course || CourseCodeSchema.safeParse(course).success;
  const marks = savedMarks ?? "1";
  const defaultMarksHundredths = readMarks(marks);
  const suggestShortMarks =
    ownShortMarks === "suggested" || (ownShortMarks === undefined && savedMarks === undefined);
  const shortMarks = suggestShortMarks
    ? formatMarks(2 * (defaultMarksHundredths || 0))
    : (ownShortMarks ?? marks);
  const shortAnswerMarksHundredths = shortAnswer > 0 ? readMarks(shortMarks) : undefined;
  const config = QuizGenerationConfigSchema.safeParse({
    title: title.trim(),
    sourceReferences: details.scope.references,
    questionCounts: Object.fromEntries(
      kinds.filter((kind) => counts[kind] > 0).map((kind) => [kind, counts[kind]]),
    ),
    ...(levels.length ? { cognitiveLevels: levels } : {}),
    ...(difficulty !== "mixed" ? { targetDifficulty: difficulty } : {}),
    defaultMarksHundredths,
    ...(shortAnswerMarksHundredths ? { shortAnswerMarksHundredths } : {}),
    ...(topic.trim() ? { topicFocus: topic.trim() } : {}),
  });
  const problem = !courseValid
    ? "Use a course code of up to 32 characters."
    : !selected.length
      ? "Choose at least one source."
      : details.scope.problem
        ? details.scope.problem
        : !title.trim()
          ? "Give your quiz a title."
          : !total
            ? "Add at least one question."
            : total > 64
              ? "Choose at most 64 questions across all question types."
              : !defaultMarksHundredths
                ? "Enter positive default marks with up to two decimal places."
                : shortAnswerMarksHundredths === ""
                  ? "Enter positive short answer marks with up to two decimal places."
                  : !config.success
                    ? "Check the question counts and default marks."
                    : provider.kind === "loading"
                      ? "Checking quiz availability…"
                      : provider.kind === "failed"
                        ? "Could not check quiz availability."
                        : "";

  async function run(signal: AbortSignal, action: Creation, saving: (label: string) => void) {
    if (action.kind === "blank") return (await createDoc(action.draft, signal)).id;
    const user = getWorkspace().userId;
    function checkSession() {
      if (signal.aborted || getWorkspace().userId !== user)
        throw new Error("Quiz creation was cancelled.");
    }
    const quiz =
      generated.current ??
      (await requestQuizGeneration(action.config, signal, action.generator).catch((error) => {
        if (outcomeUnknown(error) && !signal.aborted && getWorkspace().userId === user) {
          setCreation(undefined);
          setUncertain(action);
          void library.reload();
        }
        throw error;
      }));
    checkSession();
    if (!generated.current) rememberDoc(quiz);
    generated.current = quiz;
    if (quiz.title !== action.config.title) {
      saving("Saving quiz details");
      const intended = { ...quiz, title: action.config.title };
      const current = await loadDocument({ id: quiz.id, kind: "quiz" }, signal);
      checkSession();
      const { courseCode, status } = current.doc;
      if (
        status === "draft" &&
        courseCode === action.course &&
        sameValue(current.value, intended)
      ) {
        rememberDoc(current.value, metadata(current.doc));
        return quiz.id;
      }
      if (status !== "draft" || courseCode !== "" || !sameValue(current.value, quiz))
        throw new Error("This quiz changed elsewhere. Open it from Quizzes to review the changes.");
      const { value: saved, revision } = await saveAssessment(
        intended,
        { courseCode: action.course, status: "draft" },
        signal,
        current.revision,
      );
      checkSession();
      if (saved.kind !== "quiz" || saved.id !== quiz.id || saved.title !== action.config.title)
        throw new Error("PaperForge returned a different quiz.");
      rememberDoc(saved, {
        ...metadata(current.doc),
        courseCode: action.course,
        updatedAt: revision,
      });
    } else if (action.course) {
      saving("Saving course");
      const meta = await setGeneratedQuizCourse(quiz.id, action.course, signal);
      const saved = await loadDocument(
        { ...meta, kind: "quiz", courseCode: meta.courseCode ?? "" },
        signal,
      );
      checkSession();
      rememberDoc(saved.value, metadata(saved.doc));
    }
    return quiz.id;
  }

  return (
    <fieldset className="contents" disabled={!!creation} inert={!!creation}>
      <Composer
        title="New quiz"
        backLabel="quizzes"
        back={() => go(hub)}
        preview={
          <MiniSheet title={title || "Untitled quiz"} course={courseCode}>
            <Metadata
              className="mt-3 justify-center text-[13px] text-ed-ink-2"
              items={[count(selected.length, "source"), capitalise(difficulty)]}
            />
            <div className="my-5 grid gap-2 border-y py-4">
              {kinds.map((kind) => (
                <div className="flex justify-between text-ed-ink-2" key={kind}>
                  {labels[kind]} <span>{counts[kind]}</span>
                </div>
              ))}
              <p className="mt-1 flex justify-between font-semibold">
                Total questions <span>{total}</span>
              </p>
            </div>
          </MiniSheet>
        }
        action={
          <>
            <Button
              variant="primary"
              disabled={!!problem || !!creation}
              onClick={() => {
                if (
                  config.success &&
                  (provider.kind === "mock" || provider.kind === "openai-compatible")
                ) {
                  generated.current = undefined;
                  setCreation({
                    kind: "generate",
                    config: config.data,
                    course,
                    generator: provider.kind,
                  });
                }
              }}
            >
              Generate {count(total, "question")}
            </Button>
            <Button
              disabled={!courseValid || !!creation}
              onClick={() => {
                const draft = newQuiz(title.trim() || "Untitled quiz", course);
                draft.questions = [
                  {
                    ...newQuizQuestion("trueFalse"),
                    prompt: starterText.prompt,
                    explanation: starterText.explanation,
                  },
                ];
                setCreation({ kind: "blank", draft });
              }}
            >
              Start with a blank quiz
            </Button>
          </>
        }
        problem={
          problem && (
            <>
              {problem}{" "}
              {provider.kind === "failed" && (
                <button className="underline" onClick={retry}>
                  Retry
                </button>
              )}
            </>
          )
        }
      >
        {library.status === "error" && (
          <p role="alert">
            {library.error}{" "}
            <button className="underline" onClick={() => void library.reload()}>
              Retry
            </button>
          </p>
        )}
        <SourceField details={details} />
        <Details kind="Quiz" details={details} disabled={!!creation}>
          <TextField
            label="Topic focus"
            placeholder="Optional"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
          />
        </Details>
        <section className="border-t border-ed-line pt-5">
          <h2 className="mb-3 text-xl font-semibold">Question types</h2>
          {kinds.map((kind) => (
            <div key={kind} className="flex min-h-14 items-center justify-between gap-2">
              <span>{labels[kind]}</span>
              <Stepper label={labels[kind]} value={counts[kind]} onChange={setCounts[kind]} />
            </div>
          ))}
        </section>
        <section className="grid gap-5 border-t border-ed-line pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="font-medium">Difficulty</span>
            <SegmentedControl
              label="Difficulty"
              value={difficulty}
              onChange={setDifficulty}
              options={["mixed" as const, ...DifficultyLevelSchema.options].map((value) => ({
                value,
                label: capitalise(value),
              }))}
            />
          </div>
          <fieldset>
            <legend className="font-medium">Cognitive levels</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {CognitiveLevelSchema.options.map((level) => (
                <Checkbox
                  key={level}
                  label={capitalise(level)}
                  checked={levels.includes(level)}
                  onChange={(event) =>
                    setLevels(
                      (event.target.checked
                        ? [...levels, level]
                        : levels.filter((item) => item !== level)
                      ).join(","),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <TextField
              label="Default marks per question"
              inputMode="decimal"
              value={marks}
              onChange={(event) => {
                if (ownShortMarks === undefined && suggestShortMarks) setShortMarks("suggested");
                setMarks(event.target.value);
              }}
            />
            {shortAnswer > 0 && (
              <TextField
                label="Marks per short answer"
                hint="Use 2 or more marks for a question with several parts."
                inputMode="decimal"
                value={shortMarks}
                onChange={(event) => setShortMarks(event.target.value)}
              />
            )}
          </div>
        </section>
      </Composer>
      {uncertain && (
        <Dialog
          open
          title="Check for a saved quiz"
          onClose={() => setUncertain(undefined)}
          footer={
            <>
              <Button onClick={() => setUncertain(undefined)}>Cancel</Button>
              <Button
                onClick={() => {
                  setCreation(uncertain);
                  setUncertain(undefined);
                }}
              >
                Generate again
              </Button>
            </>
          }
        >
          <p role="alert">
            Your quiz may already be saved. Check{" "}
            <Link
              to={hub}
              className="font-medium text-ed-accent underline"
              onClick={() => void library.reload()}
            >
              Quizzes
            </Link>{" "}
            before generating again to avoid a duplicate.
          </p>
        </Dialog>
      )}
      {creation && (
        <GenerationProgress
          returnFocus={trigger}
          title="Creating quiz"
          delay={creation.kind === "blank"}
          steps={
            creation.kind === "generate"
              ? [
                  { id: "quiz", label: "Generating " + count(total, "question"), state: "active" },
                  ...(creation.course
                    ? [{ id: "save", label: "Save quiz details", state: "next" as const }]
                    : []),
                ]
              : undefined
          }
          sources={creation.kind === "generate" ? selected.map(sourceTitle) : undefined}
          preview={
            creation.kind === "generate" && (
              <GenerationPreview
                title={title}
                rows={kinds
                  .filter((kind) => counts[kind])
                  .map((kind) => labels[kind] + " · " + counts[kind])}
              />
            )
          }
          run={(signal, { saving }) => run(signal, creation, saving)}
          onCancel={() => setCreation(undefined)}
          onComplete={(id) => go(hub + "/" + id, { replace: true, state })}
        />
      )}
    </fieldset>
  );
}
