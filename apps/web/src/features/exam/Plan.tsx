import { useEntryState, Button, IconButton, Select, TextField } from "../../components/studio";
import { count as describeCount } from "../../components/studio/documents";
import { countMarks, formatMarks, marksNoun } from "../../lib/workspace";
import {
  letters,
  parseMarkUnits,
  questionLabel,
  type CognitiveLevel,
  type DifficultyLevel,
  type ExamBlueprint,
  type AssessmentPresentationProfile,
} from "@paperforge/shared";
import { Plus, Trash2 } from "lucide-react";
import {
  COGNITIVE_LEVEL_OPTIONS as levels,
  DIFFICULTY_LEVEL_OPTIONS as difficulties,
} from "./blueprint-draft";
import { balanceDifficulty, splitMarks } from "./balance";

function Levels({
  name,
  level,
  difficulty,
  change,
  mix = false,
}: {
  name: string;
  level?: CognitiveLevel;
  difficulty?: DifficultyLevel | "balanced";
  change: (
    level: CognitiveLevel | undefined,
    difficulty: DifficultyLevel | "balanced" | undefined,
  ) => void;
  mix?: boolean;
}) {
  return (
    <>
      <Select
        label="Cognitive level"
        aria-label={name + " cognitive level"}
        value={level ?? ""}
        onChange={(e) => change(levels.find((x) => x.value === e.target.value)?.value, difficulty)}
      >
        <option value="">Any level</option>
        {levels.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </Select>
      <Select
        label="Difficulty"
        aria-label={name + " difficulty"}
        value={difficulty ?? ""}
        onChange={(e) =>
          change(
            level,
            e.target.value === "balanced"
              ? "balanced"
              : difficulties.find((x) => x.value === e.target.value)?.value,
          )
        }
      >
        <option value="">Any difficulty</option>
        {mix && <option value="balanced">Balanced</option>}
        {difficulties.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </Select>
    </>
  );
}
type Row = {
  title: string;
  count: number;
  each: string;
  extra: number;
  choose: number | null;
  level?: CognitiveLevel;
  difficulty?: DifficultyLevel | "balanced";
  // Older saved rows have no parts field and stay single questions.
  parts?: "auto" | string[];
};
const LONG_QUESTION_MARKS = 1500;
const MAX_PARTS = 8;
const splitEach = (r: Row, count: number) =>
  splitMarks(parseMarkUnits(r.each) ?? 0, count).map((marks) => formatMarks(marks));
const partsOf = (r: Row) =>
  r.parts === "auto"
    ? (parseMarkUnits(r.each) ?? 0) >= LONG_QUESTION_MARKS
      ? splitEach(r, 3)
      : []
    : (r.parts ?? []);
// `each` is always the sum of the parts, whichever of them was edited.
function withEach(r: Row, each: string): Row {
  const next = { ...r, each, extra: 0 };
  if (Array.isArray(r.parts) && r.parts.length && parseMarkUnits(each))
    next.parts = splitEach(next, r.parts.length);
  return next;
}
function withPart(r: Row, index: number, value: string): Row {
  const parts = partsOf(r).map((part, i) => (i === index ? value : part));
  const marks = parts.map(parseMarkUnits);
  const sum = marks.reduce<number>((n, m) => n + (m ?? 0), 0);
  return { ...r, parts, each: marks.every(Boolean) ? formatMarks(sum) : r.each };
}
function row(i: number, count = 1, each = "10"): Row {
  return {
    title: "Section " + letters(i),
    count,
    each,
    extra: 0,
    choose: null,
    difficulty: "balanced",
    parts: "auto",
  };
}
const presets: Record<string, Row[]> = {
  "Short answers + long questions": [row(0, 8, "5"), row(1, 3, "20")],
  "Problem solving": [row(0, 4, "15"), row(1, 2, "20")],
  "Short test": [row(0, 5, "4")],
};
export function nextSectionTitle(rows: { title: string }[]) {
  const used = new Set(rows.map((r) => r.title.trim().toLowerCase()));
  let index = rows.length;
  while (used.has("section " + letters(index).toLowerCase())) index++;
  return "Section " + letters(index);
}
const required = (r: Row) => r.choose ?? r.count;
const subtotal = (r: Row) => required(r) * (parseMarkUnits(r.each) ?? 0) + r.extra;
function readRows(raw: string): Row[] {
  try {
    const rows: Row[] = JSON.parse(raw);
    if (
      Array.isArray(rows) &&
      rows.length &&
      rows.every(
        (r) =>
          typeof r?.title === "string" &&
          typeof r.each === "string" &&
          Number.isInteger(r.count) &&
          Number.isInteger(r.extra) &&
          (r.parts === undefined ||
            r.parts === "auto" ||
            (Array.isArray(r.parts) && r.parts.every((part) => typeof part === "string"))) &&
          (r.choose === null || (Number.isInteger(r.choose) && r.choose > 0)),
      )
    )
      return rows;
  } catch {
    /* An unreadable entry falls back to the first template. */
  }
  return presets["Short answers + long questions"]!;
}
// Distribute exact hundredths. All alternatives in a choose section must stay equal.
function even(rows: Row[], target: number) {
  const count = rows.reduce((n, r) => n + required(r), 0);
  if (!count || count > 64 || target < count || rows.some((r) => required(r) < 1)) return;
  const each = Math.floor(target / count);
  const remainder = target % count;
  let options = new Map<number, number[]>([[0, []]]);
  for (const r of rows) {
    const next = new Map<number, number[]>();
    for (const [sum, extras] of options) {
      for (let i = 0; i <= required(r) && sum + i <= remainder; i += r.choose ?? 1)
        next.set(sum + i, [...extras, i]);
    }
    options = next;
  }
  const extras = options.get(remainder);
  if (!extras) return;
  return rows.map((r, i) => ({
    ...withEach(r, formatMarks(each + (extras[i] === required(r) ? 1 : 0))),
    extra: extras[i] === required(r) ? 0 : extras[i]!,
  }));
}
export function usePlan() {
  const [raw, store] = useEntryState("examRows", "");
  const [target, setTarget] = useEntryState("examTarget", "100");
  const [name, setName] = useEntryState("examTemplate", "Short answers + long questions");
  const rows = readRows(raw);
  const total = rows.reduce((n, r) => n + subtotal(r), 0);
  const count = rows.reduce((n, r) => n + r.count, 0);
  const leaves = rows.reduce((n, r) => n + r.count * Math.max(1, partsOf(r).length), 0);
  const goal = parseMarkUnits(target);
  const error = rows.some(
    (r) =>
      !r.title.trim() ||
      r.count < 1 ||
      !parseMarkUnits(r.each) ||
      !partsOf(r).every((part) => parseMarkUnits(part)),
  )
    ? "Complete each section. Use up to two decimal places for marks."
    : leaves > 64
      ? leaves > count
        ? "Choose at most 64 questions, counting each part."
        : "Choose at most 64 questions."
      : rows.some((r) => r.choose !== null && (r.choose < 1 || r.choose >= r.count))
        ? "Choose fewer questions than the section offers, or answer all."
        : !goal
          ? "Enter total marks."
          : total !== goal
            ? "Match the section marks to the total."
            : "";
  function change(next: Row[], template = "Custom") {
    store(JSON.stringify(next));
    setName(template);
  }
  return { rows, total, count, target, setTarget, name, change, error };
}
export function blueprint(
  title: string,
  rows: Row[],
  presentationProfile?: AssessmentPresentationProfile,
): ExamBlueprint {
  const questions = rows.flatMap((r) =>
    Array.from({ length: r.count }, (_, i) => ({
      difficulty: r.difficulty,
      marks: parseMarkUnits(r.each)! + (i < r.extra ? 1 : 0),
      parts: partsOf(r).length,
    })),
  );
  const spread = balanceDifficulty(
    questions.filter((q) => q.difficulty === "balanced"),
    questions,
  );
  return {
    id: crypto.randomUUID(),
    title,
    ...(presentationProfile ? { presentationProfile } : {}),
    structuralSourceReferences: [],
    sections: rows.map((r) => ({
      id: crypto.randomUUID(),
      title: r.title,
      answeringPolicy:
        r.choose === null ? { mode: "all" } : { mode: "choose", requiredCount: r.choose },
      items: Array.from({ length: r.count }, (_, i) => {
        const levels = r.difficulty === "balanced" ? spread.shift()! : [];
        const parts = partsOf(r);
        const marks = (parts.length ? parts : [r.each]).map((part) => parseMarkUnits(part)!);
        if (i < r.extra) marks[marks.length - 1]! += 1;
        const leaves = marks.map((marksHundredths, j) => ({
          id: crypto.randomUUID(),
          kind: "question" as const,
          marksHundredths,
          cognitiveLevel: r.level,
          difficulty: r.difficulty === "balanced" ? levels[j] : r.difficulty,
        }));
        return parts.length
          ? { id: crypto.randomUUID(), kind: "group" as const, children: leaves }
          : leaves[0]!;
      }),
    })),
  };
}
export function Plan({ plan }: { plan: ReturnType<typeof usePlan> }) {
  const { name, change, rows, total, count, target, setTarget } = plan;
  const balanced = even(rows, parseMarkUnits(target) ?? 0);
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
        <Select
          label="Structure"
          value={name}
          onChange={(e) => {
            const preset = presets[e.target.value]!;
            change(preset, e.target.value);
            setTarget(formatMarks(preset.reduce((n, r) => n + subtotal(r), 0)));
          }}
        >
          {Object.keys(presets).map((p) => (
            <option key={p}>{p}</option>
          ))}
          {name === "Custom" && <option disabled>Custom</option>}
        </Select>
        <TextField
          label="Total marks"
          inputMode="decimal"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
      </div>
      {rows.map((r, i) => {
        const label = "Section " + (i + 1);
        const parts = partsOf(r);
        function update(patch: Partial<Row>) {
          change(rows.map((item, j) => (i === j ? { ...item, ...patch } : item)));
        }
        return (
          <div className="grid gap-3 border-b border-ed-line pb-4" key={i}>
            <div className="grid grid-cols-[1fr_1fr_auto_auto] lg:grid-cols-[minmax(0,1fr)_86px_90px_auto_auto] gap-2 items-end">
              <div className="col-span-3 lg:col-span-1">
                <TextField
                  label="Section"
                  aria-label={label + " name"}
                  value={r.title}
                  onChange={(e) => update({ title: e.target.value })}
                />
              </div>
              <TextField
                label="Questions"
                aria-label={"Questions in section " + (i + 1)}
                type="number"
                min={1}
                value={r.count || ""}
                onChange={(e) => update({ count: Math.trunc(+e.target.value), extra: 0 })}
              />
              <TextField
                label="Marks each"
                aria-label={"Marks each in section " + (i + 1)}
                inputMode="decimal"
                value={r.each}
                onChange={(e) => update(withEach(r, e.target.value))}
              />
              <p className="self-center text-right text-sm">
                Total
                <br />
                <b>{formatMarks(subtotal(r))}</b>
              </p>
              <IconButton
                className="row-start-1 col-start-4 lg:col-start-5"
                label={"Remove section " + (i + 1)}
                disabled={rows.length === 1}
                onClick={() => change(rows.filter((_, j) => i !== j))}
              >
                <Trash2 />
              </IconButton>
            </div>
            {r.extra > 0 && (
              <p className="text-sm">
                {r.extra === 1
                  ? "The first question receives an extra 0.01 mark."
                  : `The first ${r.extra} receive an extra 0.01 mark each.`}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Levels
                mix
                name={label}
                level={r.level}
                difficulty={r.difficulty}
                change={(level, difficulty) => update({ level, difficulty })}
              />
              <Select
                label="Answering rule"
                aria-label={label + " answering rule"}
                value={r.choose ?? ""}
                onChange={(e) => update({ choose: Number(e.target.value) || null, extra: 0 })}
              >
                <option value="">Answer all</option>
                {Array.from({ length: Math.min(64, r.count - 1) }, (_, n) => (
                  <option key={n} value={n + 1}>
                    Answer any {n + 1}
                  </option>
                ))}
                {r.choose !== null && r.choose >= r.count && (
                  <option value={r.choose}>Choose again</option>
                )}
              </Select>
              <Select
                label="Parts"
                aria-label={label + " parts"}
                value={parts.length}
                onChange={(e) => {
                  const count = Number(e.target.value);
                  update({ parts: count ? splitEach(r, count) : [] });
                }}
              >
                <option value={0}>Single question</option>
                {Array.from({ length: MAX_PARTS - 1 }, (_, n) => (
                  <option key={n} value={n + 2}>
                    {n + 2} parts
                  </option>
                ))}
              </Select>
            </div>
            {parts.length > 0 && (
              <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <legend className="mb-1 text-sm font-medium">Marks for each part</legend>
                {parts.map((part, j) => (
                  <label key={j} className="flex items-center gap-1.5 text-sm">
                    {questionLabel(j, 1)}
                    <input
                      className="ed-input w-16"
                      aria-label={label + " part " + questionLabel(j, 1) + " marks"}
                      inputMode="decimal"
                      value={part}
                      onChange={(e) => update(withPart(r, j, e.target.value))}
                    />
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          disabled={rows.length >= 64}
          onClick={() => change([...rows, { ...row(rows.length), title: nextSectionTitle(rows) }])}
        >
          <Plus />
          Add section
        </Button>
        <span aria-live="polite">
          {describeCount(count, "question")} · {formatMarks(total)} of {target || 0}{" "}
          {marksNoun(parseMarkUnits(target))}
        </span>
      </div>
      {total !== parseMarkUnits(target) && (
        <div className="flex flex-wrap items-center gap-2 rounded-ed-control bg-ed-warn-soft p-3">
          {balanced && (
            <Button compact onClick={() => change(balanced)}>
              Even out marks
            </Button>
          )}
          {total > 0 && (
            <Button compact onClick={() => setTarget(formatMarks(total))}>
              Use {countMarks(total)}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
export function PlanPreview({ rows, total }: ReturnType<typeof usePlan>) {
  return (
    <>
      {rows.map((r, i) => (
        <div key={i} className="my-4 border-t pt-2">
          <div className="flex justify-between gap-2 font-bold">
            <span>{r.title}</span>
            <span className="shrink-0">{countMarks(subtotal(r))}</span>
          </div>
          {r.count} × {r.each} {marksNoun(parseMarkUnits(r.each))}{" "}
          {r.choose !== null && " · Answer " + r.choose}
          {partsOf(r).length > 0 && (
            <div className="text-ed-ink-2">
              {partsOf(r)
                .map((part, j) => questionLabel(j, 1) + " " + part)
                .join(" · ")}
            </div>
          )}
        </div>
      ))}
      <p className="border-t pt-3 text-center">{countMarks(total)}</p>
    </>
  );
}
