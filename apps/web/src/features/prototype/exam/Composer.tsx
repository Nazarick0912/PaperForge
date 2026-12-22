import { useEntryState } from "../ui/entry";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { addDoc, questionMarks, useWorkspace } from "../store";
import { count } from "../documents";
import type { Source } from "../types";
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
import { pool } from "./bank";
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

function suggestedPlan(sources: Source[], balance: Balance) {
  const original = preset(standard);
  if (!sources.length) return original;
  let rows = original;
  while (rows.length) {
    if (planExam(sources, rows, balance)) return rows;
    const last = rows.length - 1;
    rows = rows
      .map((row, i) => (i === last ? { ...row, count: row.count - 1 } : row))
      .filter((row) => row.count > 0);
  }
  for (const each of new Set(sources.flatMap(pool).map(({ q }) => questionMarks(q)))) {
    const single = [{ ...original[0]!, count: 1, each }];
    if (planExam(sources, single, balance)) return single;
  }
  return original;
}

export function ExamComposer() {
  const [pastId, setPast] = useEntryState("pastId", "");
  const { sources } = useWorkspace();
  const past = sources.find((s) => s.id === pastId);
  const details = useSourceDetails("exam", past);
  const { selected, setIds, courseCode, title } = details;
  const navigate = useNavigate();
  const [duration, setDuration] = useEntryState("duration", 120);
  const [editedTarget, setTarget] = useEntryState<number | undefined>("editedTarget", undefined);
  const [balance, setBalance] = useEntryState<Balance>("balance", "Balanced");
  const [name, setName] = useEntryState("structure", standard);
  const [editedRows, setRows] = useEntryState<PlanRow[] | undefined>("editedRows", undefined);
  const [busy, setBusy] = useState(false);
  const defaultRows = useMemo(() => suggestedPlan(selected, balance), [selected, balance]);
  const rows = editedRows ?? defaultRows;
  const target = editedTarget ?? sumPlan(defaultRows);
  function choosePreset(value: string, source = past) {
    setName(value);
    if (value === standard) {
      setRows(undefined);
      setTarget(undefined);
      setDuration(120);
      return;
    }
    const plan = preset(value, source);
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
        preview={<Outline title={title} course={courseCode} duration={duration} rows={rows} />}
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
                <Button compact onClick={() => choosePreset(standard)}>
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
        <SourceField selected={selected} onChange={setIds}>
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
        </SourceField>
        <Details kind="Exam" details={details}>
          <div className="grid grid-cols-2 gap-4">
            <NumberField label="Duration (minutes)" value={duration} onChange={setDuration} />
            <NumberField label="Total marks" value={target} onChange={setTarget} />
          </div>
        </Details>
        <section className="space-y-4 border-t border-ed-line pt-5">
          <h2 className="text-xl font-semibold">Sections</h2>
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
