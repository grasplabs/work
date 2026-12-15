import { Button } from "@grasp-os/ui/components/button";
import type { MarkdownCodeBlock } from "@grasp-os/ui/components/markdown";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ChartColumnIcon,
  ChartLineIcon,
  CopyIcon,
  Icon,
  TableIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn, focusWithin, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";

import { copyPicture, copyText } from "../copy.ts";
import { formatMeasure } from "../format.ts";
import { chartPicture, pictureParts } from "./chat-chart-picture.ts";
import { parseChatChart } from "./chat-chart-schema.ts";
import type { ChatChartData, ChatChartType } from "./chat-chart-schema.ts";
import {
  nearestTo,
  plotHeight,
  plotOf,
  tableText,
} from "./chat-chart-shape.ts";
import type { PlotShape, PlotTick } from "./chat-chart-shape.ts";

// A `chart` code block of an answer, drawn in its place: what it counts
// over its one figure, the values as an area or as bars, and a way to copy
// it as a picture or as rows for a spreadsheet. Only the highest and the
// lowest value are written on it; the pointer or the arrow keys read the
// others. Its colour is the one that marks progress, so it follows the
// theme. A block that holds no chart stays the code it is.

const FORCED = media.forcedColors;

/** Its width until the page has laid it out. */
const firstWidth = 560;

const styles = stylex.create({
  chart: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  figure: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    boxSizing: "border-box",
    minWidth: 0,
    margin: 0,
    padding: space["5"],
    color: colors.foreground,
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    fontFamily: font.sans,
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space["4"],
  },
  words: { minWidth: 0, overflowWrap: "anywhere" },
  title: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  headline: {
    margin: 0,
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightSemibold,
    fontVariantNumeric: "tabular-nums",
    letterSpacing: font.trackingTitle,
  },
  toggle: { flexShrink: 0 },
  // The points run left to right on any page.
  plot: {
    position: "relative",
    direction: "ltr",
    borderRadius: radius.sm,
    cornerShape: radius.shape,
  },
  // The line's and the bars' colour: the deep tone that reads on a light
  // ground, the vivid one on a dark ground.
  drawing: {
    display: "block",
    width: "100%",
    overflow: "visible",
    color: {
      default: `light-dark(${colors.progressBg}, ${colors.primary})`,
      [FORCED]: "CanvasText",
    },
  },
  grid: {
    stroke: { default: colors.border, [FORCED]: "GrayText" },
    strokeWidth: size.hairline,
    shapeRendering: "crispEdges",
  },
  crosshair: {
    stroke: { default: colors.mutedForeground, [FORCED]: "CanvasText" },
    strokeWidth: size.hairline,
    strokeOpacity: 0.6,
    shapeRendering: "crispEdges",
  },
  hollow: { fill: { default: colors.card, [FORCED]: "Canvas" } },
  solid: { stroke: { default: colors.card, [FORCED]: "Canvas" } },
  // Every bar a step back from the highest, or from the one being read.
  bar: {
    fill: "currentColor",
    fillOpacity: 0.72,
    transitionProperty: "fill-opacity",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  barFull: { fillOpacity: 1 },
  barBack: { fillOpacity: 0.42 },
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
  // Over the drawing, unseen: it takes the keys, the pointer and a finger,
  // and says each point to a screen reader.
  range: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "crosshair",
    touchAction: "pan-y",
    appearance: "none",
  },
  // Damsko's own chart tooltip's look.
  tooltip: {
    position: "absolute",
    zIndex: 1,
    boxSizing: "border-box",
    width: "max-content",
    padding: size.tooltipPadding,
    borderWidth: { default: 0, [FORCED]: size.hairline },
    borderStyle: "solid",
    borderColor: "CanvasText",
    color: colors.tooltipForeground,
    backgroundColor: `oklch(from ${colors.tooltip} l c h / 1)`,
    boxShadow: shadow.sm,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    overflowWrap: "anywhere",
    pointerEvents: "none",
  },
  tooltipLabel: { display: "block", color: colors.tooltipMutedForeground },
  tooltipValue: {
    display: "block",
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
  },
  // Beside the point, on the side with more room, so it never covers what
  // it names and never leaves the plot: at the plot's top its top is at the
  // point, at the foot its foot.
  tooltipAt: (x: number, y: number, width: number, height: number) => ({
    top: y,
    left: x <= width / 2 ? x + 12 : null,
    right: x <= width / 2 ? null : width - x + 12,
    maxWidth: Math.max(x, width - x) - 12,
    transform: `translateY(${(-100 * y) / height}%)`,
  }),
  ticks: {
    position: "relative",
    direction: "ltr",
    height: font.textXsLine,
    marginBlockStart: `calc(${space["2"]} - ${space["4"]})`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  tick: {
    position: "absolute",
    top: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tickStart: (room: number) => ({ left: 0, maxWidth: room }),
  tickMiddle: (room: number, x: number) => ({
    left: x,
    maxWidth: room,
    transform: "translateX(-50%)",
  }),
  tickEnd: (room: number) => ({ right: 0, maxWidth: room }),
  caption: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textWrap: "pretty",
    overflowWrap: "anywhere",
  },
  actions: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  // While it is written: as tall as the chart that takes its place.
  waiting: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    boxShadow: `inset 0 calc(-1 * ${size.hairline}) 0 ${colors.border}`,
  },
  waitingPlot: (height: number) => ({ height }),
  waitingHead: {
    height: `calc(${font.textSmLine} + ${font.headingMdLine})`,
  },
  waitingActions: { height: size.controlSm },
});

/** The width of the element `ref` is given to, as the page lays it out. */
const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(firstWidth);
  useLayoutEffect(() => {
    const element = ref.current;
    const measure = () => {
      if (element !== null && element.clientWidth > 0) {
        setWidth(element.clientWidth);
      }
    };
    measure();
    const watch = new ResizeObserver(measure);
    if (element !== null) {
      watch.observe(element);
    }
    return () => {
      watch.disconnect();
    };
  }, []);
  return { ref, width };
};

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
      {...stylex.props(styles.drawing)}
    >
      {shape.grid.map((x) => (
        <line
          key={x}
          data-slot="chat-chart-grid"
          x1={x}
          x2={x}
          y1={0}
          y2={plotHeight}
          {...stylex.props(styles.grid)}
        />
      ))}
      <line
        data-slot={pictureParts.base}
        x1={0}
        x2={width}
        y1={foot}
        y2={foot}
        {...stylex.props(styles.grid)}
      />
      {read !== undefined && (
        <line
          data-slot="chat-chart-crosshair"
          x1={read.x}
          x2={read.x}
          y1={0}
          y2={plotHeight}
          {...stylex.props(styles.crosshair)}
        />
      )}
      {shape.bars.map((bar, index) => (
        <path
          // Each bar stands at its place: two may hold the same value.
          key={index}
          data-slot="chat-chart-bar"
          d={bar}
          {...stylex.props(
            styles.bar,
            active === null
              ? index === shape.peak && styles.barFull
              : [styles.barBack, index === active && styles.barFull]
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
              {...stylex.props(styles.hollow)}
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
              {...stylex.props(styles.solid)}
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

/** The currency a unit names, by its sign or its code. */
const currencies = new Map([
  ["€", "EUR"],
  ["EUR", "EUR"],
  ["$", "USD"],
  ["USD", "USD"],
  ["£", "GBP"],
  ["GBP", "GBP"],
]);

const tickStyle = ({ at, room, x }: PlotTick) => {
  if (at === "middle") {
    return styles.tickMiddle(room, x);
  }
  return at === "start" ? styles.tickStart(room) : styles.tickEnd(room);
};

/**
 * A value with its unit: money as the page's language writes it ("€100",
 * "100 €"), "%" and "°" where the figure ends, a word a space on.
 */
const withUnit = (value: number, unit: string | undefined): string => {
  const currency = unit === undefined ? undefined : currencies.get(unit);
  if (currency !== undefined) {
    return formatMeasure(value, currency);
  }
  const figure = formatMeasure(value);
  if (unit === undefined) {
    return figure;
  }
  return /^[%‰°]/u.test(unit) ? `${figure}${unit}` : `${figure}\u00A0${unit}`;
};

/** A chart in an answer; `arriving` while the answer is being written, where it fades in. */
export const ChatChart = ({
  chart,
  arriving = false,
}: {
  chart: ChatChartData;
  arriving?: boolean;
}) => {
  const { i18n, t } = useLingui();
  const summaryId = useId();
  const figure = useRef<HTMLElement>(null);
  const { ref, width } = useWidth();
  const [type, setType] = useState<ChatChartType>(chart.type);
  const [active, setActive] = useState<number | null>(null);
  const { caption, data, headline, title, unit } = chart;
  const values = data.map(({ value }) => value);
  const shape = plotOf(values, type, width, (value) => formatMeasure(value));

  const said = (index: number) => {
    const point = data[index] ?? { label: "", value: 0 };
    return { label: point.label, value: withUnit(point.value, unit) };
  };
  const spoken = (index: number) => {
    const { label, value } = said(index);
    return `${value} (${label})`;
  };
  const first = spoken(0);
  const last = spoken(data.length - 1);
  const highest = spoken(shape.peak);
  const lowest = spoken(values.indexOf(Math.min(...values)));
  const read = active === null ? undefined : shape.points[active];
  const reading = said(active ?? data.length - 1);

  const follow = (event: PointerEvent<HTMLInputElement>) => {
    const { left } = event.currentTarget.getBoundingClientRect();
    setActive(nearestTo(shape.points, event.clientX - left));
  };

  return (
    <div
      data-slot="chat-chart"
      {...stylex.props(styles.chart, arriving && fadeIn)}
    >
      <figure
        ref={figure}
        aria-describedby={summaryId}
        aria-label={title}
        {...stylex.props(styles.figure)}
      >
        <div {...stylex.props(styles.head)}>
          <div {...stylex.props(styles.words)}>
            <p data-slot={pictureParts.title} {...stylex.props(styles.title)}>
              {title}
            </p>
            {headline !== undefined && (
              <p
                data-slot="chat-chart-headline"
                {...stylex.props(styles.headline)}
              >
                {headline}
              </p>
            )}
          </div>
          <ToggleGroup
            aria-label={t`Chart type`}
            onValueChange={([next]) => {
              // Pressing the one that shows lifts it: the chart stays as it is.
              if (next === "area" || next === "bar") {
                setType(next);
              }
            }}
            size="xs"
            style={styles.toggle}
            value={[type]}
          >
            <ToggleGroupItem aria-label={t`Area`} value="area">
              <Icon icon={ChartLineIcon} />
            </ToggleGroupItem>
            <ToggleGroupItem aria-label={t`Bars`} value="bar">
              <Icon icon={ChartColumnIcon} />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div ref={ref} {...stylex.props(styles.plot, focusWithin)}>
          <Drawing active={active} shape={shape} />
          <input
            aria-describedby={summaryId}
            aria-label={title}
            aria-valuetext={`${reading.label}: ${reading.value}`}
            max={data.length - 1}
            min={0}
            onBlur={() => {
              setActive(null);
            }}
            onChange={(event) => {
              setActive(Number(event.currentTarget.value));
            }}
            onFocus={() => {
              setActive(active ?? data.length - 1);
            }}
            onKeyDown={(event) => {
              // Escape puts the reading away, and only that, while it shows.
              if (event.key === "Escape" && active !== null) {
                event.preventDefault();
                event.stopPropagation();
                setActive(null);
              }
            }}
            onPointerDown={follow}
            onPointerLeave={() => {
              setActive(null);
            }}
            onPointerMove={follow}
            step={1}
            type="range"
            value={active ?? data.length - 1}
            {...stylex.props(styles.range)}
          />
          {read !== undefined && (
            <div
              aria-hidden="true"
              data-slot="chat-chart-tooltip"
              {...stylex.props(
                styles.tooltip,
                styles.tooltipAt(read.x, read.y, width, plotHeight)
              )}
            >
              <span {...stylex.props(styles.tooltipLabel)}>
                {reading.label}
              </span>
              <span {...stylex.props(styles.tooltipValue)}>
                {reading.value}
              </span>
            </div>
          )}
        </div>
        <div aria-hidden="true" {...stylex.props(styles.ticks)}>
          {shape.ticks.map((tick) => (
            <span
              key={tick.at}
              data-slot="chat-chart-tick"
              {...stylex.props(styles.tick, tickStyle(tick))}
            >
              {data[tick.index]?.label}
            </span>
          ))}
        </div>
        {caption !== undefined && (
          <p data-slot="chat-chart-caption" {...stylex.props(styles.caption)}>
            {caption}
          </p>
        )}
        <div {...stylex.props(visuallyHidden)}>
          <p id={summaryId}>
            {t`From ${first} to ${last}. Highest: ${highest}. Lowest: ${lowest}.`}
          </p>
          <table>
            <caption>{title}</caption>
            <thead>
              <tr>
                <th scope="col">{t`Label`}</th>
                <th scope="col">{t`Value`}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((point, index) => (
                // Two points may share a label.
                <tr key={index}>
                  <th scope="row">{point.label}</th>
                  <td>{withUnit(point.value, unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
      <div {...stylex.props(styles.actions)}>
        <Button
          errorText={t`Not copied`}
          onClick={async () => {
            if (figure.current !== null) {
              await copyPicture(chartPicture(figure.current, chart, shape));
            }
          }}
          size="sm"
          successText={t`Copied`}
          variant="outline"
        >
          <Icon icon={CopyIcon} />
          {t`Copy chart`}
        </Button>
        <Button
          errorText={t`Not copied`}
          onClick={async () => {
            if (!(await copyText(tableText(data, i18n.locale)))) {
              throw new Error("The clipboard refused the rows");
            }
          }}
          size="sm"
          successText={t`Copied`}
          variant="outline"
        >
          <Icon icon={TableIcon} />
          {t`Copy data`}
        </Button>
      </div>
    </div>
  );
};

/** A chart still being written: its room, and that it is being drawn, never its JSON. */
const ChartWaiting = () => {
  const { t } = useLingui();
  return (
    <div
      aria-busy="true"
      data-slot="chat-chart-waiting"
      {...stylex.props(styles.chart)}
    >
      <div {...stylex.props(styles.figure)}>
        <div {...stylex.props(styles.waitingHead)} />
        <output
          {...stylex.props(styles.waiting, styles.waitingPlot(plotHeight))}
        >
          <Shimmer>{t`Drawing chart…`}</Shimmer>
        </output>
        <div {...stylex.props(styles.ticks)} />
      </div>
      <div {...stylex.props(styles.waitingActions)} />
    </div>
  );
};

/**
 * A `chart` block of the agent's words as its chart; any other block, one
 * that holds no chart, and one an answer stopped in the middle of, are
 * left to Markdown, which shows their code.
 */
export const answerChart = ({
  closed,
  code,
  lang,
  streaming,
}: MarkdownCodeBlock): ReactNode => {
  if (lang !== "chart") {
    return undefined;
  }
  if (!closed) {
    return streaming ? <ChartWaiting /> : undefined;
  }
  const chart = parseChatChart(code);
  return chart === undefined ? undefined : (
    <ChatChart arriving={streaming} chart={chart} />
  );
};
