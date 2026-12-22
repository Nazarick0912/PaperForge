import { useEntryState } from "../ui/entry";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { addDoc, useWorkspace } from "../store";
import { count } from "../documents";

import {
  Composer,
  SourceField,
  Details,
  Metadata,
  useSourceDetails,
  Button,
  GenerationProgress,
  SegmentedControl,
  Select,
} from "../ui";
import {
  generateExam,
  planExam,
  mismatch,
  preset,
  questionCount,
  sumPlan,
  type Balance,
  type PlanRow,
} from "./generation";
import { FormatFields, summary } from "./FormatPanel";
import { defaults, templates, type CoverDetails, type Template } from "./defaults";
import { suggestedPlan } from "./templates";
import { NumberField, Outline, Plan } from "./Plan";

const difficulty: Balance[] = ["More easy", "Balanced", "More hard"];
const steps = [
  "Reading selected sources",
  "Planning questions by section",
  "Writing questions",
  "Allocating marks",
  "Checking the marking scheme",
];
const standard = "Short answers + long questions";

export function ExamComposer() {
  const [pastId, setPast] = useEntryState("pastId", "");
  const { sources } = useWorkspace();
  const past = sources.find((s) => s.id === pastId);
  const details = useSourceDetails("exam", past);
  const { selected, setIds, courseCode, title } = details;
  const navigate = useNavigate();
  const [template, setTemplate] = useEntryState<Template>("examTemplate", "Final examination");
  const [changes, setChanges] = useEntryState<Partial<CoverDetails>>("examCover", {});
  const [duration, setDuration] = useEntryState("duration", 180);
  const cover = {
    ...defaults(template, courseCode),
    ...changes,
    courseCode: courseCode.trim(),
    durationMinutes: duration,
  };
  function chooseTemplate(value: Template) {
    setTemplate(value);
    setChanges((current) => {
      const details = { ...current };
      delete details.heading;
      delete details.assessment;
      delete details.format;
      return details;
    });
    setDuration(defaults(value, courseCode).durationMinutes);
    setTarget(undefined);
    setRows(undefined);
    setName("Custom");
    setPast("");
  }
  const [editedTarget, setTarget] = useEntryState<number | undefined>("editedTarget", undefined);
  const [balance, setBalance] = useEntryState<Balance>("balance", "Balanced");
  const [name, setName] = useEntryState("structure", "Custom");
  const [editedRows, setRows] = useEntryState<PlanRow[] | undefined>("editedRows", undefined);
  const [busy, setBusy] = useState(false);
  const defaultRows = useMemo(
    () => suggestedPlan(selected, balance, template),
    [selected, balance, template],
  );
  const rows = editedRows ?? defaultRows;
  const target = editedTarget ?? sumPlan(defaultRows);
  function choosePreset(value: string, source = past) {
    setName(value);
    const structured = preset(value, source);
    const plan = [
      ...structured,
      ...rows
        .filter((r) => r.kind === "objective")
        .map((row, i) => ({
          ...row,
          title: "Section " + String.fromCharCode(65 + structured.length + i),
        })),
    ];
    setRows(plan);
    setTarget(sumPlan(plan));
    setDuration(sumPlan(plan) === 100 ? 180 : 120);
  }
  const total = sumPlan(rows);
  const error = !selected.length
    ? "Choose at least one source."
    : !courseCode.trim()
      ? "Enter a course code."
      : !title.trim()
        ? "Enter an exam title."
        : !duration || !target
          ? "Enter a duration and total marks."
          : rows.some((r) => !r.title.trim() || !r.each || !r.count)
            ? "Complete each section."
            : mismatch(total, target);
  const unsupported = useMemo(
    () => !error && !planExam(selected, rows, balance),
    [error, selected, rows, balance],
  );
  function generate() {
    const doc = generateExam({
      cover,
      title,
      courseCode: courseCode.trim(),
      durationMinutes: duration,
      targetMarks: target,
      balance,
      rows,
      sources: selected,
      past,
    });
    addDoc(doc);
    navigate("/prototype/exams/" + doc.id, { replace: true });
  }
  return (
    <>
      <Composer
        title="New exam"
        backLabel="exams"
        back={() => navigate("/prototype/exams")}
        preview={<Outline cover={cover} rows={rows} />}
        action={
          <Button variant="primary" disabled={!!error || unsupported} onClick={() => setBusy(true)}>
            Generate {count(questionCount(rows), "question")}
          </Button>
        }
        problem={
          unsupported ? (
            <div className="grid gap-2">
              <span>
                The selected material needs a different mix of questions and marks. Adjust the plan
                or add sources.
              </span>
              {planExam(selected, defaultRows, balance) && (
                <Button
                  compact
                  onClick={() => {
                    setRows(undefined);
                    setTarget(undefined);
                    setName("Custom");
                  }}
                >
                  <Metadata
                    items={[
                      `Use ${questionCount(defaultRows)} ${questionCount(defaultRows) === 1 ? "question" : "questions"}`,
                      `${sumPlan(defaultRows)} marks`,
                    ]}
                  />
                </Button>
              )}
            </div>
          ) : (
            error
          )
        }
      >
        <SourceField selected={selected} onChange={setIds} />
        <fieldset className="border-t border-ed-line pt-4">
          <legend className="float-left mb-2 w-full text-xl font-semibold">Paper template</legend>
          {(Object.keys(templates) as Template[]).map((value) => (
            <label key={value} className="flex w-full cursor-pointer items-start gap-3 py-2">
              <input
                className="mt-1 size-4 shrink-0"
                type="radio"
                name="exam-template"
                aria-label={value}
                checked={value === template}
                onChange={() => chooseTemplate(value)}
              />
              <span>
                <span className="block font-medium">{value}</span>
                <span className="text-[13px] text-ed-ink-2">{templates[value]}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <Details kind="Exam" details={details}>
          <div className="grid grid-cols-2 gap-4">
            <NumberField label="Duration (minutes)" value={duration} onChange={setDuration} />
            <NumberField label="Total marks" value={target} onChange={setTarget} />
          </div>
        </Details>
        <details className="border-t border-ed-line pt-4">
          <summary className="cursor-pointer font-medium">
            Paper format{" "}
            <span className="ml-2 text-[13px] font-normal text-ed-ink-2">
              {summary(cover.format)}
            </span>
          </summary>
          <div className="mt-5">
            <FormatFields
              composer
              value={cover}
              patch={({ courseCode, durationMinutes, ...rest }) => {
                if (courseCode !== undefined) details.setCourse(courseCode);
                if (durationMinutes !== undefined) setDuration(durationMinutes);
                setChanges((prev) => ({ ...prev, ...rest }));
              }}
            />
          </div>
        </details>
        <section className="space-y-4 border-t border-ed-line pt-5">
          <h2 className="text-xl font-semibold">Sections</h2>
          <Select
            label="Past paper for structure (optional)"
            value={pastId}
            onChange={(e) => {
              setPast(e.target.value);
              if (e.target.value)
                choosePreset(
                  "Match past paper",
                  sources.find((s) => s.id === e.target.value),
                );
              else if (name === "Match past paper") choosePreset(standard);
            }}
          >
            <option value="">No past paper</option>
            {sources
              .filter((s) => s.kind === "Past paper" && s.status !== "processing")
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
          </Select>
          <Plan
            rows={rows}
            change={(next) => {
              setTarget(target);
              setRows((current) => (typeof next === "function" ? next(current ?? rows) : next));
              setName("Custom");
            }}
            name={name}
            select={choosePreset}
            past={past}
            target={target}
            setTarget={setTarget}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ed-line pt-4">
            <span className="font-medium">Difficulty balance</span>
            <SegmentedControl
              label="Difficulty balance"
              value={balance}
              options={difficulty.map((value) => ({
                value,
                label: value === "More easy" ? "Easier" : value === "More hard" ? "Harder" : value,
              }))}
              onChange={setBalance}
            />
          </div>
        </section>
      </Composer>{" "}
      {busy && (
        <GenerationProgress
          title="Creating your exam"
          steps={steps}
          onCancel={() => setBusy(false)}
          onComplete={generate}
        />
      )}
    </>
  );
}
