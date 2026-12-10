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
import { Plural, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { ReactNode } from "react";

import { TOOLS } from "./brain-counts.ts";
import type { CountRow, Lighting, Place } from "./brain-counts.ts";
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
  children,
}: {
  row: CountRow;
  onLight: Lighting;
  children: ReactNode;
}) => {
  const light = {
    onBlur: () => {
      onLight(row.id, "focus", false);
    },
    onFocus: () => {
      onLight(row.id, "focus", true);
    },
    onPointerEnter: () => {
      onLight(row.id, "pointer", true);
    },
    onPointerLeave: () => {
      onLight(row.id, "pointer", false);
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
      {children}
    </Link>
  ) : (
    <Link
      data-row-target=""
      search={{ region: row.id }}
      to="/brain"
      {...light}
      {...stylex.props(styles.name)}
    >
      {children}
    </Link>
  );
};

/** Where Known and Still waiting count nothing: at the stem, sources; on the tools' row, tools. */
const NoState = ({ row }: { row: CountRow }) => {
  const { t } = useLingui();
  return (
    <TableCell align="end" colSpan={2} wrap>
      <Text color="muted" size="xs">
        {row.id === TOOLS ? t`Tools have no state` : t`Sources have no state`}
      </Text>
    </TableCell>
  );
};

/** One row: its name as the way in, what it holds, its notes by state, and its questions still open. */
const Row = ({
  row,
  lit,
  onLight,
}: {
  row: CountRow;
  lit: boolean;
  onLight: Lighting;
}) => {
  const { t } = useLingui();
  const notes = row.id === TOOLS ? undefined : row.notes;
  return (
    // Lit with its region on the brain as the row picked out, which is said to no one: not as the
    // current one (`current`, `aria-current`), as nothing was opened. A row's style takes its place
    // alone, not a fill.
    <TableRow interactive selected={lit}>
      <TableCell rowHeader wrap>
        <span {...stylex.props(styles.place)}>
          <RowLink onLight={onLight} row={row}>
            {row.id === TOOLS ? t`Tools` : row.name}
          </RowLink>
          <Text color="muted" size="xs">
            {row.id === TOOLS ? t`Named by the teams, in no region` : row.does}
          </Text>
        </span>
      </TableCell>
      {notes === undefined ? (
        <NoState row={row} />
      ) : (
        <>
          <TableCell align="end">
            <span {...stylex.props(styles.figure)}>{notes.known}</span>
          </TableCell>
          <TableCell align="end">
            <span {...stylex.props(styles.figure)}>{notes.waiting}</span>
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
  onLight: Lighting;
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
          <Plural
            _0="No questions are still open."
            one="# question is still open."
            other="# questions are still open."
            value={open}
          />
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
            <Row
              key={row.id}
              lit={lit === row.id}
              onLight={onLight}
              row={row}
            />
          ))}
        </TableBody>
      </Table>
    </section>
  );
};
