import { describe, expect, it } from "vitest";
import type { DifficultyLevel } from "@paperforge/shared";
import { balanceDifficulty, splitMarks } from "./balance";

const order: DifficultyLevel[] = ["easy", "medium", "hard"];
const levels = (...marks: number[]) =>
  balanceDifficulty(marks.map((m) => ({ marks: m, parts: 1 }))).flat();
const repeat = (n: number, marks: number) => Array.from({ length: n }, () => marks);

describe("balanced difficulty", () => {
  it("keeps 20-mark questions off easy and 5-mark questions off hard across sections", () => {
    const result = levels(...repeat(8, 500), ...repeat(3, 2000));
    expect(result.slice(0, 8)).toEqual(repeat(4, 0).flatMap(() => ["easy", "medium"]));
    expect(result.slice(8)).toEqual(["medium", "hard", "medium"]);
  });

  it("applies the same rule to mixed marks in any order", () => {
    const sizes = [100, 250, 500, 750, 1000, 1500, 2000, 2500];
    // A fixed linear congruential sequence covers many papers without random failures.
    let seed = 57;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let run = 0; run < 300; run++) {
      const marks = Array.from({ length: 1 + next(12) }, () => sizes[next(sizes.length)]!);
      const result = levels(...marks);
      marks.forEach((longer, i) =>
        marks.forEach((shorter, j) => {
          if (longer > shorter)
            expect([result[i], result[j]], marks.join()).not.toEqual(["easy", "hard"]);
        }),
      );
      expect(levels(...marks)).toEqual(result);
    }
  });

  it("cycles every level when marks are equal, continuing across one-question sections", () => {
    expect(levels(1000, 1000, 1000, 1000)).toEqual(["medium", "easy", "hard", "medium"]);
    expect(levels(500, 2000)).toEqual(["easy", "medium"]);
    expect(levels(2000)).toEqual(["medium"]);
  });

  it("compares balanced questions with fixed ones elsewhere in the paper", () => {
    const [long] = balanceDifficulty(
      [{ marks: 2000, parts: 1 }],
      [{ marks: 500 }, { marks: 500 }, { marks: 2000 }],
    );
    expect(long).toEqual(["medium"]);
    const short = balanceDifficulty(
      repeat(3, 500).map((marks) => ({ marks, parts: 1 })),
      [{ marks: 500 }, { marks: 500 }, { marks: 500 }, { marks: 2000 }],
    );
    expect(short.flat()).not.toContain("hard");
  });

  it("rates parts by their whole question and never eases off within one", () => {
    const result = balanceDifficulty([
      ...repeat(8, 500).map((marks) => ({ marks, parts: 0 })),
      ...repeat(3, 2000).map((marks) => ({ marks, parts: 3 })),
    ]);
    expect(result.slice(0, 8).flat()).not.toContain("hard");
    expect(result.slice(8)).toEqual([
      ["medium", "medium", "hard"],
      ["medium", "hard", "hard"],
      ["medium", "medium", "hard"],
    ]);
    for (const parts of result)
      expect(parts.map((p) => order.indexOf(p))).toEqual(
        parts.map((p) => order.indexOf(p)).sort((a, b) => a - b),
      );
  });
});

describe("splitting marks", () => {
  it.each([
    [2000, 3, [600, 700, 700]],
    [1500, 3, [500, 500, 500]],
    [750, 3, [250, 250, 250]],
    [1025, 3, [325, 350, 350]],
    [3333, 4, [833, 833, 833, 834]],
    [200, 3, [50, 50, 100]],
    [3, 3, [1, 1, 1]],
  ])("splits %i hundredths into %i parts", (total, parts, expected) => {
    expect(splitMarks(total, parts)).toEqual(expected);
  });

  it("always adds up to the parent", () => {
    for (let total = 8; total <= 4000; total += 7)
      for (let parts = 2; parts <= 8; parts++) {
        const marks = splitMarks(total, parts);
        expect(marks.reduce((a, b) => a + b, 0)).toBe(total);
        expect(marks.every((m) => Number.isInteger(m) && m > 0)).toBe(true);
      }
  });
});
