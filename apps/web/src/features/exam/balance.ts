import type { DifficultyLevel } from "@paperforge/shared";

/** Split exact hundredths into whole marks where possible. Later parts take any remainder. */
export function splitMarks(total: number, parts: number): number[] {
  const step = [100, 50, 25].find((s) => total % s === 0 && total / s >= parts) ?? 1;
  const units = total / step;
  const larger = parts - (units % parts);
  return Array.from(
    { length: parts },
    (_, i) => (Math.floor(units / parts) + +(i >= larger)) * step,
  );
}

const cycles = {
  shorter: ["easy", "medium"],
  average: ["medium", "easy", "hard"],
  longer: ["medium", "hard"],
} as const;
const order: DifficultyLevel[] = ["easy", "medium", "hard"];

/**
 * Spread difficulty over a whole paper, one list of levels per question.
 *
 * Only questions at or below the paper's average mark can be easy, and only those at or above it
 * can be hard. Fixed easy and hard questions also constrain those choices. Parts follow the
 * marks of their whole question and get harder as it goes on.
 */
export function balanceDifficulty(
  questions: readonly { marks: number; parts: number }[],
  paper: readonly { marks: number; difficulty?: DifficultyLevel | "balanced" }[] = questions,
): DifficultyLevel[][] {
  let total = 0;
  let longestEasy = -Infinity;
  let shortestHard = Infinity;
  for (const { marks, difficulty } of paper) {
    total += marks;
    if (difficulty === "easy") longestEasy = Math.max(longestEasy, marks);
    if (difficulty === "hard") shortestHard = Math.min(shortestHard, marks);
  }
  const used = { shorter: 0, average: 0, longer: 0 };
  return questions.map(({ marks, parts }) => {
    const gap = marks * paper.length - total;
    const band = gap < 0 ? "shorter" : gap > 0 ? "longer" : "average";
    const cycle = cycles[band];
    return Array.from({ length: Math.max(1, parts) }, () => {
      const level = cycle[used[band]++ % cycle.length]!;
      if (level === "hard" && marks < longestEasy) return "medium";
      if (level === "easy" && marks > shortestHard) return "medium";
      return level;
    }).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  });
}
