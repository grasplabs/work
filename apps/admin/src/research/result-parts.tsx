/**
 * The pieces the results, the version comparison and an interview draw
 * their figures with, so all read the same: a list of figures under a small
 * heading, each value with what it rests on, and meters on a fixed scale.
 * A meter's track is always the whole scale (100 points, or all measured
 * time), never the largest value shown, so 83 / 100 fills 83% of it.
 */
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";

import { PartNote } from "../admin/page-part.tsx";
import { formatList, formatPercent, plural } from "../admin/words.ts";
import { Choice } from "./choice.tsx";
import type { Cell, KeyEntry, MeasureGroup } from "./comparison.ts";

/**
 * Under this width of the matrix a measure's name stands on its own line
 * and its values share the full width under it, one column each.
 */
const narrow = "@container (width < 36rem)";

/**
 * From this many columns a matrix lists each measure's values one under
 * the other, each with its column's name: side by side they would be too
 * narrow to read on a phone, and too many to keep apart on a wide screen.
 */
const listFrom = 4;

const forced = media.forcedColors;

/** The line under the column heads, drawn on them so it moves with them. */
const headLine = `inset 0 calc(-1 * ${size.hairline}) 0 ${colors.border}`;

const styles = stylex.create({
  group: { display: "grid", gap: space["2"], minWidth: 0 },
  // A title and its info mark on one line, centred on each other; the mark
  // keeps to the title's line height, so the row is never taller.
  titled: {
    display: "flex",
    alignItems: "center",
    columnGap: space["1"],
    minWidth: 0,
  },
  mark: {
    display: "inline-flex",
    alignItems: "center",
    height: font.textSmLine,
  },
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
  // The matrix's width, which its layout follows. Nothing in it scrolls
  // sideways: that would stop its heads from staying in view.
  matrixBox: {
    position: "relative",
    containerType: "inline-size",
    minWidth: 0,
  },
  matrix: {
    display: { default: "table", [narrow]: "block" },
    width: "100%",
    tableLayout: "fixed",
    borderCollapse: "collapse",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontVariantNumeric: "tabular-nums",
  },
  rowGroup: { display: { default: null, [narrow]: "block" } },
  // Wide, a table row. Narrow, the name on a line of its own and the
  // values under it in equal columns, the same in every row.
  matrixRow: {
    display: { default: null, [narrow]: "flex" },
    flexWrap: "wrap",
    columnGap: space["3"],
    rowGap: space["1"],
    paddingBlock: { default: null, [narrow]: space["2"] },
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  groupRow: { borderBlockStartWidth: 0 },
  // A group's title row stays under the page's bar while its rows scroll
  // under it, with the columns' names beside the title, so every value
  // keeps its group (an AI estimate or the participant's own) and its
  // column in view. Its ground is opaque and reaches the bar, so nothing
  // shows through it. Wide, a table's cells stick, each later group's
  // over the one before; narrow, the row sticks within its own group and
  // the next one pushes it away.
  stuckRow: {
    position: { default: null, [narrow]: "sticky" },
    insetBlockStart: size.appShellBar,
    zIndex: 1,
    backgroundColor: colors.sidebarCard,
    boxShadow: { default: null, [narrow]: headLine },
  },
  stuckCell: {
    position: { default: "sticky", [narrow]: null },
    insetBlockStart: size.appShellBar,
    zIndex: 1,
    backgroundColor: colors.sidebarCard,
    boxShadow: { default: headLine, [narrow]: "none" },
  },
  // A list (`listFrom`) is blocks at every width: its row sticks.
  listStuckRow: { position: "sticky", boxShadow: headLine },
  listStuckCell: { position: "static", boxShadow: "none" },
  columnHead: {
    display: { default: null, [narrow]: "block" },
    flex: "1 1 0",
    minWidth: 0,
    paddingBlock: { default: space["2"], [narrow]: 0 },
    paddingInlineStart: { default: space["3"], [narrow]: 0 },
    textAlign: { default: "end", [narrow]: "start" },
    verticalAlign: "bottom",
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  // The group's title, where a wide matrix's measures stand: the first
  // row sets the columns' widths (`tableLayout: fixed`).
  groupHead: {
    display: { default: null, [narrow]: "block" },
    flexBasis: "100%",
    width: { default: "clamp(9rem, 32%, 16rem)", [narrow]: null },
    paddingBlockStart: space["5"],
    paddingBlockEnd: { default: space["2"], [narrow]: 0 },
    textAlign: "start",
    verticalAlign: "bottom",
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // Beside the group's title: a column's name and size, as its head says.
  groupColumn: {
    paddingBlockStart: { default: space["5"], [narrow]: 0 },
    paddingBlockEnd: { default: space["2"], [narrow]: 0 },
  },
  rowHead: {
    display: { default: null, [narrow]: "block" },
    flexBasis: "100%",
    paddingBlock: { default: space["2"], [narrow]: 0 },
    paddingInlineEnd: space["3"],
    textAlign: "start",
    verticalAlign: "top",
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    overflowWrap: "break-word",
  },
  cell: {
    display: { default: null, [narrow]: "block" },
    flex: "1 1 0",
    minWidth: 0,
    paddingBlock: { default: space["2"], [narrow]: 0 },
    paddingInlineStart: { default: space["3"], [narrow]: 0 },
    textAlign: { default: "end", [narrow]: "start" },
    verticalAlign: "top",
    overflowWrap: "anywhere",
  },
  cellValue: {
    display: "block",
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  cellBasis: {
    display: "block",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  columnDetail: {
    display: "block",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
  matrixCaption: {
    captionSide: "top",
    display: { default: null, [narrow]: "block" },
    paddingBlockEnd: space["2"],
    textAlign: "start",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // A list (`listFrom`): each measure's name stands over its values, and
  // each value names its column before it.
  listMatrix: { display: "block", maxWidth: "40rem" },
  listBlock: { display: "block" },
  listGroupHead: { width: "auto", paddingBlockEnd: space["2"] },
  // The heads are only heard: the group rows show the columns' names.
  hiddenHead: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  listRow: {
    display: "grid",
    rowGap: space["1"],
    paddingBlock: space["2"],
  },
  listRowHead: {
    display: "block",
    paddingBlock: 0,
    color: colors.foreground,
  },
  listCell: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) fit-content(60%)",
    columnGap: space["4"],
    alignItems: "baseline",
    paddingBlock: 0,
    paddingInlineStart: space["3"],
    textAlign: "end",
  },
  listName: {
    gridRow: "span 2",
    textAlign: "start",
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  // The key over a matrix: what each word under a value counts, two to a
  // row where they fit.
  key: {
    display: "grid",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
  },
  keyList: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))",
    columnGap: space["6"],
    rowGap: space["1"],
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  keyEntry: { minWidth: 0 },
  keyTerm: {
    display: "inline",
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  keyMeaning: { display: "inline", margin: 0, color: colors.mutedForeground },
  // Parts of a whole: one track, each part as long as its share, in a
  // fixed order, and a legend that says every count in words.
  parts: { display: "grid", gap: space["3"], minWidth: 0, margin: 0 },
  track: {
    display: "flex",
    gap: size.hairline,
    height: space["3"],
    overflow: "hidden",
    borderRadius: radius.full,
    backgroundColor: colors.muted,
  },
  segment: { flexBasis: 0, minWidth: 3 },
  grow: (count: number) => ({ flexGrow: count }),
  legend: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 9rem), 1fr))",
    gap: space["4"],
    margin: 0,
  },
  legendItem: { display: "grid", alignContent: "start", gap: space["1"] },
  legendName: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  swatch: {
    flexShrink: 0,
    width: space["2"],
    height: space["2"],
    borderRadius: radius.xs,
  },
  legendValue: {
    margin: 0,
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.foreground,
  },
  legendShare: {
    fontSize: font.textSm,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
  legendDetail: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
});

/**
 * A part's tone, deepest for the furthest along: chart tones a ramp, then
 * the quiet ground for what has not begun and the status colour for what
 * stopped. The legend says each in words, so the tone only repeats them.
 */
const tones = stylex.create({
  done: {
    backgroundColor: { default: colors.chart1, [forced]: "CanvasText" },
  },
  going: {
    backgroundColor: { default: colors.chart3, [forced]: "CanvasText" },
  },
  begun: {
    backgroundColor: { default: colors.chart5, [forced]: "CanvasText" },
  },
  waiting: {
    backgroundColor: { default: colors.chartMutedBg, [forced]: "GrayText" },
  },
  stopped: {
    backgroundColor: { default: colors.warning, [forced]: "GrayText" },
  },
});
export type PartTone = keyof typeof tones;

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

/**
 * What a group of figures rests on, behind an info mark beside its title:
 * an icon-only Button named for the group, opening a Popover on a press,
 * Enter or Space, and a tap on a phone; Escape, a press outside or Tab
 * away close it. Its words hold no control, so focus stays on the mark.
 * The mark stands beside the title, never inside a heading, so the
 * heading's name stays its own words.
 */
export const AboutFigures = ({
  title,
  about,
}: {
  title: string;
  about: string;
}) => (
  <span {...stylex.props(styles.mark)}>
    <Popover>
      <PopoverTrigger asChild>
        <Button aria-label={`About ${title}`} size="icon-xs" variant="ghost">
          <Icon icon={InfoIcon} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <PopoverHeader>
          <PopoverTitle>{title}</PopoverTitle>
          <PopoverDescription>{about}</PopoverDescription>
        </PopoverHeader>
      </PopoverContent>
    </Popover>
  </span>
);

/** Figures under a small heading: each a term and its value. */
export const FigureGroup = ({
  title,
  about,
  label,
  figures,
}: {
  /** The group's heading, left out when the list stands alone. */
  title?: string;
  /** What its figures rest on, behind an info mark beside the heading. */
  about?: string;
  /** What the list holds, for a screen reader. */
  label: string;
  figures: readonly (readonly [string, Cell])[];
}) => (
  <div {...stylex.props(styles.group)}>
    {title === undefined ? null : (
      <div {...stylex.props(styles.titled)}>
        <Heading level={4} size="2xs">
          {title}
        </Heading>
        {about === undefined ? null : (
          <AboutFigures title={title} about={about} />
        )}
      </div>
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

/** A column of a FigureMatrix: what it holds and how many it rests on. */
export interface MatrixColumn {
  name: string;
  /** Quieter under the name ("5 interviews"). */
  detail?: string;
}

/**
 * What the words under a matrix's values count, said once at it: each
 * column counts every interview of its group, each figure only those it
 * can be measured on, so the counts differ from row to row.
 */
export const SampleKey = ({ entries }: { entries: readonly KeyEntry[] }) => (
  <div {...stylex.props(styles.key)}>
    <Text size="xs" color="muted">
      Each column counts all its interviews. Each figure counts only those it
      can measure, named under its value:
    </Text>
    <dl aria-label="Why the counts differ" {...stylex.props(styles.keyList)}>
      {entries.map(([term, meaning]) => (
        <div key={term} {...stylex.props(styles.keyEntry)}>
          <dt {...stylex.props(styles.keyTerm)}>{term}</dt>{" "}
          <dd {...stylex.props(styles.keyMeaning)}>{meaning}</dd>
        </div>
      ))}
    </dl>
  </div>
);

/**
 * Groups of figures as one table, a column per group of interviews (a
 * variant, a version), so the same measure always sits on the same line
 * whatever its basis. Each value keeps what it rests on under it, and
 * each group's title row, the columns' names beside it, stays in view
 * while its measures scroll, so a value never loses its group or its
 * column. The column heads proper are only heard: the title rows show
 * them. On a phone a measure's name takes its own line and the values
 * share the width under it. From `listFrom` columns each measure lists
 * its values one under the other, each named, so any number of them
 * stays readable. The table's elements keep their table semantics under
 * every layout (never `display: contents`, which some browsers still read
 * as no table). `sampleKey`, over the table, says what each value's basis
 * counts.
 */
export const FigureMatrix = ({
  caption,
  columns,
  groups,
  sampleKey,
}: {
  /** What the columns are, in what order. */
  caption: string;
  columns: readonly MatrixColumn[];
  groups: readonly MeasureGroup[];
  sampleKey?: readonly KeyEntry[];
}) => {
  const listed = columns.length >= listFrom;
  return (
    <>
      {sampleKey === undefined ? null : <SampleKey entries={sampleKey} />}
      <div {...stylex.props(styles.matrixBox)}>
        <table {...stylex.props(styles.matrix, listed && styles.listMatrix)}>
          <caption {...stylex.props(styles.matrixCaption)}>{caption}</caption>
          <thead {...stylex.props(styles.hiddenHead)}>
            <tr>
              <th scope="col">Measure</th>
              {columns.map(({ name, detail }) => (
                <th key={name} scope="col">
                  {name}
                  {detail === undefined ? null : ` ${detail}`}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map(({ title, about, measures }) => (
            <tbody
              key={title}
              {...stylex.props(styles.rowGroup, listed && styles.listBlock)}
            >
              <tr
                {...stylex.props(
                  styles.matrixRow,
                  styles.groupRow,
                  styles.stuckRow,
                  listed && styles.listBlock,
                  listed && styles.listStuckRow
                )}
              >
                <th
                  scope="rowgroup"
                  colSpan={listed ? columns.length + 1 : undefined}
                  {...stylex.props(
                    styles.groupHead,
                    styles.stuckCell,
                    listed && styles.listBlock,
                    listed && styles.listGroupHead,
                    listed && styles.listStuckCell
                  )}
                >
                  <span {...stylex.props(styles.titled)}>
                    {title}
                    <AboutFigures title={title} about={about} />
                  </span>
                </th>
                {/* The heads say them to a screen reader already. */}
                {listed
                  ? null
                  : columns.map(({ name, detail }) => (
                      <td
                        key={name}
                        aria-hidden
                        {...stylex.props(
                          styles.columnHead,
                          styles.groupColumn,
                          styles.stuckCell
                        )}
                      >
                        {name}
                        {detail === undefined ? null : (
                          <span {...stylex.props(styles.columnDetail)}>
                            {detail}
                          </span>
                        )}
                      </td>
                    ))}
              </tr>
              {measures.map(({ label, cells }) => (
                <tr
                  key={label}
                  {...stylex.props(styles.matrixRow, listed && styles.listRow)}
                >
                  <th
                    scope="row"
                    {...stylex.props(
                      styles.rowHead,
                      listed && styles.listRowHead
                    )}
                  >
                    {label}
                  </th>
                  {cells.map((cell, index) => (
                    <td
                      key={columns[index]?.name ?? index}
                      {...stylex.props(styles.cell, listed && styles.listCell)}
                    >
                      {/* Its column's head says it to a screen reader already. */}
                      {listed ? (
                        <span aria-hidden {...stylex.props(styles.listName)}>
                          {columns[index]?.name}
                        </span>
                      ) : null}
                      <span {...stylex.props(styles.cellValue)}>
                        {cell.value}
                      </span>
                      {cell.basis === undefined || cell.basis === "" ? null : (
                        <span {...stylex.props(styles.cellBasis)}>
                          {cell.basis}
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  );
};

/** One part of a whole: its name, its count, what it means and its tone. */
export interface WholePart {
  name: string;
  count: number;
  /** What it means, quieter under its count ("Started, not completed"). */
  detail: string;
  tone: PartTone;
}

/**
 * Parts that add up to a whole as one track, each as long as its share,
 * in the order given, and under it a legend that names each part with
 * its count, its share of `total` and what it means. The track repeats
 * the legend, so only the legend is read out.
 */
export const PartsChart = ({
  title,
  scale,
  label,
  total,
  parts,
}: {
  title: string;
  /** What the track stands for ("Each invitation is in one stage."). */
  scale: string;
  /** What the legend holds, for a screen reader. */
  label: string;
  total: number;
  parts: readonly WholePart[];
}) => (
  <figure {...stylex.props(styles.parts)}>
    <figcaption {...stylex.props(styles.caption)}>
      <Heading level={4} size="2xs">
        {title}
      </Heading>
      <Text size="xs" color="muted">
        {scale}
      </Text>
    </figcaption>
    <div aria-hidden {...stylex.props(styles.track)}>
      {parts
        .filter(({ count }) => count > 0)
        .map(({ name, count, tone }) => (
          <span
            key={name}
            {...stylex.props(styles.segment, tones[tone], styles.grow(count))}
          />
        ))}
    </div>
    <dl aria-label={label} {...stylex.props(styles.legend)}>
      {parts.map(({ name, count, detail, tone }) => (
        <div key={name} {...stylex.props(styles.legendItem)}>
          <dt {...stylex.props(styles.legendName)}>
            <span aria-hidden {...stylex.props(styles.swatch, tones[tone])} />
            {name}
          </dt>
          <dd {...stylex.props(styles.legendValue)}>
            {String(count)}
            {total === 0 ? null : (
              <span {...stylex.props(styles.legendShare)}>
                {` · ${formatPercent(count / total)}`}
              </span>
            )}
          </dd>
          <dd {...stylex.props(styles.legendDetail)}>{detail}</dd>
        </div>
      ))}
    </dl>
  </figure>
);

/** One thing a person can pick: what is kept, and what it says. */
export interface Pick {
  value: string;
  label: string;
}

/**
 * `items`, and the chosen value too when they no longer hold it (a
 * refresh took it away), under `missing` or its own words: a choice never
 * drops out of sight while it still decides what the page shows.
 */
const withChosen = (
  items: readonly Pick[],
  value: string,
  missing = value
): readonly Pick[] =>
  value === "" || items.some((item) => item.value === value)
    ? items
    : [...items, { value, label: missing }];

type FieldStyle = ComponentProps<typeof Field>["style"];

/**
 * One value of a long list under its label, typed to find it. Emptying the
 * text is only a search: the choice stays until another is made.
 */
export const ComboboxField = ({
  label,
  name,
  items,
  value,
  onChange,
  search,
  missing,
  disabled = false,
  style,
}: {
  label: string;
  name: string;
  items: readonly Pick[];
  value: string;
  onChange: (value: string) => void;
  /** What the list holds, as its button and search say it ("versions"). */
  search: string;
  /** What a chosen value the list no longer holds says. */
  missing?: string;
  disabled?: boolean;
  style?: FieldStyle;
}) => (
  <Field style={style}>
    <FieldLabel>{label}</FieldLabel>
    <Combobox
      name={name}
      items={[...withChosen(items, value, missing)]}
      value={value === "" ? null : value}
      disabled={disabled}
      placeholder={`Search ${search}`}
      triggerLabel={`Show the ${search}`}
      onValueChange={(next) => {
        if (next !== null) {
          onChange(next);
        }
      }}
    />
  </Field>
);

/** One value of a short list under its label, from a menu. */
export const ChoiceField = ({
  label,
  name,
  items,
  value,
  onChange,
  style,
}: {
  label: string;
  name: string;
  items: readonly Pick[];
  value: string;
  onChange: (value: string) => void;
  style?: FieldStyle;
}) => (
  <Field style={style}>
    <FieldLabel>{label}</FieldLabel>
    <Choice
      label={label}
      name={name}
      items={withChosen(items, value)}
      value={value}
      onValueChange={onChange}
    />
  </Field>
);
