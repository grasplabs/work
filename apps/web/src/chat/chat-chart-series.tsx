import { focusRing, focusWithin, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList } from "../format.ts";
import {
  ChartFrame,
  ChartReader,
  chartStyles,
  ChartTicks,
  ChartTooltip,
  keyStyle,
  useWidth,
} from "./chat-chart-frame.tsx";
import { pictureParts, seriesBody } from "./chat-chart-picture.ts";
import type { SeriesChart } from "./chat-chart-schema.ts";
import { seriesOf } from "./chat-chart-series-shape.ts";
import type { SeriesShape } from "./chat-chart-series-shape.ts";
import { nearestTo, plotHeight } from "./chat-chart-shape.ts";
import { addsUp, scaleWords, withUnit } from "./chat-chart-unit.ts";

// Two to four series over the same points: as lines, as bars side by side
// or as bars one on another. Each series' name over the plot shows or
// hides it, its colour staying its own; the pointer or the arrow keys read
// every value of a point at once, and a stack's sum.

const FORCED = media.forcedColors;

const styles = stylex.create({
  // A fieldset groups the names for a screen reader, with none of its looks.
  legend: {
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderStyle: "none",
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["4"],
    rowGap: space["2"],
  },
  // A name that shows or hides its series: the dot hollow, the words quiet
  // while it is hidden.
  name: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderStyle: "none",
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: {
      default: colors.foreground,
      ":hover": colors.mutedForeground,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    overflowWrap: "anywhere",
    transitionProperty: "color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  nameHidden: {
    color: {
      default: colors.mutedForeground,
      ":hover": colors.foreground,
    },
  },
  // The only one that shows can't be hidden.
  nameOnly: {
    color: colors.foreground,
    cursor: "default",
  },
  value: {
    fill: { default: colors.mutedForeground, [FORCED]: "CanvasText" },
    fontFamily: font.sans,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
  },
  // What the tooltip says: each series' dot, name and value, and the sum.
  readings: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["2"],
    marginBlockStart: space["1"],
  },
  reading: {
    textAlign: "end",
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    paddingInlineStart: space["2"],
  },
  sumName: { gridColumn: "1 / 3", color: colors.tooltipMutedForeground },
});

/** The quiet lines with their values, and the series as lines or bars. */
const Drawing = ({
  active,
  shape,
}: {
  active: number | null;
  shape: SeriesShape;
}) => {
  const { base, left, width } = shape;
  const read = active === null ? undefined : shape.points[active];
  return (
    <svg
      aria-hidden="true"
      data-slot={pictureParts.plot}
      height={plotHeight}
      {...stylex.props(chartStyles.drawing)}
    >
      {shape.grid.map(({ text, y }) => (
        <g key={y}>
          <text
            data-slot="chat-chart-scale"
            dominantBaseline="central"
            textAnchor="end"
            x={left - 10}
            y={y}
            {...stylex.props(styles.value)}
          >
            {text}
          </text>
          <line
            data-slot={pictureParts.base}
            x1={left}
            x2={left + width}
            y1={y}
            y2={y}
            {...stylex.props(chartStyles.grid)}
          />
        </g>
      ))}
      <g transform={`translate(${left} 0)`}>
        {shape.bars.map(({ index, path, series }) => (
          <path
            key={`${series} ${index}`}
            data-slot="chat-chart-bar"
            d={path}
            {...stylex.props(
              chartStyles.mark,
              keyStyle(series),
              active !== null && active !== index && chartStyles.markBack
            )}
          />
        ))}
        {shape.bars.length > 0 && base !== undefined && (
          <line
            x1={0}
            x2={width}
            y1={base}
            y2={base}
            {...stylex.props(chartStyles.crosshair)}
          />
        )}
        {shape.lines.length > 0 && read !== undefined && (
          <line
            data-slot="chat-chart-crosshair"
            x1={read.x}
            x2={read.x}
            y1={0}
            y2={plotHeight}
            {...stylex.props(chartStyles.crosshair)}
          />
        )}
        {shape.lines.map(({ path, points, series }) => {
          const end = points.at(-1);
          const point = active === null ? undefined : points[active];
          return (
            <g key={series} {...stylex.props(keyStyle(series))}>
              <path
                data-slot="chat-chart-line"
                d={path}
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
              />
              {end !== undefined && (
                <circle
                  cx={end.x}
                  cy={end.y}
                  r={3.5}
                  stroke="currentColor"
                  strokeWidth={2}
                  {...stylex.props(chartStyles.hollow)}
                />
              )}
              {point !== undefined && (
                <circle
                  data-slot="chat-chart-point"
                  cx={point.x}
                  cy={point.y}
                  r={5}
                  fill="currentColor"
                  strokeWidth={2}
                  {...stylex.props(chartStyles.solid)}
                />
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
};

/** The series by name, each a button that shows or hides it. */
const Legend = ({
  hidden,
  names,
  onToggle,
}: {
  hidden: readonly number[];
  names: readonly string[];
  onToggle: (series: number) => void;
}) => {
  const { t } = useLingui();
  const alone = hidden.length === names.length - 1;
  return (
    <fieldset aria-label={t`Series shown`} {...stylex.props(styles.legend)}>
      {names.map((name, series) => {
        const shows = !hidden.includes(series);
        return (
          <button
            key={name}
            aria-disabled={shows && alone}
            aria-pressed={shows}
            onClick={() => {
              if (!(shows && alone)) {
                onToggle(series);
              }
            }}
            type="button"
            {...stylex.props(
              styles.name,
              focusRing,
              !shows && styles.nameHidden,
              shows && alone && styles.nameOnly
            )}
          >
            <span aria-hidden="true" {...stylex.props(tapTarget)} />
            <span
              data-slot={pictureParts.key}
              {...stylex.props(
                chartStyles.dot,
                keyStyle(series),
                !shows && chartStyles.dotHollow
              )}
            />
            {name}
          </button>
        );
      })}
    </fieldset>
  );
};

/** One series' value in the tooltip. */
const Reading = ({
  children,
  name,
  series,
}: {
  children: string;
  name: string;
  series: number;
}) => (
  <>
    <span {...stylex.props(chartStyles.dot, keyStyle(series))} />
    <span>{name}</span>
    <span {...stylex.props(styles.reading)}>{children}</span>
  </>
);

/** Lines may be read as bars, and a stack taken apart; only a chart written as a stack is one, as others may hold what makes no sum. */
const viewsOf = {
  line: ["line", "grouped-bar"],
  "grouped-bar": ["grouped-bar"],
  "stacked-bar": ["stacked-bar", "grouped-bar"],
} as const;

/** A chart of two to four series over the same points. */
export const SeriesChartView = ({
  arriving,
  chart,
}: {
  arriving: boolean;
  chart: SeriesChart;
}) => {
  const { t } = useLingui();
  const { ref, width } = useWidth();
  const [view, setView] = useState(chart.type);
  const [hidden, setHidden] = useState<number[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const { data, series: names, title, unit } = chart;
  const labels = data.map(({ label }) => label);
  const shown = names
    .map((_, series) => series)
    .filter((series) => !hidden.includes(series));
  const shape = seriesOf({
    labels,
    rows: data.map(({ values }) => values),
    shown,
    type: view,
    width,
    write: (values) => scaleWords(values, unit),
  });

  const end = data.length - 1;
  const read = active === null ? undefined : shape.points[active];
  const { label = "", values = [] } = data[active ?? end] ?? {};
  const readings = shown.map((series) => ({
    series,
    name: names[series] ?? "",
    value: withUnit(values[series] ?? 0, unit),
  }));
  // Only what is stacked makes a whole: revenue and expenses have no sum.
  const sum =
    view === "stacked-bar" && addsUp(unit) && shown.length > 1
      ? withUnit(
          shown.reduce((total, series) => total + (values[series] ?? 0), 0),
          unit
        )
      : undefined;
  const said = [
    ...readings.map(({ name, value }) => `${name} ${value}`),
    ...(sum === undefined ? [] : [t`Total ${sum}`]),
  ];

  const all = formatList(names);
  const first = labels[0] ?? "";
  const last = labels[end] ?? "";

  return (
    <ChartFrame
      arriving={arriving}
      chart={chart}
      copied={() => [
        // Columns of figures alike need their names.
        [t`Label`, ...names],
        ...data.map((point) => [point.label, ...point.values]),
      ]}
      onView={setView}
      picture={seriesBody(
        shape,
        labels,
        readings.map(({ name, series }) => ({ name, series }))
      )}
      summary={t`${all}, from ${first} to ${last}.`}
      table={{
        columns: [t`Label`, ...names],
        rows: data.map((point) => [
          point.label,
          ...point.values.map((value) => withUnit(value, unit)),
        ]),
      }}
      view={view}
      views={viewsOf[chart.type]}
      width={width}
    >
      <Legend
        hidden={hidden}
        names={names}
        onToggle={(series) => {
          setHidden(
            hidden.includes(series)
              ? hidden.filter((each) => each !== series)
              : [...hidden, series]
          );
        }}
      />
      <div ref={ref} {...stylex.props(chartStyles.plot, focusWithin)}>
        <Drawing active={active} shape={shape} />
        <ChartReader
          active={active}
          count={data.length}
          find={(x) => nearestTo(shape.points, x - shape.left)}
          label={title}
          onRead={setActive}
          rest={end}
          said={`${label}: ${said.join(", ")}`}
        />
        {read !== undefined && (
          <ChartTooltip
            label={label}
            width={width}
            x={shape.left + read.x}
            y={read.y}
          >
            <span {...stylex.props(styles.readings)}>
              {readings.map(({ name, series, value }) => (
                <Reading key={series} name={name} series={series}>
                  {value}
                </Reading>
              ))}
              {sum !== undefined && (
                <>
                  <span {...stylex.props(styles.sumName)}>{t`Total`}</span>
                  <span {...stylex.props(styles.reading)}>{sum}</span>
                </>
              )}
            </span>
          </ChartTooltip>
        )}
      </div>
      <ChartTicks labels={labels} left={shape.left} ticks={shape.ticks} />
    </ChartFrame>
  );
};
