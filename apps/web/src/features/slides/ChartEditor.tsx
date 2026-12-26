import {
  useState,
  type CSSProperties,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  chartLayout,
  slidePresentation,
  type SlideChart,
  type SlideThemeId,
  type VisualRect,
} from "@paperforge/shared";
import { Button, IconButton, Select, TextField } from "../../components/studio";
import { box, ChartPicture, pt } from "../../components/studio/DrawnVisual";
import {
  addChartCategory,
  addChartSeries,
  removeChartCategory,
  removeChartSeries,
  setChartCategory,
  setChartSeries,
  setChartText,
  setChartValue,
} from "./visualHelpers";

type ChangeChart = (next: SlideChart, coalesceKey?: string) => void;
/** The selected value. Rows are series and columns are categories. */
type Cell = { row: number; col: number };

const chartTypes: Record<SlideChart["chartType"], string> = {
  bar: "Bar chart",
  line: "Line chart",
  curve: "Curve",
};
const MAX_SERIES = 4;
const MAX_CATEGORIES = 12;
const axisLabels = [
  ["title", "Chart title", 80],
  ["xLabel", "X-axis label", 40],
  ["yLabel", "Y-axis label", 40],
] as const;

function parseNumber(text: string) {
  const clean = text.trim().replace("−", "-");
  // A comma groups thousands. "1,5" could mean two different numbers.
  return /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:e[-+]?\d+)?$/iu.test(clean) &&
    /\d/u.test(clean)
    ? Number(clean.replaceAll(",", ""))
    : NaN;
}

/** Keeps what was typed, such as "-" or "1.", while it is on its way to becoming a number. */
function NumberInput({
  value,
  onChange,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string>();
  const typed = text !== undefined && Object.is(parseNumber(text), value) ? text : undefined;
  return (
    <input
      {...props}
      type="text"
      autoComplete="off"
      maxLength={24}
      aria-invalid={Number.isNaN(value) || undefined}
      value={typed ?? (Number.isNaN(value) ? "" : String(value))}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseNumber(e.target.value));
      }}
      onBlur={() => setText(undefined)}
    />
  );
}

function clamp({ row, col }: Cell, { series, categories }: SlideChart) {
  return { row: Math.min(row, series.length - 1), col: Math.min(col, categories.length - 1) };
}

/** Empty values are drawn at zero until they are filled in. */
function drawable(chart: SlideChart): SlideChart {
  return {
    ...chart,
    series: chart.series.map((entry) => ({
      ...entry,
      values: entry.values.map((value) => (Number.isFinite(value) ? value : 0)),
    })),
  };
}

/** The chart on the slide. Its labels and the values of one series can be typed over. */
export function ChartOverlay({
  area,
  visual,
  savedVisual,
  theme,
  active,
  hasError,
  activeCell,
  onFocusCell,
  onPick,
  onChange,
  onEscape,
}: {
  area: VisualRect;
  visual: SlideChart;
  savedVisual?: SlideChart;
  theme: SlideThemeId;
  active: boolean;
  hasError: boolean;
  activeCell: Cell;
  onFocusCell: (row: number, col: number) => void;
  /** Selects a value and moves the cursor into it. */
  onPick: (row: number, col: number) => void;
  onChange: ChangeChart;
  onEscape: (e: KeyboardEvent<HTMLElement>) => void;
}) {
  const { background, foreground, body } = slidePresentation.themes[theme];
  const { row, col } = clamp(activeCell, visual);
  const measure = (chart: SlideChart) => chartLayout(chart, area, body.label);
  let chart = drawable(visual);
  // While editing, missing labels get a place to type if the chart still fits with them.
  let layout =
    (active &&
      measure({
        ...chart,
        ...Object.fromEntries(axisLabels.map(([key, name]) => [key, chart[key] ?? name])),
      })) ||
    measure(chart);
  if (
    !layout &&
    savedVisual?.categories.length === visual.categories.length &&
    savedVisual.series.length === visual.series.length
  ) {
    chart = savedVisual;
    layout = measure(chart);
  }
  const frame: CSSProperties = {
    ...box(area),
    zIndex: 5,
    outline: hasError ? "2px solid var(--color-ed-danger)" : undefined,
  };
  if (!layout)
    return (
      <div style={{ ...frame, overflow: "auto", background: "var(--color-ed-surface)" }}>
        <ChartGrid value={visual} onFocusCell={onFocusCell} onChange={onChange} />
      </div>
    );
  if (!active)
    return (
      <>
        <div
          role="button"
          tabIndex={0}
          aria-label="Edit chart"
          data-visual-focus=""
          style={{ ...frame, cursor: "pointer" }}
          onClick={() => onPick(row, col)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onPick(row, col);
            }
          }}
        />
        <ChartPicture
          chart={chart}
          layout={layout}
          theme={theme}
          onPick={onPick}
          style={{ zIndex: 5 }}
        />
      </>
    );

  const { plot, lineHeight, size, labelValues, categories } = layout;
  const slot = plot.width / visual.categories.length;
  const field = { fontSize: pt(size), background, color: foreground };
  const shown = layout.series[row]!;
  const tall = (lines: number) => lines * lineHeight + 2;
  function place(x: number, y: number, width: number, height: number): CSSProperties {
    return { ...field, ...box({ x: x - width / 2, y: y - height / 2, width, height }) };
  }
  function valueY(c: number) {
    const bar = visual.chartType === "bar" && shown.bars[c]!;
    const y = !bar
      ? shown.points[c]!.y - lineHeight / 2 - 7
      : (visual.series[row]!.values[c] ?? 0) < 0
        ? bar.y + bar.height + lineHeight / 2 + 2
        : bar.y - lineHeight / 2 - 2;
    // Values stay between the legend and the category names, over the end of a long bar if needed.
    const half = lineHeight / 2 + 1;
    const top = plot.y - (labelValues ? lineHeight : Math.ceil(size / 2)) - 3;
    const bottom = categories[c]!.y - half - 2;
    return Math.min(bottom - half, Math.max(top + half, y));
  }
  const valueX = (c: number) => {
    if (visual.chartType !== "bar") return shown.points[c]!.x;
    const width = Math.min(slot - 4, 72);
    const center = shown.bars[c]!.x + shown.bars[c]!.width / 2;
    const middle = plot.x + slot * (c + 0.5);
    // Stay inside this category, so neighbouring values never overlap.
    const room = (slot - width) / 2;
    return Math.min(middle + room, Math.max(middle - room, center));
  };
  const lines = {
    title: layout.title && {
      ...place(layout.title.x, layout.title.y, area.width - 8, lineHeight + 2),
      height: pt(tall(layout.title.lines.length)),
      fontWeight: 700,
    },
    xLabel: layout.xLabel && {
      ...place(layout.xLabel.x, layout.xLabel.y, plot.width, lineHeight + 2),
      height: pt(tall(layout.xLabel.lines.length)),
    },
    yLabel: layout.yLabel && {
      ...place(layout.yLabel.x, layout.yLabel.y, plot.height, lineHeight + 2),
      transform: "rotate(-90deg)",
    },
  };

  return (
    <>
      <div aria-hidden style={{ ...frame, pointerEvents: "none" }} />
      <ChartPicture
        chart={chart}
        layout={layout}
        theme={theme}
        hidden={{ title: true, xLabel: true, yLabel: true, categories: true, values: row }}
        onPick={onPick}
        style={{ zIndex: 5 }}
      />
      {layout.legend.map(({ x, y, width, label }, s) => (
        <button
          key={s}
          type="button"
          className="slide-chart-legend"
          aria-label={`Edit values of ${label}`}
          aria-pressed={s === row}
          style={box({ x: x - 4, y: y - lineHeight / 2, width: width + 8, height: lineHeight })}
          onClick={() => onPick(s, col)}
        />
      ))}
      {visual.categories.map((name, c) => (
        <NumberInput
          key={c}
          aria-label={`Series ${row + 1}, category ${c + 1}`}
          title={`${visual.series[row]!.name}, ${name}`}
          className="slide-chart-field"
          data-visual-focus={c === col ? "" : undefined}
          style={place(valueX(c), valueY(c), Math.min(slot - 4, 72), lineHeight + 2)}
          value={visual.series[row]!.values[c]!}
          onFocus={() => onFocusCell(row, c)}
          onChange={(value) =>
            onChange(setChartValue(visual, row, c, value), `visual:chart:${row}:${c}`)
          }
          onKeyDown={(e) => {
            onEscape(e);
            if (e.key !== "Enter") return;
            e.preventDefault();
            const last = c + 1 === visual.categories.length;
            onPick(last ? (row + 1) % visual.series.length : row, last ? 0 : c + 1);
          }}
        />
      ))}
      {visual.categories.map((name, c) => {
        const { x, y } = layout.categories[c]!;
        return (
          <textarea
            key={c}
            rows={1}
            aria-label={`Category ${c + 1}`}
            maxLength={40}
            className="slide-chart-field"
            style={{
              ...place(x, y, slot - 4, lineHeight + 2),
              height: pt(tall(layout.categories[c]!.lines.length)),
              lineHeight: pt(lineHeight),
            }}
            value={name}
            onFocus={() => onFocusCell(row, c)}
            onChange={(e) =>
              onChange(setChartCategory(visual, c, e.target.value), `visual:chart:category:${c}`)
            }
            onKeyDown={onEscape}
          />
        );
      })}
      {axisLabels.map(
        ([key, name, max]) =>
          lines[key] && (
            <textarea
              key={key}
              rows={1}
              aria-label={name}
              placeholder={name}
              maxLength={max}
              className="slide-chart-field"
              style={{ ...lines[key], lineHeight: pt(lineHeight) }}
              value={visual[key] ?? ""}
              onChange={(e) =>
                onChange(setChartText(visual, key, e.target.value), `visual:chart:${key}`)
              }
              onKeyDown={onEscape}
            />
          ),
      )}
    </>
  );
}

function ChartTypeOptions() {
  return Object.entries(chartTypes).map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));
}

function Approximate({
  value,
  row,
  onChange,
}: {
  value: SlideChart;
  row: number;
  onChange: ChangeChart;
}) {
  return (
    <label className="inline-flex min-h-11 items-center gap-1.5 sm:min-h-0">
      <input
        type="checkbox"
        checked={!!value.series[row]!.approximate}
        onChange={(e) => onChange(setChartSeries(value, row, { approximate: e.target.checked }))}
      />
      Approximate
    </label>
  );
}

function AddButtons({
  value,
  col,
  onChange,
  onSelectCell,
}: {
  value: SlideChart;
  col: number;
  onChange: ChangeChart;
  onSelectCell: (row: number, col: number) => void;
}) {
  return (
    <>
      <Button
        compact
        variant="secondary"
        disabled={value.categories.length >= MAX_CATEGORIES}
        onClick={() => {
          const { chart, category } = addChartCategory(value, col);
          onChange(chart);
          onSelectCell(0, category);
        }}
      >
        <Plus size={14} />
        Add category
      </Button>
      <Button
        compact
        variant="secondary"
        disabled={value.series.length >= MAX_SERIES}
        onClick={() => {
          onChange(addChartSeries(value));
          onSelectCell(value.series.length, 0);
        }}
      >
        <Plus size={14} />
        Add series
      </Button>
    </>
  );
}

/** Toolbar controls for what can't be typed on the chart itself. */
export function ChartControls({
  value,
  activeCell,
  onChange,
  onSelectCell,
}: {
  value: SlideChart;
  activeCell: Cell;
  onChange: ChangeChart;
  onSelectCell: (row: number, col: number, focus?: boolean) => void;
}) {
  const { row, col } = clamp(activeCell, value);
  const series = value.series[row]!;
  return (
    <>
      <select
        aria-label="Chart type"
        className="ed-input h-8 min-h-8 w-auto py-0.5 text-[13px]"
        value={value.chartType}
        onChange={(e) =>
          onChange({ ...value, chartType: e.target.value as SlideChart["chartType"] })
        }
      >
        <ChartTypeOptions />
      </select>
      <AddButtons
        value={value}
        col={col}
        onChange={onChange}
        onSelectCell={(r, c) => onSelectCell(r, c, true)}
      />
      <IconButton
        compact
        label={`Remove category ${col + 1}`}
        disabled={value.categories.length <= 2}
        onClick={() => {
          onChange(removeChartCategory(value, col));
          onSelectCell(row, Math.min(col, value.categories.length - 2));
        }}
      >
        <Trash2 size={15} />
      </IconButton>
      <span className="h-5 w-px bg-ed-line" aria-hidden="true" />
      {value.series.length > 1 && (
        <select
          aria-label="Series"
          className="ed-input h-8 min-h-8 w-auto max-w-40 py-0.5 text-[13px]"
          value={row}
          onChange={(e) => onSelectCell(Number(e.target.value), col)}
        >
          {value.series.map(({ name }, s) => (
            <option key={s} value={s}>
              {s + 1} · {name}
            </option>
          ))}
        </select>
      )}
      <input
        aria-label={`Series ${row + 1} name`}
        className="ed-input h-8 min-h-8 w-36 py-0.5 text-[13px]"
        maxLength={40}
        value={series.name}
        onChange={(e) =>
          onChange(
            setChartSeries(value, row, { name: e.target.value }),
            `visual:chart:series:${row}`,
          )
        }
      />
      <Approximate value={value} row={row} onChange={onChange} />
      <IconButton
        compact
        label={`Remove series ${row + 1}`}
        disabled={value.series.length <= 1}
        onClick={() => {
          onChange(removeChartSeries(value, row));
          onSelectCell(Math.min(row, value.series.length - 2), col);
        }}
      >
        <Trash2 size={15} />
      </IconButton>
    </>
  );
}

/** Every name and value in one table, with a row for each category. */
function ChartGrid({
  value,
  onFocusCell,
  onChange,
}: {
  value: SlideChart;
  onFocusCell: (row: number, col: number) => void;
  onChange: ChangeChart;
}) {
  return (
    <div className="overflow-x-auto pb-1">
      <table className="w-full border-separate border-spacing-1">
        <thead>
          <tr>
            <td />
            {value.series.map(({ name }, s) => (
              <th key={s} className="font-normal">
                <input
                  className="ed-input min-w-24 bg-ed-desk font-semibold"
                  aria-label={`Series ${s + 1} name`}
                  placeholder="Series"
                  maxLength={40}
                  value={name}
                  onFocus={() => onFocusCell(s, 0)}
                  onChange={(e) =>
                    onChange(
                      setChartSeries(value, s, { name: e.target.value }),
                      `visual:chart:series:${s}`,
                    )
                  }
                />
              </th>
            ))}
            <td />
          </tr>
        </thead>
        <tbody>
          {value.categories.map((name, c) => (
            <tr key={c}>
              <th className="font-normal">
                <input
                  className="ed-input min-w-24 bg-ed-desk"
                  aria-label={`Category ${c + 1}`}
                  placeholder="Category"
                  maxLength={40}
                  value={name}
                  onFocus={() => onFocusCell(0, c)}
                  onChange={(e) =>
                    onChange(
                      setChartCategory(value, c, e.target.value),
                      `visual:chart:category:${c}`,
                    )
                  }
                />
              </th>
              {value.series.map(({ values }, s) => (
                <td key={s}>
                  <NumberInput
                    className="ed-input min-w-20"
                    aria-label={`Series ${s + 1}, category ${c + 1}`}
                    value={values[c]!}
                    onFocus={() => onFocusCell(s, c)}
                    onChange={(next) =>
                      onChange(setChartValue(value, s, c, next), `visual:chart:${s}:${c}`)
                    }
                  />
                </td>
              ))}
              <td>
                <IconButton
                  compact
                  label={`Remove category ${c + 1}`}
                  disabled={value.categories.length <= 2}
                  onClick={() => onChange(removeChartCategory(value, c))}
                >
                  <Trash2 size={15} />
                </IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MobileChartEditor({
  value,
  activeCell,
  onFocusCell,
  onChange,
}: {
  value: SlideChart;
  activeCell: Cell;
  onFocusCell: (row: number, col: number) => void;
  onChange: ChangeChart;
}) {
  const cell = clamp(activeCell, value);
  const [title, ...axes] = axisLabels.map(([key, name, max]) => (
    <TextField
      key={key}
      label={name}
      maxLength={max}
      value={value[key] ?? ""}
      onChange={(e) => onChange(setChartText(value, key, e.target.value), `visual:chart:${key}`)}
    />
  ));
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="grid grid-cols-2 gap-2">
        <Select
          label="Chart type"
          value={value.chartType}
          onChange={(e) =>
            onChange({ ...value, chartType: e.target.value as SlideChart["chartType"] })
          }
        >
          <ChartTypeOptions />
        </Select>
        {title}
      </div>
      <ChartGrid value={value} onFocusCell={onFocusCell} onChange={onChange} />
      <div className="flex flex-wrap items-center gap-1.5">
        <AddButtons value={value} col={cell.col} onChange={onChange} onSelectCell={onFocusCell} />
      </div>
      <SheetDetails label="Axis labels and series">
        <div className="grid grid-cols-2 gap-2">{axes}</div>
        {value.series.map(({ name }, s) => (
          <div key={s} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{name || `Series ${s + 1}`}</span>
            <Approximate value={value} row={s} onChange={onChange} />
            <IconButton
              compact
              label={`Remove series ${s + 1}`}
              disabled={value.series.length <= 1}
              onClick={() => onChange(removeChartSeries(value, s))}
            >
              <Trash2 size={15} />
            </IconButton>
          </div>
        ))}
      </SheetDetails>
    </div>
  );
}

/** Folds away the settings of a phone edit sheet that are changed less often. */
export function SheetDetails({
  label,
  open,
  children,
}: {
  label: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="min-w-0 border-t border-ed-line">
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-ed-ink">{label}</summary>
      <div className="grid gap-1.5">{children}</div>
    </details>
  );
}
