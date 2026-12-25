import { useId, type CSSProperties } from "react";
import {
  chartLayout,
  slidePresentation,
  type DiagramLayout,
  type SlideChart,
  type SlideDiagram,
  type SlideThemeId,
  type VisualRect,
} from "@paperforge/shared";

/** Slide points as a share of the slide width, so visuals scale with the slide. */
export const pt = (n: number) => n / 9.6 + "cqw";
export function box({ x, y, width, height }: VisualRect): CSSProperties {
  return { position: "absolute", left: pt(x), top: pt(y), width: pt(width), height: pt(height) };
}

export type ChartLayout = NonNullable<ReturnType<typeof chartLayout>>;

/** Everything the chart shows, for a reader who can't see it. */
export function describeChart(chart: SlideChart) {
  const rows = chart.series.map(
    ({ name, values, approximate }) =>
      `${name}${approximate ? " (approximate)" : ""}: ` +
      values.map((value, i) => `${chart.categories[i]} ${value}`).join(", "),
  );
  const axes = [chart.xLabel && `Across: ${chart.xLabel}`, chart.yLabel && `Up: ${chart.yLabel}`];
  return [chart.title ?? `${chart.chartType} chart`, ...axes, ...rows].filter(Boolean).join(". ");
}

/** Labels that the editor draws itself while they can be typed into. */
export type HiddenLabels = Partial<
  Record<"title" | "xLabel" | "yLabel" | "categories", boolean>
> & {
  /** The series whose values have input fields. */
  values?: number;
};

export function ChartPicture({
  chart,
  layout,
  theme,
  hidden = {},
  onPick,
  style,
}: {
  chart: SlideChart;
  layout: ChartLayout;
  theme: SlideThemeId;
  hidden?: HiddenLabels;
  /** Makes each bar and point selectable. */
  onPick?: (series: number, category: number) => void;
  style?: CSSProperties;
}) {
  const { series: colors, foreground, background, body } = slidePresentation.themes[theme];
  const { plot, size, lineHeight, title, xLabel, yLabel } = layout;
  const bars = chart.chartType === "bar";
  const lines = (text: string[], x: number, y: number) =>
    text.map((line, i) => (
      <tspan key={i} x={x} y={y + i * lineHeight}>
        {line}
      </tspan>
    ));
  return (
    <svg
      role="img"
      aria-label={describeChart(chart)}
      className={"absolute inset-0 size-full" + (onPick ? "" : " pointer-events-none")}
      style={{ ...style, ...(onPick && { pointerEvents: "none" }) }}
      viewBox="0 0 960 540"
      fontFamily={body.family}
      fontSize={size}
      fill={foreground}
      textAnchor="middle"
      dominantBaseline="central"
    >
      {layout.ticks.map(({ value, label, y }) => (
        <g key={value}>
          <line
            x1={plot.x}
            x2={plot.x + plot.width}
            y1={y}
            y2={y}
            stroke="#808080"
            strokeWidth={0.5}
          />
          <text x={plot.x - 8} y={y} textAnchor="end">
            {label}
          </text>
        </g>
      ))}
      {layout.series.map(({ bars: rects, points, path, captions }, s) => {
        const color = colors[s];
        const pick = (c: number) =>
          onPick && {
            onClick: () => onPick(s, c),
            style: { cursor: "text", pointerEvents: "auto" as const },
          };
        const tip = (c: number) => (
          <title>{`${layout.series[s]!.label}, ${chart.categories[c]}: ${captions[c]}`}</title>
        );
        if (bars)
          return rects.map((rect, c) => (
            <rect key={s + ":" + c} {...rect} fill={color} {...pick(c)}>
              {tip(c)}
            </rect>
          ));
        return (
          <g key={s}>
            <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
            {points.map(({ x, y }, c) => (
              <circle
                key={c}
                cx={x}
                cy={y}
                r={4}
                fill={color}
                stroke={background}
                strokeWidth={1}
                {...pick(c)}
              >
                {tip(c)}
              </circle>
            ))}
          </g>
        );
      })}
      {/* The base line sits over the bars, as it does in PowerPoint. */}
      <line
        x1={plot.x}
        x2={plot.x + plot.width}
        y1={layout.zero}
        y2={layout.zero}
        stroke={foreground}
        strokeWidth={1}
      />
      {layout.labelValues &&
        hidden.values === undefined &&
        layout.series[0]!.bars.map(({ x, y, width }, c) => (
          <text key={c} x={x + width / 2} y={y - lineHeight / 2}>
            {layout.series[0]!.captions[c]}
          </text>
        ))}
      {layout.legend.map(({ x, y, label }, s) => (
        <g key={s}>
          {bars ? (
            <rect x={x + 2} y={y - 5} width={10} height={10} fill={colors[s]} />
          ) : (
            <>
              <line x1={x} x2={x + 15} y1={y} y2={y} stroke={colors[s]} strokeWidth={2} />
              <circle cx={x + 7.5} cy={y} r={4} fill={colors[s]} />
            </>
          )}
          <text x={x + 20} y={y} textAnchor="start">
            {label}
          </text>
        </g>
      ))}
      {!hidden.categories &&
        layout.categories.map(({ x, y, lines: text }, c) => (
          <text key={c}>{lines(text, x, y)}</text>
        ))}
      {title && !hidden.title && (
        <text fontWeight={700}>{lines(title.lines, title.x, title.y)}</text>
      )}
      {xLabel && !hidden.xLabel && <text>{lines(xLabel.lines, xLabel.x, xLabel.y)}</text>}
      {yLabel && !hidden.yLabel && (
        <text transform={`rotate(-90 ${yLabel.x} ${yLabel.y})`} x={yLabel.x} y={yLabel.y}>
          {yLabel.lines[0]}
        </text>
      )}
    </svg>
  );
}

/** The links of a diagram, its timeline axis, and the panels behind a comparison. */
export function DiagramLines({
  diagram,
  layout,
  theme,
  onPick,
  style,
}: {
  diagram: SlideDiagram;
  layout: Omit<DiagramLayout, "size" | "boxes">;
  theme: SlideThemeId;
  /** Makes each link selectable. */
  onPick?: (link: number) => void;
  style?: CSSProperties;
}) {
  const id = useId();
  const { accent, background, foreground } = slidePresentation.themes[theme];
  // Two labels in a cycle share one line with an arrow at each end.
  const both = diagram.structure === "cycle" && diagram.labels.length === 2;
  const marker = "url(#" + id + ")";
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full"
      style={style}
      viewBox="0 0 960 540"
    >
      <defs>
        <marker
          id={id}
          markerWidth="5"
          markerHeight="5"
          refX="5"
          refY="2.5"
          orient="auto-start-reverse"
        >
          <path d="M0 0 L5 2.5 L0 5Z" fill={accent} />
        </marker>
      </defs>
      {layout.groups.map((group, i) => (
        <rect key={i} {...group} fill={accent} opacity={0.1} />
      ))}
      {layout.stems.map(({ x1, y1, x2, y2 }, i) => (
        <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={accent} strokeWidth={1} />
      ))}
      {layout.edges.map(({ x1, y1, x2, y2, arrow }, i) => {
        if (both && i) return null;
        const ends = { x1, y1, x2, y2 };
        return (
          <g key={i}>
            <line
              {...ends}
              stroke={accent}
              strokeWidth={layout.edges.length > 8 ? 2 : 3}
              markerEnd={arrow ? marker : undefined}
              markerStart={arrow && both ? marker : undefined}
            />
            {onPick && (
              <line
                {...ends}
                data-link={i}
                stroke="transparent"
                strokeWidth={16}
                style={{ pointerEvents: "stroke", cursor: "pointer" }}
                onClick={() => onPick(i)}
              />
            )}
          </g>
        );
      })}
      {layout.dots.map(({ x, y, width, height }, i) => (
        <circle key={i} cx={x + width / 2} cy={y + height / 2} r={width / 2} fill={accent} />
      ))}
      {layout.edges.map(({ label }, i) => {
        if (!label) return null;
        const lineHeight = label.size * 1.25;
        const x = label.x + label.width / 2;
        const top = label.y + label.height / 2 - ((label.lines.length - 1) * lineHeight) / 2;
        return (
          <g
            key={i}
            {...(onPick && {
              onClick: () => onPick(i),
              style: { pointerEvents: "auto", cursor: "pointer" },
            })}
          >
            <rect
              x={label.x}
              y={label.y}
              width={label.width}
              height={label.height}
              fill={background}
            />
            <text
              fontSize={label.size}
              fill={foreground}
              textAnchor="middle"
              dominantBaseline="central"
            >
              {label.lines.map((line, n) => (
                <tspan key={n} x={x} y={top + n * lineHeight}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
