/**
 * The pieces the results, the version comparison and an interview draw
 * their figures with, so all read the same: a list of figures under a small
 * heading, each value with what it rests on, and meters on a fixed scale.
 * A meter's track is always the whole scale (100 points, or all measured
 * time), never the largest value shown, so 83 / 100 fills 83% of it.
 */
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { PartNote } from "../admin/page-part.tsx";
import { formatList, plural } from "../admin/words.ts";
import type { Cell } from "./comparison.ts";

const styles = stylex.create({
  group: { display: "grid", gap: space["2"], minWidth: 0 },
  // Terms in one column, values in a right-aligned one, so every row of a
  // group and the same row across the variant cards scan alike. The value
  // column takes what its longest value needs up to half the width, and the
  // terms always keep the rest: a long value wraps, never the term letter by
  // letter. The two shares and the gap fit down to about 10rem.
  figures: {
    display: "grid",
    gridTemplateColumns: "minmax(min(8rem, 40%), 1fr) fit-content(50%)",
    columnGap: space["4"],
    rowGap: space["2"],
    alignItems: "baseline",
    margin: 0,
  },
  pair: { display: "contents" },
  term: {
    minWidth: 0,
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "break-word",
  },
  value: {
    minWidth: 0,
    margin: 0,
    textAlign: "end",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  // One piece: when the value and its basis don't fit on one line, the
  // whole basis moves under the value rather than breaking after "(11".
  basis: {
    display: "inline-block",
    color: colors.mutedForeground,
    fontWeight: font.weightNormal,
  },
  meters: {
    display: "grid",
    gap: space["4"],
    maxWidth: "48rem",
    minWidth: 0,
    margin: 0,
  },
  caption: { display: "grid", gap: space["1"] },
  rows: { display: "grid", gap: space["3"] },
});

/**
 * A value and, quieter beside it, what it rests on. Its words read as one
 * line, "80 / 100 (3 scored)", so a list of figures copies as it shows. The
 * space stays outside the basis: at the start of its own box it would drop.
 */
const FigureValue = ({ value, basis }: Cell) => (
  <>
    {value}
    {basis === undefined || basis === "" ? null : (
      <>
        {" "}
        <span {...stylex.props(styles.basis)}>{`(${basis})`}</span>
      </>
    )}
  </>
);

/** Figures under a small heading: each a term and its value. */
export const FigureGroup = ({
  title,
  label,
  figures,
}: {
  /** The group's heading, left out when the list stands alone. */
  title?: string;
  /** What the list holds, for a screen reader. */
  label: string;
  figures: readonly (readonly [string, Cell])[];
}) => (
  <div {...stylex.props(styles.group)}>
    {title === undefined ? null : (
      <Heading level={4} size="2xs">
        {title}
      </Heading>
    )}
    <dl aria-label={label} {...stylex.props(styles.figures)}>
      {figures.map(([term, cell]) => (
        <div key={term} {...stylex.props(styles.pair)}>
          <dt {...stylex.props(styles.term)}>{term}</dt>
          <dd {...stylex.props(styles.value)}>
            <FigureValue {...cell} />
          </dd>
        </div>
      ))}
    </dl>
  </div>
);

/** One row of a MeterChart: what it is, its reading and how that reads. */
export interface MeterRow {
  name: string;
  /** What the reading rests on, quieter after the name ("4 scored"). */
  detail?: string;
  value: number;
  /** The reading as shown at the row's end ("83 / 100"). */
  shown: string;
  /** The reading as a screen reader hears it, with what it rests on. */
  spoken: string;
}

/**
 * Readings as meters on one fixed scale, in the order given, under a
 * caption that names what they measure and what a full track means.
 */
export const MeterChart = ({
  title,
  scale,
  max,
  rows,
  note,
}: {
  title: string;
  /** What a full track stands for ("Each track runs from 0 to 100."). */
  scale: string;
  max: number;
  rows: readonly MeterRow[];
  /** What to keep in mind when reading them, under the meters. */
  note?: string;
}) => (
  <figure {...stylex.props(styles.meters)}>
    <figcaption {...stylex.props(styles.caption)}>
      <Heading level={4} size="2xs">
        {title}
      </Heading>
      <Text size="xs" color="muted">
        {scale}
      </Text>
    </figcaption>
    <div {...stylex.props(styles.rows)}>
      {rows.map((row) => (
        <Meter
          key={row.name}
          value={row.value}
          max={max}
          getAriaValueText={() => row.spoken}
        >
          <MeterLabel>
            {row.name}
            {row.detail === undefined ? null : (
              <Text as="span" size="sm" color="muted">
                {` · ${row.detail}`}
              </Text>
            )}
          </MeterLabel>
          <MeterValue>{() => row.shown}</MeterValue>
        </Meter>
      ))}
    </div>
    {note === undefined ? null : <PartNote>{note}</PartNote>}
  </figure>
);

/** One bar of a score chart: what it is, its average and how many it rests on. */
export interface ScoreBar {
  name: string;
  score: number | null;
  scored: number;
}

const outOf100 = (score: number) => `${Math.round(score)} / 100`;

/**
 * Average raw scores as meters out of 100, in the order given. A meter
 * stands only for what was scored: the rest are named under it, never
 * drawn as zero. Nothing is drawn unless two averages can be compared.
 */
export const ScoreChart = ({
  label,
  bars,
}: {
  /** What the meters compare ("Average raw score by variant"). */
  label: string;
  bars: readonly ScoreBar[];
}) => {
  const scored = bars.flatMap(({ name, score, scored: count }) =>
    score === null ? [] : [{ name, score, count }]
  );
  if (scored.length < 2) {
    return null;
  }
  const unscored = bars
    .filter(({ score }) => score === null)
    .map(({ name }) => name);
  return (
    <MeterChart
      title={label}
      scale="Each track runs from 0 to 100. Only scored interviews count."
      max={100}
      rows={scored.map(({ name, score, count }) => ({
        name,
        detail: `${count} scored`,
        value: score,
        shown: outOf100(score),
        spoken: `${outOf100(score)} over ${count} ${plural(count, "interview", "interviews")}`,
      }))}
      note={`${unscored.length === 0 ? "" : `No scores yet for ${formatList(unscored)}. `}Small groups vary a lot by chance.`}
    />
  );
};
