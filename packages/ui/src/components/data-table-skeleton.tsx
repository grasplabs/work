// DataTableSkeleton: a data table while its rows load, in StyleX, with no table library under it.
// DataTable draws its placeholder rows with DataTablePlaceholders while it is `loading`; a page that
// waits for the table's own code (a route's pending state) draws the whole of it here, its head's
// names over a page of placeholder rows, as the table will stand, so nothing moves when it comes.
// Its columns are the table's own `id`, `header`, `align`, `hideBelow` and `skeleton`, for a table
// whose columns don't sort.
//
//   <DataTableSkeleton
//     aria-label="Members"
//     columns={[
//       { id: "name", header: "Name", skeleton: "person" },
//       { id: "role", header: "Role", align: "end" },
//     ]}
//     pageSize={20}
//     unit={{ one: "person", other: "people" }}
//   />
"use client";

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useI18n } from "../lib/i18n";
import { visuallyHidden } from "../lib/styles";
import { size, space } from "../lib/tokens.stylex";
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
import type { TablePin } from "./table";

/** A column as its placeholder shows it: the table's own words for it. */
export interface DataTableSkeletonColumn {
  id: string;
  header: string;
  align?: "start" | "center" | "end";
  hideBelow?: "sm" | "md";
  /** `person` waits as a person's cell does: a picture's circle and two lines. @default "line" */
  skeleton?: "line" | "person";
  /** Held in place while the rest scrolls sideways, as the table holds it. */
  pin?: TablePin;
}

/** The table's box and the box its rows stand in, for DataTable and its skeleton alike. */
export const dataTableBox = stylex.create({
  root: { display: "grid", gap: space[3], width: "100%", minWidth: 0 },
  // The table's own box, which keeps its last height while rows are on their way.
  hold: { minWidth: 0 },
});

const styles = stylex.create({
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

/**
 * Placeholders in the rows' place, each a row's height, so nothing moves when the rows come.
 * `before` and `after` are a row's cells before and after its columns (a checkbox's, actions').
 */
export const DataTablePlaceholders = ({
  columns,
  count,
  before,
  after,
}: {
  columns: readonly DataTableSkeletonColumn[];
  count: number;
  before?: ReactNode;
  after?: ReactNode;
}) =>
  Array.from({ length: count }, (_, index) => (
    <TableRow key={`waiting-${String(index)}`}>
      {before}
      {columns.map((column, at) => (
        <TableCell
          key={column.id}
          pin={column.pin}
          align={column.align}
          hideBelow={column.hideBelow}
        >
          <Waiting column={column} lead={at === 0} />
        </TableCell>
      ))}
      {after}
    </TableRow>
  ));

/** A data table while its rows, or its own code, are on their way: its head over a page of placeholders. */
export const DataTableSkeleton = ({
  "aria-label": label,
  columns,
  pageSize,
  unit,
}: {
  /** The table's name, as the table's own. */
  "aria-label": string;
  columns: readonly DataTableSkeletonColumn[];
  /** How many rows a page of the table holds: as many placeholders stand. @default 5 */
  pageSize?: number;
  /** What a row is called, as the table's own. */
  unit?: { one: string; other: string };
}) => {
  const { dataTable: words } = useI18n();
  return (
    <div
      data-slot="data-table"
      aria-label={label}
      aria-busy
      {...stylex.props(dataTableBox.root)}
    >
      <output {...stylex.props(visuallyHidden)}>
        {words.loading((unit ?? words.unit).other)}
      </output>
      <div {...stylex.props(dataTableBox.hold)}>
        <Table aria-label={label}>
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead
                  key={column.id}
                  align={column.align}
                  pin={column.pin}
                  column={column.id}
                  hideBelow={column.hideBelow}
                >
                  {column.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <DataTablePlaceholders columns={columns} count={pageSize ?? 5} />
          </TableBody>
        </Table>
      </div>
    </div>
  );
};
