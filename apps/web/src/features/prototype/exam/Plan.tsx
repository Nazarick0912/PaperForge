import { AddSection, nextSectionTitle } from "./Sections";
import { duration } from "./words";
import type { CoverDetails } from "./defaults";
import { count as describeCount } from "../documents";
import type { SetStateAction } from "react";
import { Trash2 } from "lucide-react";
import { toast, Button, IconButton, Metadata, Select, TextField } from "../ui";
import type { Source } from "../types";
import { evenOut, mismatch, questionCount, rowTotal, sumPlan, type PlanRow } from "./generation";

export function NumberField({
  label,
  value,
  onChange,
  max = 999,
  hideLabel = false,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  max?: number;
  hideLabel?: boolean;
}) {
  return (
    <TextField
      type="number"
      aria-label={label}
      label={hideLabel ? undefined : label}
      min={1}
      max={max}
      value={value || ""}
      onChange={(e) => onChange(Math.min(max, Math.max(0, Math.floor(Number(e.target.value)))))}
    />
  );
}

export function Plan({
  rows,
  change,
  name,
  select,
  past,
  target,
  setTarget,
}: {
  rows: PlanRow[];
  change: (rows: SetStateAction<PlanRow[]>) => void;
  name: string;
  select: (name: string) => void;
  past?: Source;
  target: number;
  setTarget: (n: number) => void;
}) {
  const total = sumPlan(rows);
  const count = questionCount(rows);
  const canDivide = target >= count && rows.every((r) => r.count > 0 && r.each > 0);
  const update = (i: number, patch: Partial<PlanRow>) =>
    change(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <>
      <Select label="Structure" value={name} onChange={(e) => select(e.target.value)}>
        <option>Short answers + long questions</option>
        <option disabled={!past}>Match past paper</option>
        <option>Problem solving</option>
        {name === "Custom" && <option>Custom</option>}
      </Select>
      <div>
        <div className="hidden grid-cols-[1fr_86px_88px_60px_36px] gap-3 text-[13px] text-ed-ink-2 sm:grid">
          <span>Section</span>
          <span>Questions</span>
          <span>Marks each</span>
          <span className="text-right">Total</span>
        </div>
        {rows.map((r, i) => (
          <div
            key={i}
            className="grid grid-cols-[1fr_1fr_56px_44px] items-center gap-2 border-b border-ed-line py-3 sm:grid-cols-[1fr_86px_88px_60px_36px] sm:gap-3 sm:border-0 sm:py-1.5"
          >
            <div className="col-span-3 sm:col-span-1">
              <TextField
                aria-label={"Section " + (i + 1) + " name"}
                placeholder="Section name"
                value={r.title}
                onChange={(e) => update(i, { title: e.target.value })}
              />
              <span className="text-xs text-ed-ink-3">
                {r.kind === "objective" ? "Objective" : "Structured"}
              </span>
            </div>
            <div className="col-start-4 row-start-1 sm:col-start-5">
              <IconButton
                label={"Remove section " + (i + 1)}
                disabled={rows.length === 1}
                onClick={() => {
                  change(rows.filter((_, j) => j !== i));
                  toast("Section removed", () =>
                    change((current) =>
                      current.includes(r)
                        ? current
                        : [...current.slice(0, i), r, ...current.slice(i)],
                    ),
                  );
                }}
              >
                <Trash2 />
              </IconButton>
            </div>
            <div>
              <p className="mb-1 text-xs text-ed-ink-2 sm:hidden">Questions</p>
              <NumberField
                hideLabel
                label={"Questions in section " + (i + 1)}
                max={24}
                value={r.count}
                onChange={(count) => update(i, { count, extra: 0 })}
              />
            </div>
            <div>
              <p className="mb-1 text-xs text-ed-ink-2 sm:hidden">Marks each</p>
              <NumberField
                hideLabel
                label={"Marks each in section " + (i + 1)}
                value={r.each}
                onChange={(each) => update(i, { each, extra: 0 })}
              />
            </div>
            <div className="text-right font-medium">
              <p className="mb-1 text-xs text-ed-ink-2 sm:hidden">Total</p>
              {rowTotal(r)}
            </div>
            {!!r.extra && (
              <p className="col-span-full text-[13px] text-ed-ink-2">
                {r.extra === 1
                  ? "The first question gets"
                  : "The first " + r.extra + " questions get"}{" "}
                {r.each + 1} marks.
              </p>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AddSection
          add={(kind) => {
            change([
              ...rows,
              {
                title: nextSectionTitle(rows),
                kind,
                each: kind === "objective" ? 1 : 10,
                count: 1,
                extra: 0,
              },
            ]);
            requestAnimationFrame(() => {
              const field = document.querySelector<HTMLInputElement>(
                '[aria-label="Section ' + (rows.length + 1) + ' name"]',
              );
              field?.focus();
              field?.select();
            });
          }}
          disabled={rows.length >= 10}
        />
        <span className="font-medium" aria-live="polite">
          <Metadata
            items={[
              `${count} ${count === 1 ? "question" : "questions"}`,
              `${total} of ${target} marks`,
            ]}
          />
        </span>
      </div>
      {total !== target && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-ed-control bg-ed-warn-soft px-3 py-2">
          <span className="text-ed-warn">{mismatch(total, target)}</span>
          {canDivide ? (
            <Button compact onClick={() => change(evenOut(rows, target))}>
              Even out marks
            </Button>
          ) : (
            total > 0 &&
            total <= 999 && (
              <Button compact onClick={() => setTarget(total)}>
                Use {total} marks
              </Button>
            )
          )}
        </div>
      )}
    </>
  );
}

export function Outline({ cover, rows }: { cover: CoverDetails; rows: PlanRow[] }) {
  return (
    <div className="rounded-ed-panel bg-ed-desk p-4 lg:p-6">
      <div className="mx-auto min-h-80 max-w-80 rounded-ed-paper bg-ed-surface p-5 font-ed-paper wrap-anywhere shadow-ed-paper">
        <div className="border-t pt-4 text-center">
          <b className="text-xs tracking-wider uppercase">{cover.institution}</b>
          <p className="mt-3">{cover.heading}</p>
          <p>{cover.session}</p>
          <p className="mt-2">{cover.sitting}</p>
          <p className="mt-4 font-bold">
            {[cover.courseCode, cover.courseTitle].filter(Boolean).join(" – ")}
          </p>
          {cover.format.bilingual && cover.courseTitleMalay && <p>({cover.courseTitleMalay})</p>}
          <b>{cover.assessment}</b>
        </div>
        <div className="my-5 flex flex-wrap justify-between border-b pb-2 text-[13px]">
          <span>
            {duration(cover.durationMinutes)}
            {cover.format.bilingual && (
              <span className="block">(Masa : {duration(cover.durationMinutes, true)})</span>
            )}
          </span>
          <span>{describeCount(sumPlan(rows), "mark")}</span>
        </div>
        {rows.map((r, i) => (
          <div className="mb-4" key={i}>
            <div className="flex justify-between gap-2 font-bold">
              <span>{r.title || "Section"}</span>
              <span className="shrink-0">{describeCount(rowTotal(r), "mark")}</span>
            </div>
            <div>
              {r.count} {r.kind === "objective" ? "objective" : "structured"}{" "}
              {r.count === 1 ? "question" : "questions"} × {r.each}{" "}
              {r.each === 1 ? "mark" : "marks"}
              {r.extra > 0 ? " + " + r.extra : ""}
            </div>
          </div>
        ))}
        <div className="mt-6 border-t pt-2 text-center text-[13px]">
          {questionCount(rows)} {questionCount(rows) === 1 ? "question" : "questions"}
        </div>
      </div>
    </div>
  );
}
