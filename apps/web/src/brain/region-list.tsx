import { Heading } from "@grasp-os/ui/components/heading";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import { TOOLS } from "./brain-counts.ts";
import type { CountRow, Place } from "./brain-counts.ts";
import { OpenCount } from "./region-marks.tsx";

// The list beside the brain: a row per region and one for the tools, each
// with what it holds by state and the questions still open in it, in
// columns with headings, so every number says what it counts. It is the
// way into the regions by the keys and for a screen reader: each row's
// name is a link. Pointing at a row lights its region on the brain, and
// pointing at a region lights its row.

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  intro: { display: "flex", flexDirection: "column", gap: space["1"] },
  // The row's name: its link stretches over the whole row.
  name: {
    color: "inherit",
    textDecoration: "none",
    outline: "none",
    "::after": { content: '""', position: "absolute", inset: 0 },
  },
  place: { display: "flex", flexDirection: "column", gap: space["1"] },
  figure: { fontVariantNumeric: "tabular-nums" },
  // No question still open is said quietly; some are counted in amber (`OpenCount`).
  none: { color: colors.mutedForeground, fontVariantNumeric: "tabular-nums" },
});

/** A row's way in: a region of the brain, or the list of every tool. */
const RowLink = ({
  row,
  onLight,
}: {
  row: CountRow;
  onLight: (place?: Place) => void;
}) => {
  const light = {
    onBlur: () => {
      onLight();
    },
    onFocus: () => {
      onLight(row.id);
    },
    onPointerEnter: () => {
      onLight(row.id);
    },
    onPointerLeave: () => {
      onLight();
    },
  };
  return row.id === TOOLS ? (
    <Link
      data-row-target=""
      params={{ sectionId: "tools" }}
      to="/brain/sections/$sectionId"
      {...light}
      {...stylex.props(styles.name)}
    >
      {row.name}
    </Link>
  ) : (
    <Link
      data-row-target=""
      search={{ region: row.id }}
      to="/brain"
      {...light}
      {...stylex.props(styles.name)}
    >
      {row.name}
    </Link>
  );
};

/** The regions of the brain and the tools, counted: Known and Still waiting count notes by their state, Still open counts questions. */
export const RegionList = ({
  title,
  rows,
  lit,
  onLight,
  style,
}: {
  /** The company's name, over the list. */
  title: string;
  rows: CountRow[];
  /** The row lit with its region on the brain. */
  lit: Place | undefined;
  onLight: (place?: Place) => void;
  style?: stylex.StyleXStyles;
}) => {
  const { t } = useLingui();
  const headingId = useId();
  const open = rows.reduce((sum, row) => sum + row.open, 0);
  return (
    <section aria-labelledby={headingId} {...stylex.props(styles.list, style)}>
      <div {...stylex.props(styles.intro)}>
        <Heading id={headingId} level={2} size="sm">
          {title}
        </Heading>
        <Text color="muted" size="sm">
          {open === 0
            ? t`No questions are still open.`
            : plural(open, {
                one: "# question is still open.",
                other: "# questions are still open.",
              })}
        </Text>
      </div>
      <Table aria-label={t`The brain's regions, counted`}>
        <TableHeader>
          <TableRow>
            <TableHead>
              {t({ message: "Region", context: "a part of the brain" })}
            </TableHead>
            <TableHead align="end" wrap>{t`Known`}</TableHead>
            <TableHead align="end" wrap>{t`Still waiting`}</TableHead>
            <TableHead align="end" wrap>{t`Still open`}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow current={lit === row.id} interactive key={row.id}>
              <TableCell rowHeader wrap>
                <span {...stylex.props(styles.place)}>
                  <RowLink onLight={onLight} row={row} />
                  <Text color="muted" size="xs">
                    {row.does}
                  </Text>
                </span>
              </TableCell>
              {row.notes === undefined ? (
                <TableCell align="end" colSpan={2} wrap>
                  <Text color="muted" size="xs">
                    {t`Sources have no state`}
                  </Text>
                </TableCell>
              ) : (
                <>
                  <TableCell align="end">
                    <span {...stylex.props(styles.figure)}>
                      {row.notes.known}
                    </span>
                  </TableCell>
                  <TableCell align="end">
                    <span {...stylex.props(styles.figure)}>
                      {row.notes.waiting}
                    </span>
                  </TableCell>
                </>
              )}
              <TableCell align="end">
                {row.open > 0 ? (
                  <OpenCount count={row.open} />
                ) : (
                  <span {...stylex.props(styles.none)}>0</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
};
