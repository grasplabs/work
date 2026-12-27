import { Button } from "@grasp-os/ui/components/button";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import type { ActionStatus } from "@grasp-os/ui/hooks/use-action";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import {
  ChartColumnIcon,
  ChartLineIcon,
  CopyIcon,
  Icon,
  TableIcon,
} from "@grasp-os/ui/lib/icons";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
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
import { durations } from "@grasp-os/ui/lib/tokens.values";
import {
  announce,
  announceWork,
  useReducedMotion,
} from "@grasp-os/ui/lib/utils";
import {
  ChartBarDecreasingIcon,
  ChartColumnStackedIcon,
  ChartRingIcon,
} from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";

import { copyPicture, copyText } from "../copy.ts";
import { wait } from "../core/core.ts";
import { useGone } from "../hooks/use-gone.ts";
import { chartPicture, pictureParts } from "./chat-chart-picture.ts";
import type { PictureBody } from "./chat-chart-picture.ts";
import type { ChatChartData, ChatChartType } from "./chat-chart-schema.ts";
import { plotHeight, tableText } from "./chat-chart-shape.ts";
import type { PlotTick, TableCell } from "./chat-chart-shape.ts";

// What every chart of an answer has around its drawing: what it counts
// over its one figure, the ways to draw it, its sentence, its values said
// to a screen reader, and the buttons that copy it as a picture or as rows
// for a spreadsheet. And what the drawings share: the slider that reads
// them, the tooltip, and their colours.

const FORCED = media.forcedColors;

/** A chart's width until the page has laid it out. */
const firstWidth = 560;

const styles = stylex.create({
  chart: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
    width: "100%",
    maxWidth: "36rem",
  },
  // Keep the switch in place when the same parts are ranked as bars.
  donut: { maxWidth: "30rem" },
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
  tickStart: (room: number, x: number) => ({ left: x, maxWidth: room }),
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
  // While it is written: as tall as a plot, which takes its place.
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

/** What the drawings share. */
export const chartStyles = stylex.create({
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
  // A bar or a slice, which steps back while another is read.
  mark: {
    fill: "currentColor",
    transitionProperty: "fill-opacity",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  markBack: { fillOpacity: 0.42 },
  // A part's or a series' colour, beside its name.
  dot: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: 8,
    height: 8,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderStyle: "solid",
    borderColor: "currentColor",
    backgroundColor: "currentColor",
    forcedColorAdjust: "none",
  },
  dotHollow: { backgroundColor: "transparent" },
});

// The colours that tell parts or series apart, in order: the chart's own,
// then five turned from its hue, so they follow the theme and the accent.
// They were worked out over every theme and accent in both modes: two that
// touch, and any two of the first four, stay apart also for a reader who
// tells red from green poorly, and each stands out from the card. A name
// and a value always stand beside them, so none is told by colour alone.
const keyStyles = stylex.create({
  first: {
    color: {
      default: `light-dark(${colors.progressBg}, ${colors.primary})`,
      [FORCED]: "CanvasText",
    },
  },
  second: {
    color: {
      default: `light-dark(oklch(from ${colors.progressBg} 0.58 0.14 calc(h + 71)), oklch(from ${colors.primary} 0.59 0.12 calc(h + 151)))`,
      [FORCED]: "CanvasText",
    },
  },
  third: {
    color: {
      default: `light-dark(oklch(from ${colors.progressBg} 0.68 0.12 calc(h + 229)), oklch(from ${colors.primary} 0.67 0.12 calc(h + 325)))`,
      [FORCED]: "CanvasText",
    },
  },
  fourth: {
    color: {
      default: `light-dark(oklch(from ${colors.progressBg} 0.54 0.13 calc(h + 182)), oklch(from ${colors.primary} 0.78 0.13 calc(h + 153)))`,
      [FORCED]: "CanvasText",
    },
  },
  fifth: {
    color: {
      default: `light-dark(oklch(from ${colors.progressBg} 0.51 0.13 calc(h + 278)), oklch(from ${colors.primary} 0.79 0.13 calc(h + 276)))`,
      [FORCED]: "CanvasText",
    },
  },
  sixth: {
    color: {
      default: `light-dark(oklch(from ${colors.progressBg} 0.68 0.09 calc(h + 27)), oklch(from ${colors.primary} 0.59 0.13 calc(h + 267)))`,
      [FORCED]: "CanvasText",
    },
  },
});

const keys = [
  keyStyles.first,
  keyStyles.second,
  keyStyles.third,
  keyStyles.fourth,
  keyStyles.fifth,
  keyStyles.sixth,
] as const;

/** The colour of the part or the series at `index`. */
export const keyStyle = (index: number) => keys[index] ?? keyStyles.sixth;

/** The width of the element `ref` is given to, as the page lays it out. */
export const useWidth = () => {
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

/**
 * Reads the drawing it lies over: the pointer reads what `find` finds
 * where it is, the arrow keys one point after the other from `rest`, and
 * Escape puts the reading away.
 */
export const ChartReader = ({
  active,
  count,
  find,
  label,
  onRead,
  rest,
  said,
}: {
  active: number | null;
  count: number;
  /** The point at a place of the drawing, in CSS pixels from its top left. */
  find: (x: number, y: number) => number | null;
  label: string;
  onRead: (index: number | null) => void;
  /** The point the keys start at. */
  rest: number;
  /** The point it reads, or would read first, in words. */
  said: string;
}) => {
  const follow = (event: PointerEvent<HTMLInputElement>) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    onRead(find(event.clientX - left, event.clientY - top));
  };
  return (
    <input
      aria-label={label}
      aria-valuetext={said}
      max={count - 1}
      min={0}
      onBlur={() => {
        onRead(null);
      }}
      onChange={(event) => {
        onRead(Number(event.currentTarget.value));
      }}
      onFocus={() => {
        onRead(active ?? rest);
      }}
      onKeyDown={(event) => {
        // Escape puts the reading away, and only that, while it shows.
        if (event.key === "Escape" && active !== null) {
          event.preventDefault();
          event.stopPropagation();
          onRead(null);
        }
      }}
      onPointerDown={follow}
      onPointerLeave={() => {
        onRead(null);
      }}
      onPointerMove={follow}
      step={1}
      type="range"
      value={active ?? rest}
      {...stylex.props(styles.range)}
    />
  );
};

/** What the point being read says, beside it: its name over its value or values. */
export const ChartTooltip = ({
  children,
  label,
  width,
  x,
  y,
}: {
  children: ReactNode;
  label: string;
  /** How wide the drawing is that it must stay inside. */
  width: number;
  x: number;
  y: number;
}) => (
  <div
    aria-hidden="true"
    data-slot="chat-chart-tooltip"
    {...stylex.props(styles.tooltip, styles.tooltipAt(x, y, width, plotHeight))}
  >
    <span {...stylex.props(styles.tooltipLabel)}>{label}</span>
    {children}
  </div>
);

const tickStyle = ({ at, room, x }: PlotTick, left: number) => {
  if (at === "middle") {
    return styles.tickMiddle(room, left + x);
  }
  return at === "start" ? styles.tickStart(room, left) : styles.tickEnd(room);
};

/** The points' names under a plot that starts at `left`. */
export const ChartTicks = ({
  labels,
  left = 0,
  ticks,
}: {
  labels: readonly string[];
  left?: number;
  ticks: readonly PlotTick[];
}) => (
  <div aria-hidden="true" {...stylex.props(styles.ticks)}>
    {ticks.map((tick) => (
      <span
        key={tick.index}
        data-slot="chat-chart-tick"
        {...stylex.props(styles.tick, tickStyle(tick, left))}
      >
        {labels[tick.index]}
      </span>
    ))}
  </div>
);

// A Button announces its promise's result even after it unmounts. Keep the
// status here so a copy still in its spinner beat goes quiet with the chart.
const CopyChart = ({ copy }: { copy: () => Promise<void> }) => {
  const { t } = useLingui();
  const { loading } = useI18n().action;
  const reduced = useReducedMotion();
  const gone = useGone();
  const [status, setStatus] = useState<ActionStatus>("idle");
  const success = t`Copied`;
  const error = t`Not copied`;
  useEffect(() => {
    if (status === "loading") {
      return announceWork(loading, false);
    }
    const timer =
      status === "idle"
        ? undefined
        : setTimeout(() => {
            setStatus("idle");
          }, durations.hold);
    return () => {
      clearTimeout(timer);
    };
  }, [loading, status]);

  const press = async () => {
    if (status !== "idle") {
      return;
    }
    const left = gone();
    const beat = new AbortController();
    setStatus("loading");
    try {
      // Write within the press. A slow copy takes no extra time.
      await Promise.all([
        copy(),
        reduced
          ? undefined
          : wait(durations.ui, AbortSignal.any([left, beat.signal])),
      ]);
      if (!left.aborted) {
        setStatus("success");
        announce(success);
      }
    } catch {
      beat.abort();
      if (!left.aborted) {
        setStatus("error");
        announce(error);
        throw new Error(error);
      }
    }
  };

  return (
    <Button
      errorText={error}
      onClick={press}
      size="sm"
      status={status}
      successText={success}
      variant="outline"
    >
      <Icon icon={CopyIcon} />
      {t`Copy chart`}
    </Button>
  );
};

/** A chart of an answer around its drawing, `children`. */
export const ChartFrame = <View extends ChatChartType>({
  arriving,
  chart,
  children,
  copied,
  onView,
  picture,
  summary,
  table,
  view,
  views,
  width,
}: {
  /** The answer is being written: the chart fades in. */
  arriving: boolean;
  chart: ChatChartData;
  children: ReactNode;
  /** Its values as rows for a spreadsheet. */
  copied: () => TableCell[][];
  onView: (view: View) => void;
  /** Its drawing, as a picture draws it. */
  picture: PictureBody;
  /** What stands out in it, for a screen reader. */
  summary: string;
  /** Every value, for a screen reader, each row its name first. */
  table: { columns: string[]; rows: string[][] };
  /** How it is drawn now, of the ways it can be; one way alone has no switch. */
  view: View;
  views: readonly View[];
  /** How wide the drawing is. */
  width: number;
}) => {
  const { i18n, t } = useLingui();
  const summaryId = useId();
  const figure = useRef<HTMLElement>(null);
  const { caption, headline, title } = chart;
  const ways = {
    area: { icon: ChartLineIcon, name: t`Area` },
    bar: { icon: ChartColumnIcon, name: t`Bars` },
    donut: { icon: ChartRingIcon, name: t`Donut` },
    "horizontal-bar": { icon: ChartBarDecreasingIcon, name: t`Ranking` },
    line: { icon: ChartLineIcon, name: t`Lines` },
    "grouped-bar": { icon: ChartColumnIcon, name: t`Grouped bars` },
    "stacked-bar": { icon: ChartColumnStackedIcon, name: t`Stacked bars` },
  };

  return (
    <div
      data-slot="chat-chart"
      {...stylex.props(
        styles.chart,
        chart.type === "donut" && styles.donut,
        arriving && fadeIn
      )}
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
          {views.length > 1 && (
            <ToggleGroup
              aria-label={t`Chart type`}
              onValueChange={([pressed]) => {
                // Pressing the one that shows lifts it: the chart stays as it is.
                const next = views.find((way) => way === pressed);
                if (next !== undefined) {
                  onView(next);
                }
              }}
              size="xs"
              style={styles.toggle}
              value={[view]}
            >
              {views.map((way) => (
                <ToggleGroupItem
                  key={way}
                  aria-label={ways[way].name}
                  value={way}
                >
                  <Icon icon={ways[way].icon} />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
        </div>
        {children}
        {caption !== undefined && (
          <p data-slot="chat-chart-caption" {...stylex.props(styles.caption)}>
            {caption}
          </p>
        )}
        <div {...stylex.props(visuallyHidden)}>
          <p id={summaryId}>{summary}</p>
          <table>
            <caption>{title}</caption>
            <thead>
              <tr>
                {table.columns.map((column, index) => (
                  // A series may be named as another column is.
                  <th key={index} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map(([label, ...values], index) => (
                // Two points may share a label, and two values be the same.
                <tr key={index}>
                  <th scope="row">{label}</th>
                  {values.map((value, column) => (
                    <td key={column}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
      <div {...stylex.props(styles.actions)}>
        <CopyChart
          copy={async () => {
            if (figure.current === null) {
              throw new Error("The chart is gone");
            }
            await copyPicture(
              chartPicture(figure.current, chart, width, picture)
            );
          }}
        />
        <Button
          errorText={t`Not copied`}
          onClick={async () => {
            if (!(await copyText(tableText(copied(), i18n.locale)))) {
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

/** The room of a chart still being written, `children` where its drawing will be. */
export const ChartRoom = ({ children }: { children: ReactNode }) => (
  <div
    aria-busy="true"
    data-slot="chat-chart-waiting"
    {...stylex.props(styles.chart)}
  >
    <div {...stylex.props(styles.figure)}>
      <div {...stylex.props(styles.waitingHead)} />
      <output {...stylex.props(styles.waiting, styles.waitingPlot(plotHeight))}>
        {children}
      </output>
      <div {...stylex.props(styles.ticks)} />
    </div>
    <div {...stylex.props(styles.waitingActions)} />
  </div>
);
