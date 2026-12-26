import type { SlideChart, SlideTable } from "@paperforge/shared";
import { expect, it } from "vitest";
import { checkChart } from "../src/modules/slides/chart-grounding.js";
import { readProbabilities } from "../src/modules/slides/probability.js";
import { slideEvidence } from "../src/modules/slides/slide-evidence.js";
import { relationshipsSupported } from "../src/modules/slides/visual-grounding.js";
import {
  equationItem,
  structuredSource,
  tableItem,
  textItem,
} from "./helpers/structured-slide-source.js";

const passages = (text: string) => [
  {
    ordinal: 0,
    source: 1,
    sectionIndex: 0,
    section: "s",
    origin: "native" as const,
    text,
    references: [],
  },
];
const words = ["alpha", "beta", "gamma", "delta"];
const chain = [0.1, 0.01, 0.001, 0.0001];
const formulas = [
  "P(alpha) = 0.1",
  "P(beta | alpha) = 0.01",
  "P(gamma | beta) = 0.001",
  "P(delta | gamma) = 0.0001",
];
const plot = (
  categories: string[],
  series: Record<string, number[]>,
  labels: Partial<SlideChart> = {},
): SlideChart => ({
  kind: "chart",
  chartType: "bar",
  categories,
  series: Object.entries(series).map(([name, values]) => ({ name, values })),
  ...labels,
});
const problem = (chart: SlideChart, text: string) =>
  checkChart(chart, passages(text), [], []).problem;

/** The evidence and passage text of a stored source, as generation and refining see them. */
function stored(...items: Parameters<typeof structuredSource>) {
  const { document, references, sources } = structuredSource(...items);
  const evidence = slideEvidence(references, sources, true);
  const cited = passages(document.segments.map(({ text }) => text).join("\n"));
  return {
    check: (chart: SlideChart) => checkChart(chart, cited, evidence, []),
    table: (table: Omit<SlideTable, "kind">) =>
      relationshipsSupported({ kind: "table", ...table }, cited, evidence, []),
  };
}

it.each([
  ["prose", `The probabilities fall. ${formulas.join(", ")}.`],
  ["lines", formulas.join("\n")],
  ["tight spacing", formulas.join("; ").replace(/ (?=[|=])|(?<=[|=]) /gu, "")],
  [
    "LaTeX",
    formulas
      .map((f) => `$${f.replace("|", "\\mid").replace(/[a-z]{4,}/gu, "\\text{$&}")}$`)
      .join("\n"),
  ],
  ["chained steps", "P(alpha) = 100/1000 = 0.1. " + formulas.slice(1).join(". ") + "."],
  [
    "named variables",
    formulas.join("\n").replace("P(beta | alpha)", 'P(w2 = "beta" | w1 = "alpha")'),
  ],
  [
    "words",
    "P(alpha) = 0.1. The probability of beta given alpha is 0.01. " + formulas.slice(2).join(". "),
  ],
])("binds each conditional probability to its outcome in %s", (_name, text) => {
  const chart = (values: number[]) => plot(words, { Probability: values });
  expect(problem(chart(chain), text)).toBeUndefined();
  expect(problem(chart([0.1, 0.001, 0.01, 0.0001]), text)).toBe("numbers");
  // Each value moved to the condition of its formula.
  expect(problem(plot(words.slice(0, 3), { Probability: chain.slice(1) }), text)).toBe("numbers");
  expect(problem(chart([0.1, 0.02, 0.001, 0.0001]), text)).toBe("numbers");
});

it("keeps conditions, measures and other formulas apart", () => {
  const text = formulas.join(". ") + ".";
  const conditions = ["P(beta | alpha)", "P(gamma | beta)"];
  const cases: [boolean, SlideChart, string][] = [
    [true, plot(conditions, { Probability: [0.01, 0.001] }), text],
    [true, plot(["beta given alpha", "gamma|beta"], { Probability: [0.01, 0.001] }), text],
    [false, plot(conditions, { Probability: [0.001, 0.01] }), text],
    [false, plot(["P(alpha | beta)", conditions[1]!], { Probability: [0.01, 0.001] }), text],
    [false, plot(["P(beta)", "P(gamma)"], { Probability: [0.01, 0.001] }), text],
    [false, plot(words, { "Joint probability": chain }), text + " joint"],
    [false, plot(words, { "Log probability": chain }), text + " log"],
    [false, plot(words, { Cost: chain }), text + " Cost"],
    [false, plot([...words.slice(0, 3), "omega"], { Probability: chain }), text],
    [false, plot(["alpha", "alpha"], { Probability: [0.1, 0.1] }), text],
    [false, plot(words, { Probability: chain }, { yLabel: "Probability (%)" }), text + " %"],
    // One name can hold two facts. The series says which one it plots.
    ...[text + " P(beta) = 0.2. P(gamma) = 0.3."].flatMap(
      (both): [boolean, SlideChart, string][] => [
        [true, plot(words.slice(0, 3), { Probability: [0.1, 0.2, 0.3] }), both],
        [false, plot(words.slice(0, 3), { Probability: [0.1, 0.01, 0.001] }), both],
        [true, plot(words.slice(1, 3), { "Conditional probability": [0.01, 0.001] }), both],
        [false, plot(words.slice(1, 3), { "Conditional probability": [0.2, 0.3] }), both],
      ],
    ),
    [false, plot(words, { Probability: chain }), text + " P(beta | gamma) = 0.5."],
  ];
  const table =
    "P(beta | alpha) = 0.3. P(gamma | alpha) = 0.7. P(beta | delta) = 0.4. P(gamma | delta) = 0.6.";
  const by = (alpha: number[], delta: number[]) =>
    plot(["beta", "gamma"], { "Given alpha": alpha, "Given delta": delta });
  cases.push(
    [true, by([0.3, 0.7], [0.4, 0.6]), table],
    [false, by([0.4, 0.6], [0.3, 0.7]), table],
    [true, plot(["alpha", "delta"], { beta: [0.3, 0.4], gamma: [0.7, 0.6] }), table],
    [false, plot(["alpha", "delta"], { beta: [0.7, 0.4], gamma: [0.3, 0.6] }), table],
    [false, plot(["beta", "gamma"], { Probability: [0.3, 0.7] }), table],
    [true, plot(["beta", "gamma"], { "Probability given alpha": [0.3, 0.7] }), table],
    [false, plot(["beta", "gamma"], { "Probability given alpha": [0.4, 0.6] }), table],
  );
  expect(cases.filter(([ok, c, t]) => !problem(c, t) !== ok)).toEqual([]);
});

it("reads only complete statements", () => {
  for (const text of [
    "1 - P(alpha) = 0.9",
    "0.5 × P(beta | alpha) = 0.005",
    "P(alpha) P(beta | alpha) = 0.001",
    "log P(alpha) = 0.3",
    "P(beta | alpha) = 0.1 × 0.2",
    "P(beta | alpha) = 0.01–0.02",
    "P(beta | alpha) = 0.1 = 0.2",
    "It is not true that P(beta | alpha) = 0.01",
    "P(alpha) = 0.1 P(beta | alpha) = 0.01",
    "P(beta | alpha) > 0.01",
    "P(beta | alpha) = 12",
  ])
    expect(readProbabilities(text).stated, text).toEqual([]);
  expect(readProbabilities("P(beta | alpha) ≈ 0.01").stated[0]!.value).toBe("≈0.01");
  expect(readProbabilities("P(alpha, beta) = P(alpha) × P(beta | alpha) = 0.001").stated).toEqual([
    { outcome: "alpha, beta", value: "0.001" },
  ]);
});

it("plots conditional probabilities that the source stores as equations", () => {
  const display = stored(...formulas.map((displayText) => equationItem({ displayText })));
  const latex = stored(
    ...formulas.map((f) =>
      equationItem({
        latex: {
          source: f.replace("|", "\\mid").replace(/[a-z]{4,}/gu, "\\text{$&}"),
          derivation: "normalized",
        },
      }),
    ),
  );
  for (const source of [display, latex]) {
    const { readings } = source.check(plot(words, { Probability: chain }));
    // The source's own spelling, down to the last zero.
    expect(readings?.[0]?.map((r) => r.text)).toEqual(["0.1", "0.01", "0.001", "0.0001"]);
    expect(source.check(plot(words, { Probability: [0.1, 0.001, 0.01, 0.0001] })).problem).toBe(
      "numbers",
    );
    const rows = (values: string[]) => ({
      header: ["", "Probability"],
      rows: words.map((word, i) => [word, values[i]!]),
    });
    expect(source.table(rows(["0.1", "0.01", "0.001", "0.0001"]))).toBe(true);
    expect(source.table(rows(["0.01", "0.001", "0.0001", "0.1"]))).toBe(false);
  }
  const doubtful = stored(
    ...formulas.map((displayText) => equationItem({ displayText, isApproximate: true })),
  );
  const chart = plot(words, { Probability: chain });
  expect(doubtful.check(chart).problem).toBe("numbers");
  chart.series[0]!.approximate = true;
  expect(doubtful.check(chart).problem).toBeUndefined();
  // Two spellings of one equation that disagree support neither value.
  const torn = stored(
    ...formulas.map((displayText) =>
      equationItem({
        displayText,
        latex: { source: "P(beta | alpha) = 0.02", derivation: "inferred" },
      }),
    ),
  );
  expect(torn.check(plot(words, { Probability: chain })).problem).toBe("numbers");
});

/** Edit distances from plan (rows, from the bottom up) to plant (columns). */
const distances = [
  ["n", "4", "3", "2", "1", "0", "1"],
  ["a", "3", "2", "1", "0", "1", "2"],
  ["l", "2", "1", "0", "1", "2", "3"],
  ["p", "1", "0", "1", "2", "3", "4"],
  ["#", "0", "1", "2", "3", "4", "5"],
  ["", "#", "p", "l", "a", "n", "t"],
];
const prefixes = ["p", "pl", "pla", "plan", "plant"];

it("reads a matrix without header cells by its own axes", () => {
  const upright = [distances.at(-1)!, ...distances.slice(0, -1).reverse()];
  const bySide = (r: number, c: number) => (r === 0 || c === 0 ? "header" : "data");
  for (const [name, item] of [
    ["labels along the bottom", tableItem(distances)],
    ["labels along the top", tableItem(upright)],
    ["marked labels", tableItem(upright, bySide)],
    ["marked row labels only", tableItem(distances, (_, c) => (c ? "data" : "header"))],
  ] as const) {
    const { check } = stored(item);
    const last = [3, 2, 1, 0, 1];
    for (const series of ["n", "plan", "Distance from plan"])
      expect(
        check(plot(prefixes, { [series]: last }, { yLabel: undefined })).problem,
        `${name}, ${series}`,
      ).toBe(series.startsWith("Distance") ? "relationships" : undefined);
    expect(check(plot(["p", "l", "a", "n", "t"], { n: last })).problem, name).toBeUndefined();
    expect(check(plot(prefixes, { plan: [2, 3, 1, 0, 1] })).problem, name).toBe("numbers");
    // Another row of the same matrix.
    expect(check(plot(prefixes, { pla: last })).problem, name).toBe("numbers");
    expect(check(plot(prefixes, { pla: [2, 1, 0, 1, 2] })).problem, name).toBeUndefined();
    // Nothing says which row an unnamed series plots, and no letter spells "plane".
    expect(check(plot(prefixes, { p: last })).problem, name).toBe("numbers");
    expect(check(plot(["p", "plane"], { plan: [3, 1] })).problem, name).toBe("relationships");
  }
  const worded = stored(tableItem(distances), textItem("Distance from plan to plant"));
  for (const name of ["Distance from plan", "Distance from plan to plant"]) {
    expect(worded.check(plot(prefixes, { [name]: [3, 2, 1, 0, 1] })).problem, name).toBeUndefined();
    expect(worded.check(plot(prefixes, { [name]: [2, 1, 0, 1, 2] })).problem, name).toBe("numbers");
  }
  expect(worded.check(plot(prefixes, { Distance: [3, 2, 1, 0, 1] })).problem).toBe("numbers");
});

it("takes labels only from a side that holds no values", () => {
  const soils = [
    ["Soil", "Yield", "Loss"],
    ["Sand", "0.25", "0.5"],
    ["Loam", "0.125", "0.75"],
  ];
  const { check, table } = stored(tableItem(soils));
  expect(check(plot(["Sand", "Loam"], { Yield: [0.25, 0.125] })).problem).toBeUndefined();
  expect(check(plot(["Sand", "Loam"], { Yield: [0.5, 0.75] })).problem).toBe("numbers");
  expect(table({ header: ["Soil", "Loss"], rows: [["Loam", "0.75"]] })).toBe(true);
  expect(table({ header: ["Soil", "Loss"], rows: [["Loam", "0.125"]] })).toBe(false);
  // Years in the first row could be values as well as headings.
  const years = stored(
    tableItem([
      ["Soil", "2019", "2020"],
      ["Sand", "1", "2"],
    ]),
  );
  expect(years.check(plot(["2019", "2020"], { Sand: [1, 2] })).problem).toBe("numbers");
  // A closing remark is not an axis.
  const remark = stored(
    tableItem([
      ["Sand", "1", "2"],
      ["Loam", "3", "4"],
      ["Method", "survey", "census"],
    ]),
  );
  expect(remark.check(plot(["Sand", "Loam"], { survey: [1, 3] })).problem).toBe("numbers");
  // Repeated letters share a label, so only the longer spelling tells them apart.
  const repeated = stored(
    tableItem([
      ["", "#", "a", "b", "a"],
      ["#", "0", "1", "2", "3"],
      ["b", "1", "1", "1", "2"],
    ]),
  );
  expect(repeated.check(plot(["a", "b"], { "#": [1, 2] })).problem).toBe("numbers");
  expect(repeated.check(plot(["ab", "aba"], { "#": [2, 3] })).problem).toBeUndefined();
});

const two = (categories: string[], values: number[], name = "Probability", labels = {}) =>
  plot(categories, { [name]: values }, labels);
/** Checks the same text as prose, as a paragraph read by the AI and as a stored equation. */
function everywhere(chart: SlideChart, text: string) {
  const series = chart.series.map((s) => ({ ...s, approximate: true as const }));
  return [
    problem(chart, text),
    stored(textItem(text)).check({ ...chart, series }).problem,
    stored(equationItem({ displayText: text })).check(chart).problem,
  ];
}

it("binds each equation to its own value when no space follows the comma", () => {
  for (const mark of [",", ";", ", ", "."]) {
    const text = `P(beta|alpha)=0.01${mark}P(gamma|delta)=0.02`;
    expect(readProbabilities(text).stated.map(({ outcome, value }) => [outcome, value])).toEqual([
      ["beta", "0.01"],
      ["gamma", "0.02"],
    ]);
    const good = everywhere(two(["beta", "gamma"], [0.01, 0.02]), text);
    expect(good, mark).toEqual([undefined, undefined, undefined]);
    for (const values of [
      [0.02, 0.02],
      [0.02, 0.01],
      [0.01, 0.01],
    ])
      expect(everywhere(two(["beta", "gamma"], values), text), mark).not.toContain(undefined);
  }
  expect(readProbabilities("P(beta) = 1,000/10,000 = 0.1").stated[0]!.value).toBe("0.1");
});

it("never lets a condition take the value of a formula with nested brackets", () => {
  for (const text of [
    "P((beta) | alpha) = 0.01. P((gamma) | delta) = 0.02.",
    "P(((beta)) | (alpha)) = 0.01. P(((gamma)) | (delta)) = 0.02.",
    "P[beta | alpha] = 0.01. P[gamma | delta] = 0.02.",
    "P(beta | alpha = 0.01. P(gamma | delta = 0.02.",
  ])
    for (const name of ["P", "Probability"])
      expect(everywhere(two(["alpha", "delta"], [0.01, 0.02], name), text), text).not.toContain(
        undefined,
      );
  const nested = "P((beta) | alpha) = 0.01. P((gamma) | delta) = 0.02.";
  expect(everywhere(two(["beta", "gamma"], [0.01, 0.02]), nested)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

it("refuses a condition that the formulas do not have", () => {
  const text = "Every word has a rank. P(beta | alpha) = 0.01. P(gamma | alpha) = 0.02.";
  const chart = (name: string, labels = {}) => two(["beta", "gamma"], [0.01, 0.02], name, labels);
  for (const name of ["Probability given beta", "Probability given omega", "P(word | beta)"])
    expect(everywhere(chart(name), text), name).not.toContain(undefined);
  expect(
    everywhere(chart("Probability", { yLabel: "Probability given beta" }), text),
  ).not.toContain(undefined);
  for (const name of ["Probability", "Probability given alpha", "P(word | alpha)"])
    expect(everywhere(chart(name), text), name).toEqual([undefined, undefined, undefined]);
});

it("takes the A in a condition for an event and not for an article", () => {
  const text = "Each event is a word. P(theta | A) = 0.5. P(beta | B) = 0.01. P(gamma | B) = 0.02.";
  const chart = (name: string, labels = {}) => two(["beta", "gamma"], [0.01, 0.02], name, labels);
  for (const name of ["Probability given A", "P(word | A)", "Probability given event A"])
    expect(everywhere(chart(name), text), name).not.toContain(undefined);
  expect(everywhere(chart("Probability", { yLabel: "Probability given A" }), text)).not.toContain(
    undefined,
  );
  // The source can leave the event out, so that nothing has this condition.
  const others = "A rank. P(beta | B) = 0.01. P(gamma | B) = 0.02.";
  expect(everywhere(chart("Probability given A"), others)).not.toContain(undefined);
  for (const name of [
    "Probability given B",
    "Probability given event B",
    "P(word | B)",
    "Probability given a word",
  ])
    expect(everywhere(chart(name), text), name).toEqual([undefined, undefined, undefined]);
});

it("does not lose a variable factor after a wide gap", () => {
  for (const factor of [
    "x",
    "x y",
    "xy",
    "x_1",
    "2x",
    "x^2",
    "x + 1",
    "\\theta",
    "θ",
    "[x]",
    "P(x)",
  ])
    for (const gap of ["  ", "    ", "\t"]) {
      const text = `P(beta | alpha) = 0.01${gap}${factor}`;
      expect(readProbabilities(text).stated, text).toEqual([]);
      const items = [text, `P(gamma | alpha) = 0.02${gap}${factor}`];
      const chart = two(["beta", "gamma"], [0.01, 0.02]);
      const equations = items.map((displayText) => equationItem({ displayText }));
      expect(stored(...equations).check(chart).problem, text).toBeTruthy();
      expect(problem(chart, items.join("\n")), text).toBeTruthy();
    }
  for (const next of ["P(gamma | alpha) = 0.02", "This is rare.", "a rare pair", "x = 5"])
    expect(readProbabilities(`P(beta | alpha) = 0.01  ${next}`).stated[0], next).toEqual({
      outcome: "beta",
      given: "alpha",
      value: "0.01",
    });
});

it("refuses a unit beside a probability", () => {
  const text = "P(beta | alpha) = 0.01. P(gamma | alpha) = 0.02. Dose in kg.";
  for (const [name, labels] of [
    ["Probability (kg)", {}],
    ["Probability in kg", {}],
    ["Probability", { yLabel: "Probability (kg)" }],
    ["Probability", { yLabel: "Dose (kg)" }],
    ["Probability (%)", {}],
  ] as const)
    expect(
      everywhere(two(["beta", "gamma"], [0.01, 0.02], name, labels), text),
      name + JSON.stringify(labels),
    ).not.toContain(undefined);
  expect(problem(two(["beta", "gamma"], [0.01, 0.02]), text)).toBeUndefined();
});

it("does not take one factor of a product for a probability", () => {
  for (const factor of ["(1 - x)", "(1-x)", "(0.5)", "(x)", "x", "[1 - x]", "· x", "\\times x"]) {
    const text = `P(beta | alpha) = 0.01 ${factor}. P(gamma | alpha) = 0.02 ${factor}.`;
    expect(readProbabilities(text).stated, factor).toEqual([]);
    expect(everywhere(two(["beta", "gamma"], [0.01, 0.02]), text), factor).not.toContain(undefined);
  }
  expect(readProbabilities("P(beta) = 0.01 (rare).").stated[0]!.value).toBe("0.01");
  expect(readProbabilities("P(beta) = 0.01 (rounded).").stated[0]!.value).toBe("≈0.01");
});

it("reads the row of a matrix from the series and never from the title", () => {
  const matrix = tableItem(distances);
  const note = textItem("Distance from plan to plant. Also compare play.");
  const chart = (name: string, title?: string) =>
    plot(["p", "pl", "pla", "plan", "plant"], { [name]: [3, 2, 1, 0, 1] }, title ? { title } : {});
  const { check } = stored(matrix, note);
  const title = "Distance from plan to plant";
  expect(check(chart(title)).problem).toBeUndefined();
  expect(check(chart("Distance from plan", title)).problem).toBeUndefined();
  for (const name of ["Distance from play", "play", "Distance from pla", "Distance"])
    expect(check(chart(name, title)).problem, name).toBeTruthy();
});

it("takes no limit or measurement for a heading or an exact value", () => {
  const unmarked = stored(
    tableItem([
      ["Sand", "<1 mg", "<2 mg"],
      ["Clay", "3 mg", "4 mg"],
      ["Loam", "5 mg", "6 mg"],
    ]),
  );
  for (const [name, values] of [
    ["<1 mg", [3, 5]],
    ["<2 mg", [4, 6]],
  ] as const)
    expect(unmarked.check(plot(["Clay", "Loam"], { [name]: [...values] })).problem).toBeTruthy();
  for (const [low, high] of [
    ["<2", ">6"],
    ["< 2", "> 6"],
    ["<=2", ">=6"],
    ["≤2", "≥6"],
    ["at most 2", "at least 6"],
  ]) {
    const rows = [
      ["Soil", "Yield"],
      ["Sand", low!],
      ["Clay", high!],
    ];
    const { check, table } = stored(tableItem(rows, (r) => (r ? "data" : "header")));
    const chart = plot(["Sand", "Clay"], { Yield: [2, 6] });
    expect(check(chart).problem, low).toBeTruthy();
    expect(problem(chart, rows.map((row) => row.join(" | ")).join("\n")), low).toBeTruthy();
    expect(problem(chart, `Yield: Sand ${low}, Clay ${high}.`), low).toBeTruthy();
    expect(table({ header: rows[0]!, rows: rows.slice(1) }), low).toBe(true);
    const prose = (cells: string[]) =>
      relationshipsSupported(
        {
          kind: "table",
          header: rows[0]!,
          rows: [
            ["Sand", cells[0]!],
            ["Clay", cells[1]!],
          ],
        },
        passages(`Soil samples. Yield: Sand ${low}, Clay ${high}.`),
        [],
        [],
      );
    if (/[<≤]/u.test(low!)) {
      expect(prose(["2", "6"]), low).toBe(false);
      expect(prose([low!, high!]), low).toBe(true);
    }
    if (/[<≤]/u.test(low!))
      expect(
        table({
          header: rows[0]!,
          rows: [
            ["Sand", "2"],
            ["Clay", "6"],
          ],
        }),
        low,
      ).toBe(false);
  }
});
