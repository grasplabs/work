// DataTableSkeleton: a data table while its rows load, in StyleX, with no table library under it.
// A page that waits for the table's own code (a route's pending state) draws the whole of it here:
// its head's names over a page of placeholder rows, as the table will stand while it loads. Its
// columns are the table's own (the fields of DataTableColumn it reads), and so are its `caption`,
// `defaultSort`, `density`, `height`, `pageSize`, `unit`, `selectable` and `rowActions`: a page
// hands both the same, and the columns it shows at first. The table's bar (search, filters, View, export) is the
// page's to place. Nothing in it can be pressed or reached until the table is there (`inert`).
// DataTableSkeletonRows is its rows alone, which DataTable draws while it is `loading`. Its types
// are its own, so installing it brings none of the table: DataTable holds its own types to them
// (src/components/data-table/data-table.tsx), so the two cannot drift.
//
//   <DataTableSkeleton
//     aria-label="Members"
//     columns={[
//       { id: "name", header: "Name", skeleton: "person", sortable: true },
//       { id: "role", header: "Role", align: "end" },
//     ]}
//     defaultSort={{ key: "name", order: "ascending" }}
//     pageSize={20}
//     unit={{ one: "person", other: "people" }}
//   />
"use client";

import * as stylex from "@stylexjs/stylex";
import type { MouseEvent, ReactNode } from "react";

import { useI18n } from "../lib/i18n";
import { visuallyHidden } from "../lib/styles";
import { size, space } from "../lib/tokens.stylex";
import type { LayoutStyle } from "../lib/utils";
import { skeletonVars } from "../lib/vars.stylex";
import { Skeleton } from "./skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";
import type { TableDensity, TablePin } from "./table";

/**
 * A column as the skeleton reads it: the fields of the table's column (DataTableColumn) that shape
 * its head and rows, so the table's own columns can be handed to it.
 */
export interface DataTableSkeletonColumn {
  /** A short, unique name for the column in code ("pages"). */
  id: string;
  /** The column's name in its head, short and in sentence case ("Last edited"). */
  header: string;
  /** `end` for figures, so they line up. @default "start" */
  align?: "start" | "end";
  /** Its name is the sort's button, as the table's is. @default false */
  sortable?: boolean;
  /**
   * Its shape while waiting: `person` waits as a person's cell does, a picture's circle and two
   * lines (a name and its email), so the row stands as tall as it will.
   * @default "line"
   */
  skeleton?: "line" | "person";
  /** It goes when the table's own box is narrower than the `sm` (40rem) or `md` (48rem) breakpoint. */
  hideBelow?: "sm" | "md";
}

/** The order the table starts in, as the table's own `defaultSort` (DataTableSort). */
export interface DataTableSkeletonSort {
  /** The column's `id`. */
  key: string;
  /** Low to high, or high to low. */
  order: "ascending" | "descending";
}

/** What a row is called, one and many, as the table's own `unit` (DataTableUnit). */
export interface DataTableSkeletonUnit {
  one: string;
  other: string;
}

/** The table's own `rowActions`, whatever its rows are: the skeleton only reads that it is given. */
export type DataTableSkeletonRowActions = (row: never) => readonly unknown[];

const styles = stylex.create({
  // The table's box, as DataTable's.
  root: { display: "grid", gap: space[3], width: "100%", minWidth: 0 },
  hold: { minWidth: 0 },
  // A row's checkbox, as wide and tall as DataTable's: its reach less the cell's padding, a line
  // of the table's text tall.
  pick: {
    display: "block",
    width: `calc(${size.tapTarget} - ${space.tableCellInline})`,
    height: size.tableTextLine,
  },
  // A placeholder's line, a line tall, the lead longer than the rest, on its column's side.
  waiting: {
    display: "block",
    height: size.tableTextLine,
    width: "60%",
    overflow: "hidden",
  },
  waitingLead: { width: "80%" },
  waitingEnd: { marginInlineStart: "auto" },
  // A person's cell while loading: a picture's circle and two lines, a line of the text tall each.
  person: { display: "flex", alignItems: "center", gap: space[2], minWidth: 0 },
  personLines: { display: "grid", minWidth: 0 },
  personLine: {
    display: "flex",
    alignItems: "center",
    height: size.tableTextLine,
  },
  // The picture's circle, an sm avatar's, which its Skeleton fills.
  personPicture: {
    [skeletonVars.size]: "100%",
    display: "flex",
    flexShrink: 0,
    width: size.avatarSm,
    height: size.avatarSm,
  },
  personName: { width: "8rem" },
  personDetail: { width: "11rem", maxWidth: "100%" },
});

/** One column's placeholder: a person's shape, or a line on its column's side. */
const Waiting = ({
  column,
  lead,
}: {
  column: DataTableSkeletonColumn;
  lead: boolean;
}) =>
  column.skeleton === "person" ? (
    <span aria-hidden="true" {...stylex.props(styles.person)}>
      <span {...stylex.props(styles.personPicture)}>
        <Skeleton variant="circular" />
      </span>
      <span {...stylex.props(styles.personLines)}>
        <span {...stylex.props(styles.personLine, styles.personName)}>
          <Skeleton />
        </span>
        <span {...stylex.props(styles.personLine, styles.personDetail)}>
          <Skeleton />
        </span>
      </span>
    </span>
  ) : (
    <span
      {...stylex.props(
        styles.waiting,
        lead && styles.waitingLead,
        column.align === "end" && styles.waitingEnd
      )}
    >
      <Skeleton />
    </span>
  );

// The checkbox's column where the table lays itself out: a width it cannot fit, so it is as narrow
// as its box, as DataTable's.
const NARROW = 1;

/** Every prop DataTableSkeletonRows takes. */
export interface DataTableSkeletonRowsProps {
  /** The columns shown, in order. */
  columns: readonly DataTableSkeletonColumn[];
  /** How many rows stand. */
  count: number;
  /** A checkbox's column first, as the table's rows have with `selectable`. @default false */
  selectable?: boolean;
  /** An actions column last, as the table's rows have with `rowActions`. @default false */
  rowActions?: boolean;
  /** Where the table holds a column in place (its pinning), the place it is held at. */
  pinOf?: (column: string) => TablePin | undefined;
  /** Where the table holds its checkbox's column in place. */
  selectPin?: TablePin;
}

/**
 * Placeholder rows, each a row's height, in the rows' place: a person's shape, or a line on its
 * column's side, under each column. DataTable draws them while it is `loading`.
 */
export const DataTableSkeletonRows = ({
  columns,
  count,
  selectable = false,
  rowActions = false,
  pinOf,
  selectPin,
}: DataTableSkeletonRowsProps) =>
  Array.from({ length: count }, (_, index) => (
    <TableRow key={`waiting-${String(index)}`}>
      {selectable && (
        <TableCell pin={selectPin}>
          <span {...stylex.props(styles.pick)} />
        </TableCell>
      )}
      {columns.map((column, at) => (
        <TableCell
          key={column.id}
          pin={pinOf?.(column.id)}
          align={column.align}
          hideBelow={column.hideBelow}
        >
          <Waiting column={column} lead={at === 0} />
        </TableCell>
      ))}
      {rowActions && <TableCell align="end" />}
    </TableRow>
  ));

/**
 * A sortable column's name is the sort's button, as the table's is, so its head stands as it will;
 * until the table is there, it sorts nothing (and the skeleton is inert, so it is never pressed).
 */
const sortsNothing = (event: MouseEvent<HTMLButtonElement>) => {
  event.preventDefault();
};

/** Every prop a DataTableSkeleton takes: the table's own, as the page hands the table. */
export interface DataTableSkeletonProps {
  /** The table's name, as the table's own. */
  "aria-label": string;
  /** The table's caption, as the table's own: it stands under the table, as it will. */
  caption?: ReactNode;
  /** The columns the table shows at first, in order: their names, sides and shapes while waiting. */
  columns: readonly DataTableSkeletonColumn[];
  /** The order the table starts in, as the table's own: its columns' heads show it. */
  defaultSort?: DataTableSkeletonSort | readonly DataTableSkeletonSort[];
  /** How much room a row has, as the table's own. @default "default" */
  density?: TableDensity;
  /** The tallest the table grows, as the table's own; its rows then scroll under its head. */
  height?: string;
  /** How many rows a page of the table holds: as many placeholders stand. @default 5 */
  pageSize?: number;
  /** What a row is called, as the table's own. */
  unit?: DataTableSkeletonUnit;
  /** A checkbox's column first, as the table has with `selectable`. @default false */
  selectable?: boolean;
  /** The table's own `rowActions`: given, an actions column stands last, as the table's does. */
  rowActions?: DataTableSkeletonRowActions;
  /** Its size and place in the page's layout, as the table's own. */
  style?: LayoutStyle;
}

/** A data table while its rows, or its own code, are on their way: its head over a page of placeholders. */
export const DataTableSkeleton = ({
  "aria-label": label,
  caption,
  columns,
  defaultSort,
  density,
  height,
  pageSize,
  unit,
  selectable = false,
  rowActions,
  style,
}: DataTableSkeletonProps) => {
  const { dataTable: words } = useI18n();
  let sort: readonly DataTableSkeletonSort[] = [];
  if (defaultSort !== undefined) {
    sort = "key" in defaultSort ? [defaultSort] : defaultSort;
  }
  return (
    // A region named as the table, so its name is there while the table under it is not (inert);
    // its status stands outside the inert table, so it is said.
    <section
      data-slot="data-table-skeleton"
      aria-label={label}
      {...stylex.props(styles.root, style)}
    >
      <output {...stylex.props(visuallyHidden)}>
        {words.loading((unit ?? words.unit).other)}
      </output>
      <div inert {...stylex.props(styles.hold)}>
        <Table
          caption={caption}
          aria-label={caption === undefined ? label : undefined}
          density={density}
          height={height}
        >
          <TableHeader>
            <TableRow>
              {selectable && (
                <TableHead width={NARROW}>
                  <span {...stylex.props(styles.pick)} />
                </TableHead>
              )}
              {columns.map((column) => {
                const at = sort.findIndex((by) => by.key === column.id);
                return (
                  <TableHead
                    key={column.id}
                    align={column.align}
                    column={column.id}
                    hideBelow={column.hideBelow}
                    sortDirection={
                      column.sortable === true
                        ? (sort[at]?.order ?? "none")
                        : undefined
                    }
                    sortIndex={
                      sort.length > 1 && at !== -1 ? at + 1 : undefined
                    }
                    onSort={column.sortable === true ? sortsNothing : undefined}
                  >
                    {column.header}
                  </TableHead>
                );
              })}
              {rowActions !== undefined && <TableHead />}
            </TableRow>
          </TableHeader>
          <TableBody>
            <DataTableSkeletonRows
              columns={columns}
              count={pageSize ?? 5}
              selectable={selectable}
              rowActions={rowActions !== undefined}
            />
          </TableBody>
        </Table>
      </div>
    </section>
  );
};
