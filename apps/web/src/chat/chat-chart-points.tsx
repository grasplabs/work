import { focusWithin } from "@grasp-os/ui/lib/styles";
import { colors, font, media } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { formatMeasure } from "../format.ts";
import {
  ChartFrame,
  ChartReader,
  chartStyles,
  ChartTicks,
  ChartTooltip,
  useWidth,
} from "./chat-chart-frame.tsx";
import { pictureParts, pointsBody } from "./chat-chart-picture.ts";
import type { PointsChart } from "./chat-chart-schema.ts";
import { nearestTo, plotHeight, plotOf } from "./chat-chart-shape.ts";
import type { PlotShape } from "./chat-chart-shape.ts";
import { withUnit } from "./chat-chart-unit.ts";

// One series of points, as an area or as bars. Only the highest and the
// lowest value are written on it; the pointer or the arrow keys read the
// others. Its colour is the one that marks progress, so it follows the
// theme.

const FORCED = media.forcedColors;

const styles = stylex.create({
  // Every bar a step back from the highest, or from the one being read.
  bar: { fillOpacity: 0.72 },
  barFull: { fillOpacity: 1 },
  // A value stands clear of a line that passes behind it.
  label: {
    fill: { default: colors.foreground, [FORCED]: "CanvasText" },
    stroke: { default: colors.card, [FORCED]: "Canvas" },
    strokeWidth: 3,
    strokeLinejoin: "round",
    paintOrder: "stroke",
    fontFamily: font.sans,
    fontSize: 12,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
  },
  reading: {
    display: "block",
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
  },
});

/** The quiet lines, the area or the bars, and the values written on them. */
const Drawing = ({
  shape,
  active,
}: {
  shape: PlotShape;
  active: number | null;
}) => {
  const wash = useId();
  const { width, base, points } = shape;
  const read = active === null ? undefined : points[active];
  const last = points.at(-1);
  const foot = Math.round(base) - 0.5;
  return (
    <svg
      aria-hidden="true"
      data-slot={pictureParts.plot}
      height={plotHeight}
      {...stylex.props(chartStyles.drawing)}
    >
      {shape.grid.map((x) => (
        <line
          key={x}
          data-slot="chat-chart-grid"
          x1={x}
          x2={x}
          y1={0}
          y2={plotHeight}
          {...stylex.props(chartStyles.grid)}
        />
      ))}
      <line
        data-slot={pictureParts.base}
        x1={0}
        x2={width}
        y1={foot}
        y2={foot}
        {...stylex.props(chartStyles.grid)}
      />
      {read !== undefined && (
        <line
          data-slot="chat-chart-crosshair"
          x1={read.x}
          x2={read.x}
          y1={0}
          y2={plotHeight}
          {...stylex.props(chartStyles.crosshair)}
        />
      )}
      {shape.bars.map((bar, index) => (
        <path
          // Each bar stands at its place: two may hold the same value.
          key={index}
          data-slot="chat-chart-bar"
          d={bar}
          {...stylex.props(
            chartStyles.mark,
            styles.bar,
            active === null
              ? index === shape.peak && styles.barFull
              : [chartStyles.markBack, index === active && styles.barFull]
          )}
        />
      ))}
      {shape.line !== "" && (
        <>
          <linearGradient
            gradientUnits="userSpaceOnUse"
            id={wash}
            x1={0}
            x2={0}
            y1={0}
            y2={plotHeight}
          >
            <stop offset="0" stopColor="currentColor" stopOpacity={0.22} />
            <stop offset="1" stopColor="currentColor" stopOpacity={0.02} />
          </linearGradient>
          <path
            data-slot="chat-chart-area"
            d={shape.area}
            fill={`url(#${wash})`}
          />
          <path
            data-slot="chat-chart-line"
            d={shape.line}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
          />
          {last !== undefined && (
            <circle
              data-slot="chat-chart-end"
              cx={last.x}
              cy={last.y}
              r={3.5}
              stroke="currentColor"
              strokeWidth={2}
              {...stylex.props(chartStyles.hollow)}
            />
          )}
          {read !== undefined && (
            <circle
              data-slot="chat-chart-point"
              cx={read.x}
              cy={read.y}
              r={5}
              fill="currentColor"
              strokeWidth={2}
              {...stylex.props(chartStyles.solid)}
            />
          )}
        </>
      )}
      {shape.labels.map(({ anchor, index, text, x, y }) => (
        <text
          key={index}
          data-slot="chat-chart-label"
          textAnchor={anchor}
          x={x}
          y={y}
          {...stylex.props(styles.label)}
        >
          {text}
        </text>
      ))}
    </svg>
  );
};

const views = ["area", "bar"] as const;

/** A chart of one series of points. */
export const PointsChartView = ({
  arriving,
  chart,
}: {
  arriving: boolean;
  chart: PointsChart;
}) => {
  const { t } = useLingui();
  const { ref, width } = useWidth();
  const [view, setView] = useState(chart.type);
  const [active, setActive] = useState<number | null>(null);
  const { data, title, unit } = chart;
  const labels = data.map(({ label }) => label);
  const values = data.map(({ value }) => value);
  const shape = plotOf(values, view, width, (value) => formatMeasure(value));

  const said = (index: number) => {
    const point = data[index] ?? { label: "", value: 0 };
    return { label: point.label, value: withUnit(point.value, unit) };
  };
  const spoken = (index: number) => {
    const { label, value } = said(index);
    return `${value} (${label})`;
  };
  const end = data.length - 1;
  const first = spoken(0);
  const last = spoken(end);
  const highest = spoken(shape.peak);
  const lowest = spoken(values.indexOf(Math.min(...values)));
  const read = active === null ? undefined : shape.points[active];
  const reading = said(active ?? end);

  return (
    <ChartFrame
      arriving={arriving}
      chart={chart}
      copied={() => data.map(({ label, value }) => [label, value])}
      onView={setView}
      picture={pointsBody(shape, labels)}
      summary={t`From ${first} to ${last}. Highest: ${highest}. Lowest: ${lowest}.`}
      table={{
        columns: [t`Label`, t`Value`],
        rows: data.map(({ label, value }) => [label, withUnit(value, unit)]),
      }}
      view={view}
      views={views}
      width={width}
    >
      <div ref={ref} {...stylex.props(chartStyles.plot, focusWithin)}>
        <Drawing active={active} shape={shape} />
        <ChartReader
          active={active}
          count={data.length}
          find={(x) => nearestTo(shape.points, x)}
          label={title}
          onRead={setActive}
          rest={end}
          said={`${reading.label}: ${reading.value}`}
        />
        {read !== undefined && (
          <ChartTooltip
            label={reading.label}
            width={width}
            x={read.x}
            y={read.y}
          >
            <span {...stylex.props(styles.reading)}>{reading.value}</span>
          </ChartTooltip>
        )}
      </div>
      <ChartTicks labels={labels} ticks={shape.ticks} />
    </ChartFrame>
  );
};
