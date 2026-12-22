import type { Source } from "../types";
import type { Template } from "./defaults";
import { planExam, preset, type Balance, type PlanRow } from "./generation";
import { objectivePool } from "./objectives";
import { pool } from "./bank";
import { questionMarks } from "../store/marks";
export function suggestedPlan(sources: Source[], balance: Balance, template: Template): PlanRow[] {
  const final = template === "Final examination",
    mixed = template === "Mixed test";
  const choices: PlanRow = {
    kind: "objective",
    title: mixed ? "Section B" : "Section A",
    count: 8,
    each: 1,
    extra: 0,
  };
  if (!final && sources.length) choices.count = objectivePool(sources, 8).length;
  if (!final && !mixed) return [choices];
  const original = final
    ? preset("Match past paper", sources[0]).map((row) => ({ ...row, count: 4 }))
    : [{ ...preset("Problem solving")[0]!, count: 2, each: 10 }];
  const combine = (rows: PlanRow[]) => (mixed ? [...rows, choices] : rows);
  if (!sources.length) return combine(original);
  let rows = original;
  while (rows.length) {
    if (planExam(sources, combine(rows), balance)) return combine(rows);
    rows = rows
      .map((row, i) => (i === rows.length - 1 ? { ...row, count: row.count - 1 } : row))
      .filter((r) => r.count > 0);
  }
  for (const each of new Set(sources.flatMap(pool).map(({ q }) => questionMarks(q)))) {
    const plan = combine([{ ...original[0]!, count: 1, each }]);
    if (planExam(sources, plan, balance)) return plan;
  }
  return combine(original);
}
