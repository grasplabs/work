import { focusWithin } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatPercent } from "../format.ts";
import {
  ChartFrame,
  ChartReader,
  chartStyles,
  keyStyle,
  useWidth,
} from "./chat-chart-frame.tsx";
import {
  figureSize,
  partAt,
  ringOf,
  ringRoom,
  ringSide,
  sharesOf,
  trackBars,
} from "./chat-chart-parts-shape.ts";
import type { TrackBar } from "./chat-chart-parts-shape.ts";
import { pictureParts, rankingBody, ringBody } from "./chat-chart-picture.ts";
import type { PartRow } from "./chat-chart-picture.ts";
import type { PartsChart } from "./chat-chart-schema.ts";
import { addsUp, unitWord, withSign, withUnit } from "./chat-chart-unit.ts";

// The parts of a whole round a ring, its sum in the middle, with each part
// named beside it; or things ranked, the largest first, each over a bar as
// long as its value. A part's share stands beside its value, unless the
// values are no parts of a sum (rates, or one below zero).

const FORCED = media.forcedColors;

/** Narrower than this, the parts' names stand under the ring. */
const sideBySide = 400;

const styles = stylex.create({
  parts: {
    display: "flex",
    alignItems: "center",
    gap: space["8"],
    minWidth: 0,
  },
  partsNarrow: { flexDirection: "column", gap: space["5"] },
  ring: {
    position: "relative",
    flexShrink: 0,
    direction: "ltr",
    borderRadius: radius.full,
  },
  ringSize: (side: number) => ({ width: side, height: side }),
  middle: {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center",
    pointerEvents: "none",
  },
  sum: {
    lineHeight: 1.25,
    fontWeight: font.weightSemibold,
    fontVariantNumeric: "tabular-nums",
    letterSpacing: font.trackingTitle,
    whiteSpace: "nowrap",
  },
  sumSize: (fontSize: number) => ({ fontSize }),
  under: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  underRoom: (room: number) => ({ maxWidth: room }),
  list: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto auto",
    flexGrow: 1,
    columnGap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    width: "100%",
    margin: 0,
    padding: 0,
    listStyle: "none",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontVariantNumeric: "tabular-nums",
  },
  ranking: { rowGap: space["5"] },
  row: {
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
  },
  part: {
    paddingBlock: space["1"],
    transitionProperty: "opacity",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  partBack: { opacity: 0.56 },
  ranked: { rowGap: space["2"] },
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rank: { color: colors.mutedForeground },
  value: { textAlign: "end", fontWeight: font.weightMedium },
  // Without a share beside it, it stands at the end.
  valueAlone: { gridColumn: "3 / -1" },
  share: {
    minWidth: "5ch",
    textAlign: "end",
    color: colors.mutedForeground,
  },
  track: {
    position: "relative",
    gridColumn: "1 / -1",
    height: 3,
    overflow: "hidden",
    borderRadius: radius.full,
    backgroundColor: { default: colors.progressTrack, [FORCED]: "Canvas" },
    outlineWidth: { default: 0, [FORCED]: size.hairline },
    outlineStyle: "solid",
    outlineColor: "GrayText",
  },
  bar: {
    position: "absolute",
    insetBlock: 0,
    borderRadius: radius.full,
    backgroundColor: "currentColor",
    forcedColorAdjust: "none",
  },
  barAt: (from: string, length: string) => ({
    insetInlineStart: from,
    width: length,
  }),
});

const percentOf = (part: number): string => `${part * 100}%`;

/** A part's name, its value, and its share when it has one. */
const Words = ({ row: { label, share, value } }: { row: PartRow }) => (
  <>
    <span title={label} {...stylex.props(styles.name)}>
      {label}
    </span>
    <span
      {...stylex.props(styles.value, share === undefined && styles.valueAlone)}
    >
      {value}
    </span>
    {share !== undefined && (
      <span {...stylex.props(styles.share)}>{share}</span>
    )}
  </>
);

/** The ring and its parts' names: the pointer over either reads the part in both. */
const Ring = ({
  active,
  middle,
  narrow,
  onRead,
  paths,
  rows,
  shares,
  title,
}: {
  active: number | null;
  /** What stands inside the ring: the sum, or the part being read. */
  middle: { figure: string; under: string };
  narrow: boolean;
  onRead: (index: number | null) => void;
  paths: readonly string[];
  rows: readonly PartRow[];
  shares: readonly number[];
  title: string;
}) => {
  const { label = "", share, value = "" } = rows[active ?? 0] ?? {};
  return (
    <div {...stylex.props(styles.parts, narrow && styles.partsNarrow)}>
      <div
        {...stylex.props(styles.ring, styles.ringSize(ringSide), focusWithin)}
      >
        <svg
          aria-hidden="true"
          data-slot={pictureParts.plot}
          height={ringSide}
          {...stylex.props(chartStyles.drawing)}
        >
          {paths.map((path, index) => (
            <path
              // Each part stands at its place: two may share a name.
              key={index}
              d={path}
              data-slot="chat-chart-slice"
              {...stylex.props(
                chartStyles.mark,
                keyStyle(index),
                active !== null && active !== index && chartStyles.markBack
              )}
            />
          ))}
        </svg>
        <div
          aria-hidden="true"
          data-slot="chat-chart-middle"
          {...stylex.props(styles.middle)}
        >
          <span
            {...stylex.props(
              styles.sum,
              styles.sumSize(figureSize(middle.figure))
            )}
          >
            {middle.figure}
          </span>
          <span {...stylex.props(styles.under, styles.underRoom(ringRoom))}>
            {middle.under}
          </span>
        </div>
        <ChartReader
          active={active}
          count={rows.length}
          find={(x, y) => partAt(shares, x, y)}
          label={title}
          onRead={onRead}
          rest={0}
          said={`${label}: ${value}${share === undefined ? "" : ` (${share})`}`}
        />
      </div>
      <ul aria-hidden="true" {...stylex.props(styles.list)}>
        {rows.map((row, index) => (
          <li
            key={index}
            data-slot="chat-chart-part"
            onPointerEnter={() => {
              onRead(index);
            }}
            onPointerLeave={() => {
              onRead(null);
            }}
            {...stylex.props(
              styles.row,
              styles.part,
              active !== null && active !== index && styles.partBack
            )}
          >
            <span
              data-slot={pictureParts.key}
              {...stylex.props(chartStyles.dot, keyStyle(index))}
            />
            <Words row={row} />
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The rows, the largest first, each over its bar. */
const Ranking = ({
  bars,
  rows,
}: {
  bars: readonly TrackBar[];
  rows: readonly PartRow[];
}) => (
  <ol aria-hidden="true" {...stylex.props(styles.list, styles.ranking)}>
    {rows.map((row, index) => {
      const { from, length } = bars[index] ?? { from: 0, length: 0 };
      return (
        <li
          key={index}
          data-slot="chat-chart-ranked"
          {...stylex.props(styles.row, styles.ranked)}
        >
          <span {...stylex.props(styles.rank)}>{`#${index + 1}`}</span>
          <Words row={row} />
          <div data-slot={pictureParts.track} {...stylex.props(styles.track)}>
            <div
              data-slot={pictureParts.key}
              {...stylex.props(
                styles.bar,
                keyStyle(0),
                styles.barAt(percentOf(from), percentOf(length))
              )}
            />
          </div>
        </li>
      );
    })}
  </ol>
);

/** A ring may be ranked too; a ranking may be of things that make no whole, so it stays one. */
const viewsOf = {
  donut: ["donut", "horizontal-bar"],
  "horizontal-bar": ["horizontal-bar"],
} as const;

/** A chart of the parts of a whole, or of things ranked. */
export const PartsChartView = ({
  arriving,
  chart,
}: {
  arriving: boolean;
  chart: PartsChart;
}) => {
  const { t } = useLingui();
  const { ref, width } = useWidth();
  const [view, setView] = useState(chart.type);
  const [active, setActive] = useState<number | null>(null);
  const { title, unit } = chart;
  const ranked = chart.data.toSorted((one, other) => other.value - one.value);
  const data = view === "donut" ? chart.data : ranked;
  const values = data.map(({ value }) => value);
  const shares = sharesOf(values);
  // A ring's parts are always drawn as shares, and written as shares only
  // where the values add up.
  const written = addsUp(unit) ? shares : undefined;
  const rows = data.map(({ label, value }, index): PartRow => {
    const share = written?.[index];
    return {
      label,
      value: withSign(value, unit),
      share: share === undefined ? undefined : formatPercent(share, 1),
    };
  });
  const bars = trackBars(values);
  const paths = ringOf(shares ?? []);
  const narrow = width < sideBySide;
  const sum = values.reduce((total, value) => total + value, 0);
  // Rates have no sum: the middle stays empty until one is read.
  const whole = addsUp(unit)
    ? { figure: withSign(sum, unit), under: unitWord(unit) ?? t`Total` }
    : { figure: "", under: "" };
  const reading = active === null ? undefined : rows[active];

  const spoken = (index: number) => {
    const { label, value } = ranked.at(index) ?? { label: "", value: 0 };
    return `${withUnit(value, unit)} (${label})`;
  };
  const largest = spoken(0);
  const smallest = spoken(-1);
  const total = withUnit(sum, unit);

  return (
    <ChartFrame
      arriving={arriving}
      chart={chart}
      copied={() =>
        data.map(({ label, value }, index) => {
          const share = written?.[index];
          return share === undefined
            ? [label, value]
            : [label, value, { share }];
        })
      }
      onView={(next) => {
        setActive(null);
        setView(next);
      }}
      picture={
        view === "donut"
          ? ringBody({ middle: whole, narrow, paths, rows })
          : rankingBody(rows, bars)
      }
      summary={
        written === undefined
          ? t`Largest: ${largest}. Smallest: ${smallest}.`
          : t`Total: ${total}. Largest: ${largest}. Smallest: ${smallest}.`
      }
      table={{
        columns: [
          t`Label`,
          t`Value`,
          ...(written === undefined
            ? []
            : [
                t({ context: "Part of a whole, in percent", message: "Share" }),
              ]),
        ],
        rows: data.map(({ label, value }, index) => {
          const share = rows[index]?.share;
          return [
            label,
            withUnit(value, unit),
            ...(share === undefined ? [] : [share]),
          ];
        }),
      }}
      view={view}
      views={viewsOf[chart.type]}
      width={width}
    >
      <div ref={ref}>
        {view === "donut" ? (
          <Ring
            active={active}
            middle={
              reading === undefined
                ? whole
                : { figure: reading.value, under: reading.label }
            }
            narrow={narrow}
            onRead={setActive}
            paths={paths}
            rows={rows}
            shares={shares ?? []}
            title={title}
          />
        ) : (
          <Ranking bars={bars} rows={rows} />
        )}
      </div>
    </ChartFrame>
  );
};
