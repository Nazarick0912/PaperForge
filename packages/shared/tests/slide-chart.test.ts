import { describe, expect, it } from "vitest";
import {
  chartLayout,
  SlideChartSchema,
  slidePresentation,
  SlideThemeIdSchema,
  type SlideChart,
} from "../src/index.js";

const chart: SlideChart = {
  kind: "chart",
  chartType: "bar",
  title: "Sort time by input size",
  xLabel: "Items",
  yLabel: "Time (ms)",
  categories: ["1,000", "2,000", "4,000"],
  series: [
    { name: "Merge sort", values: [1.2, 2.6, 5.5] },
    { name: "Insertion sort", values: [3.1, 12.4, 49.6] },
  ],
};
const page = { x: 60, y: 82, width: 840, height: 372 };

describe("SlideChartSchema", () => {
  it("accepts bounded charts and keeps estimates marked", () => {
    expect(SlideChartSchema.parse(chart)).toStrictEqual(chart);
    const estimate = {
      kind: "chart",
      chartType: "curve",
      categories: ["0", "1"],
      series: [{ name: "Cells", values: [-1.5, 0], approximate: true }],
    };
    expect(SlideChartSchema.parse(estimate)).toStrictEqual(estimate);
  });

  it.each([
    { chartType: "pie" },
    { title: "two\nlines" },
    { title: "x".repeat(81) },
    { xLabel: " " },
    { yLabel: "x".repeat(41) },
    { categories: ["Only one"], series: [{ name: "A", values: [1] }] },
    { categories: ["1,000", "2,000"] },
    { categories: ["a\nb", "c", "d"] },
    {
      categories: Array.from({ length: 13 }, (_, i) => `c${i}`),
      series: [{ name: "A", values: Array(13).fill(1) }],
    },
    { series: [] },
    { series: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, values: [1, 2, 3] })) },
    { series: [{ name: "A", values: [1, 2] }] },
    { series: [{ name: "A", values: [1, 2, Infinity] }] },
    { series: [{ name: "A", values: [1, 2, "3"] }] },
    { series: [{ name: "A", values: [1, 2, 3], approximate: false }] },
    {
      series: [
        { name: "A", values: [1, 2, 3] },
        { name: "a ", values: [1, 2, 3] },
      ],
    },
    { colour: "red" },
  ])("rejects %j", (fields) => {
    const parsed = SlideChartSchema.safeParse({ ...chart, ...fields });
    expect(parsed.success).toBe(false);
    if (fields.categories && fields.series) {
      const paths = parsed.error?.issues.map((issue) => issue.path);
      expect(paths).toContainEqual(["categories"]);
      expect(paths).toContainEqual(["series", 0, "values"]);
    }
  });
});

describe("chartLayout", () => {
  it("starts bars from zero and keeps every mark in the plot", () => {
    for (const values of [
      [40, 41, 42],
      [-5, 3, 9],
      [-5, -3, -1],
      [0, 0, 0],
      [0.0002, 0.0004, 0.0009],
    ]) {
      const layout = chartLayout({ ...chart, series: [{ name: "A", values }] }, page)!;
      const { plot, ticks, zero } = layout;
      expect(ticks.map((t) => t.value)).toContain(0);
      expect(ticks.length).toBeLessThanOrEqual(7);
      for (const [i, bar] of layout.series[0]!.bars.entries()) {
        expect(bar.y).toBeGreaterThanOrEqual(plot.y - 0.01);
        expect(bar.y + bar.height).toBeLessThanOrEqual(plot.y + plot.height + 0.01);
        expect(values[i]! >= 0 ? bar.y + bar.height : bar.y).toBeCloseTo(zero);
      }
    }
  });

  it("lets a line start above zero, and passes through every value", () => {
    const line = { ...chart, chartType: "curve" as const };
    line.series = [{ name: "A", values: [980, 1000, 990] }];
    const { ticks, plot, series } = chartLayout(line, page)!;
    expect(ticks[0]!.value).toBeGreaterThan(900);
    const span = ticks.at(-1)!.value - ticks[0]!.value;
    series[0]!.points.forEach((point, i) => {
      const share = (plot.y + plot.height - point.y) / plot.height;
      expect(ticks[0]!.value + share * span).toBeCloseTo(line.series[0]!.values[i]!);
      expect(series[0]!.path).toContain(`${point.x} ${point.y}`);
    });
  });

  it("marks estimates in the legend and in the bar captions", () => {
    const series = [{ name: "Yield", values: [12, 1500, 0.5], approximate: true as const }];
    const layout = chartLayout({ ...chart, series }, page)!;
    expect(layout.legend.map((entry) => entry.label)).toEqual(["Yield (approximate)"]);
    expect(layout.series[0]!.captions).toEqual(["≈12", "≈1,500", "≈0.5"]);
  });

  it("refuses a box that would need type below 12 pt", () => {
    expect(chartLayout(chart, page)!.size).toBe(16);
    expect(chartLayout(chart, { ...page, width: 200, height: 120 })).toBeUndefined();
    const crowded = {
      ...chart,
      categories: Array.from({ length: 12 }, () => "Incomprehensibilities"),
      series: [{ name: "A", values: Array(12).fill(1) }],
    };
    expect(chartLayout(crowded, page)).toBeUndefined();
    const area = slidePresentation.visualArea(crowded, page, "Arial", true);
    expect(area.error).toBe("Shorten the chart labels to fit a page at 12 pt.");
  });

  it("gives every theme four series colours", () => {
    for (const theme of SlideThemeIdSchema.options)
      expect(new Set(slidePresentation.themes[theme].series).size).toBe(4);
  });
});

describe("values an axis cannot separate", () => {
  const extremes = [
    [1, 1.0000000000001],
    [-1, -1.0000000000001],
    [1e-323, 2e-323],
    [-1e-323, 0],
    [0, 0],
    [5e-324, 1],
    [1e-300, 1e-299],
    [1e15, 1e15 + 1],
    [Number.MAX_VALUE, 1],
    [-Number.MAX_VALUE, Number.MAX_VALUE],
    [-1.7e308, 1.7e308],
  ];
  it.each(["bar", "line", "curve"] as const)(
    "draws every mark of a %s chart in the plot",
    (type) => {
      // A short plot has fewer and larger steps.
      const short = { ...page, height: 210 };
      for (const [values, rect] of extremes.flatMap(
        (v) =>
          [
            [v, page],
            [v, short],
          ] as const,
      )) {
        const visual = { ...chart, chartType: type, categories: ["a", "b"], series: [{ name: "A", values }] }; // prettier-ignore
        const layout = chartLayout(visual, rect)!;
        const { plot, ticks, series, zero } = layout;
        expect(ticks.length, String(values)).toBeGreaterThanOrEqual(2);
        const steps = ticks.map((tick) => tick.value);
        expect(steps.every(Number.isFinite)).toBe(true);
        expect(steps.slice(1).every((value, i) => value > steps[i]!)).toBe(true);
        const [{ points, bars, path }] = series as [(typeof series)[number]];
        expect(path).not.toMatch(/NaN|Infinity/u);
        const marks = [zero, ...ticks.map((t) => t.y), ...points.map((p) => p.y), ...bars.map((b) => b.y)]; // prettier-ignore
        for (const y of marks) {
          expect(y).toBeGreaterThanOrEqual(plot.y - 0.01);
          expect(y).toBeLessThanOrEqual(plot.y + plot.height + 0.01);
        }
        expect(bars.every(({ height }) => Number.isFinite(height))).toBe(true);
      }
    },
  );
});
