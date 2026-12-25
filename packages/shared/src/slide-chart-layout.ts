import type { SlideChart } from "./schemas/slides/visual.js";
import { textWidth, wrapWords, type SlideFont } from "./slide-text.js";
import type { VisualRect } from "./slide-visual-layout.js";

type Point = { x: number; y: number };
export type ChartText = Point & { lines: string[] };

/** The name shown in the legend. Both outputs mark readings that were estimated. */
export function chartSeriesLabel({ name, approximate }: SlideChart["series"][number]) {
  return approximate ? name + " (approximate)" : name;
}

export function chartNumber(value: number) {
  const size = Math.abs(value);
  if (size && (size >= 1e9 || size < 1e-4)) return value.toExponential().replace("e+", "e");
  return value.toLocaleString("en-US", { maximumFractionDigits: 10 });
}

/** Values that an axis cannot tell from zero, or from each other. */
function valueRange(chart: SlideChart) {
  const values = chart.series.flatMap((series) => series.values);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const size = Math.max(Math.abs(low), Math.abs(high));
  // Halves keep the difference finite. Steps finer than this repeat the same tick label.
  const level = high / 2 - low / 2 <= size * 1e-8;
  return { low, high, level, empty: size < 1e-300 };
}

/** Round steps that cover every value. Bars always start from zero. */
function scale(chart: SlideChart, target: number) {
  const { level, empty, ...range } = valueRange(chart);
  let { low, high } = range;
  if (empty) low = high = 0;
  const fromZero = chart.chartType === "bar" || (low >= 0 && low <= high / 2);
  if (fromZero || level) {
    low = Math.min(0, low);
    high = Math.max(0, high);
  }
  if (low === high) high = 1;
  const raw = high / target - low / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= raw * 0.999)! * power;
  // A step this large needs values near both ends of the number range, so zero lies between them.
  if (!Number.isFinite(step)) return [low, 0, high];
  const first = Math.floor(low / step + 1e-9);
  const last = Math.ceil(high / step - 1e-9);
  const limit = Number.MAX_VALUE;
  return Array.from({ length: last - first + 1 }, (_, i) =>
    Math.min(limit, Math.max(-limit, Number(((first + i) * step).toPrecision(12)))),
  );
}

/** PowerPoint smooths lines with the same spline. Control points stay inside the plot. */
function curvePath(points: Point[], top: number, bottom: number) {
  const inside = (y: number) => Math.min(bottom, Math.max(top, y));
  return points.reduce((path, point, i) => {
    if (!i) return `M${point.x} ${point.y}`;
    const before = points[i - 2] ?? points[i - 1]!;
    const start = points[i - 1]!;
    const after = points[i + 1] ?? point;
    return `${path}C${start.x + (point.x - before.x) / 6} ${inside(start.y + (point.y - before.y) / 6)} ${
      point.x - (after.x - start.x) / 6
    } ${inside(point.y - (after.y - start.y) / 6)} ${point.x} ${point.y}`;
  }, "");
}

const MIN_PLOT = { width: 150, height: 90 };

/**
 * Positions every part of a chart, or returns nothing when it would need type below 12 pt.
 * The preview draws these coordinates. PowerPoint gets the axis steps and the bar spacing, and places
 * its own plot area.
 */
export function chartLayout(chart: SlideChart, rect: VisualRect, font: SlideFont = "Arial") {
  const { categories, series } = chart;
  const labels = series.map(chartSeriesLabel);
  const { low: least, high: most, level, empty } = valueRange(chart);
  const legendShown = series.length > 1 || series.some((entry) => entry.approximate);
  for (let size = 16; size >= 12; size--) {
    const lineHeight = Math.ceil(size * 1.25);
    let top = rect.y;

    const title = chart.title && wrapWords(chart.title, rect.width - 8, size, font, true);
    if (chart.title && (!title || title.length > 2)) continue;
    const titleText = title
      ? { x: rect.x + rect.width / 2, y: top + lineHeight / 2, lines: title }
      : undefined;
    if (title) top += title.length * lineHeight + 4;

    const legend: { x: number; y: number; width: number; label: string }[] = [];
    if (legendShown) {
      const widths = labels.map((label) => 20 + Math.ceil(textWidth(label, size, font)));
      if (Math.max(...widths) > rect.width) continue;
      const rows: number[][] = [];
      let used = Infinity;
      widths.forEach((width, i) => {
        if (used + 18 + width > rect.width) {
          rows.push([]);
          used = -18;
        }
        rows.at(-1)!.push(i);
        used += 18 + width;
      });
      for (const row of rows) {
        const total = row.reduce((sum, i) => sum + widths[i]! + 18, -18);
        let x = rect.x + (rect.width - total) / 2;
        for (const i of row) {
          legend[i] = { x, y: top + lineHeight / 2, width: widths[i]!, label: labels[i]! };
          x += widths[i]! + 18;
        }
        top += lineHeight;
      }
      top += 6;
    }

    const labelValues =
      chart.chartType === "bar" &&
      series.length === 1 &&
      series[0]!.values.every((value) => value >= 0);
    top += labelValues ? lineHeight : Math.ceil(size / 2);
    const xLabel = chart.xLabel && wrapWords(chart.xLabel, rect.width - 8, size, font);
    if (chart.xLabel && (!xLabel || xLabel.length > 2)) continue;
    const bottom = rect.y + rect.height - (xLabel ? xLabel.length * lineHeight + 4 : 0);
    const right = rect.x + rect.width - 6;

    // Tick labels and category labels both depend on the plot, so settle them in two passes.
    let ticks = scale(chart, 4);
    let plot: VisualRect | undefined;
    let names: string[][] = [];
    let yLabel: string[] | undefined;
    for (let pass = 0; pass < 2; pass++) {
      const tickWidth = Math.max(...ticks.map((t) => textWidth(chartNumber(t), size, font)));
      const left = rect.x + (chart.yLabel ? lineHeight + 6 : 0) + Math.ceil(tickWidth) + 8;
      const slot = (right - left) / categories.length;
      const wrapped = categories.map((name) => wrapWords(name, slot - 6, size, font));
      if (wrapped.some((lines) => !lines || lines.length > 4)) {
        plot = undefined;
        break;
      }
      names = wrapped as string[][];
      const height = bottom - top - 6 - Math.max(...names.map((n) => n.length)) * lineHeight;
      plot = { x: left, y: top, width: right - left, height };
      ticks = scale(chart, Math.max(2, Math.min(5, Math.floor(height / (2.2 * size)))));
    }
    if (!plot || plot.width < MIN_PLOT.width || plot.height < MIN_PLOT.height) continue;
    if (chart.yLabel) {
      yLabel = wrapWords(chart.yLabel, plot.height + 20, size, font);
      if (!yLabel || yLabel.length > 1) continue;
    }

    const { x, y, width, height } = plot;
    const low = ticks[0]!;
    // Halves keep the span of the largest numbers finite.
    const span = ticks.at(-1)! / 2 - low / 2;
    const at = (value: number) => y + height - ((value / 2 - low / 2) / span) * height;
    const slot = width / categories.length;
    // PowerPoint measures the gap and the overlap in bar widths.
    const barWidth = Math.min(72, (0.72 * slot) / (series.length + 0.06 * (series.length - 1)));
    if (chart.chartType === "bar" && barWidth < 6) continue;
    const group = barWidth * (series.length + 0.06 * (series.length - 1));
    const captions = series.map((entry) =>
      entry.values.map((value) => (entry.approximate ? "≈" : "") + chartNumber(value)),
    );
    if (labelValues && captions[0]!.some((caption) => textWidth(caption, size, font) > slot - 2))
      continue;
    const zero = at(Math.min(ticks.at(-1)!, Math.max(low, 0)));

    return {
      size,
      lineHeight,
      plot,
      zero,
      /** PowerPoint cannot choose an axis for these values itself. */
      fixedAxis: empty || (level && least !== most),
      labelValues,
      title: titleText,
      legend,
      ticks: ticks.map((value) => ({ value, label: chartNumber(value), y: at(value) })),
      categories: names.map((lines, i) => ({
        x: x + slot * (i + 0.5),
        y: y + height + 6 + lineHeight / 2,
        lines,
      })),
      xLabel: xLabel
        ? { x: x + width / 2, y: bottom + 4 + lineHeight / 2, lines: xLabel }
        : undefined,
      yLabel: yLabel ? { x: rect.x + lineHeight / 2, y: y + height / 2, lines: yLabel } : undefined,
      gapWidth: Math.round((100 * (slot - group)) / barWidth),
      series: series.map((entry, s) => {
        const points = entry.values.map((value, i) => ({
          x: x + slot * (i + 0.5),
          y: at(value),
        }));
        return {
          label: labels[s]!,
          captions: captions[s]!,
          points,
          bars: points.map((point) => ({
            x: point.x - group / 2 + s * barWidth * 1.06,
            y: Math.min(point.y, zero),
            width: barWidth,
            height: Math.abs(point.y - zero),
          })),
          path:
            chart.chartType === "curve"
              ? curvePath(points, y, y + height)
              : points.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join(""),
        };
      }),
    };
  }
}
