import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  PageHeader,
  PageHeaderToolbar,
} from "@grasp-os/ui/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { folded } from "../folded.ts";
import { BackButton } from "./back-button.tsx";
import { brainStyles } from "./brain-styles.ts";
import { Mark, OpenCount } from "./region-marks.tsx";

// One of the Brain's lists (Teams, Pieces of work, Tools, Questions, Sources) as rows:
// grouped under headings, counts in columns with their names over them, a
// search and one filter in the list's own words. Each list says what its
// rows, groups, columns and filter are (brain-lists.tsx); this draws them,
// the same for every list. The filter and the search live in the address,
// so a reload and Back keep them; the page's count is the rows it shows.
//
// Every row is drawn: no list is cut at a number. A row is a few cells of
// text with one link, so a list of hundreds draws at once, and the search
// reads each row's words, made once per row as the list is built.

/** A row's words, for the search: what the row shows, in the order it shows it. */
export interface ListRow {
  /** Its note, which the row opens. */
  id: string;
  /** Its name, the row's link. */
  name: string;
  /** A line under its name, quieter: what it is about. */
  detail?: string;
}

/**
 * What a cell shows, as words a list gives: its words (with a link beside them), a figure, a
 * note's state, or the questions still open. The list draws each the same everywhere, and the
 * search reads it as drawn.
 */
export type ListCell =
  | {
      kind: "words";
      words: string;
      /** A link after the words: what it says, and its name for a screen reader, which says what it is for. */
      link?: { label: string; name: string; to: "/connectors" };
    }
  | { kind: "count"; count: number }
  | { kind: "state"; waiting: boolean }
  | { kind: "open"; count: number };

/** One column after the name. */
export interface ListColumn<Row extends ListRow> {
  key: string;
  head: string;
  /** Figures stand at the end, under their name. */
  align?: "end";
  cell: (row: Row) => ListCell;
}

/** A group of rows under one heading; none for a list of one group. */
export interface ListGroup<Row extends ListRow> {
  key: string;
  name?: string;
  /** The group's own page, which its heading opens. */
  page?: string;
  rows: Row[];
}

/** One choice of the filter: which rows it keeps. "all" keeps every row. */
export interface ListOption<Row extends ListRow> {
  value: string;
  label: string;
  keeps: (row: Row) => boolean;
}

/** What the address holds of a list: the filter's choice and the search, each absent while unset. */
export interface ListSearch {
  show?: string;
  q?: string;
}

/** The address's search params as a list reads them: only words, anything else dropped. */
export const listSearchOf = (search: Record<string, unknown>): ListSearch => ({
  ...(typeof search.show === "string" && search.show !== ""
    ? { show: search.show }
    : {}),
  ...(typeof search.q === "string" && search.q !== "" ? { q: search.q } : {}),
});

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
  },
  search: { width: { default: "100%", [media.md]: "16rem" } },
  // The row's name: its link stretches over the whole row (`data-row-target`).
  name: {
    color: "inherit",
    textDecoration: "none",
    outline: "none",
    "::after": { content: '""', position: "absolute", inset: 0 },
  },
  named: { display: "flex", flexDirection: "column", gap: space["1"] },
  state: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  // Over the row's own link, which stretches across the row.
  above: { position: "relative", zIndex: 1 },
  count: { color: colors.mutedForeground, fontVariantNumeric: "tabular-nums" },
  figure: { fontVariantNumeric: "tabular-nums" },
});

/** A cell's words, as drawn: what the search reads. */
const useCellText = (): ((cell: ListCell) => string) => {
  const { t } = useLingui();
  return (cell) => {
    switch (cell.kind) {
      case "words": {
        return cell.words;
      }
      case "state": {
        return cell.waiting ? t`Still waiting` : t`Known`;
      }
      case "count":
      case "open": {
        return cell.count === 0 ? t`None yet` : String(cell.count);
      }
      default: {
        return cell satisfies never;
      }
    }
  };
};

/** A cell, drawn: a figure is None yet when there is nothing to count; a state has its mark; questions still open their amber count. */
const Cell = ({ cell, text }: { cell: ListCell; text: string }) => {
  if (cell.kind === "state") {
    return (
      <span {...stylex.props(styles.state)}>
        <Mark state={cell.waiting ? "waiting" : "known"} />
        {text}
      </span>
    );
  }
  if ((cell.kind === "count" || cell.kind === "open") && cell.count === 0) {
    return (
      <Text as="span" color="muted">
        {text}
      </Text>
    );
  }
  if (cell.kind === "open") {
    return <OpenCount count={cell.count} />;
  }
  if (cell.kind === "count") {
    return <span {...stylex.props(styles.figure)}>{text}</span>;
  }
  return cell.link === undefined ? (
    text
  ) : (
    <span>
      {text}{" "}
      <span aria-hidden="true" {...stylex.props(styles.count)}>
        ·
      </span>{" "}
      <TextLink aria-label={cell.link.name} asChild style={styles.above}>
        <Link to={cell.link.to}>{cell.link.label}</Link>
      </TextLink>
    </span>
  );
};

/** A filter choice with how many rows it keeps. */
const OptionLabel = ({ label, count }: { label: string; count: number }) => (
  <>
    {label} <span {...stylex.props(styles.count)}>{count}</span>
  </>
);

/** A group's heading, as a row across the table: its name, a link to its page where it has one, and its count. */
const GroupHeading = <Row extends ListRow>({
  group,
  span,
  shown,
}: {
  group: ListGroup<Row>;
  span: number;
  shown: number;
}) => (
  <TableRow>
    <TableCell colSpan={span} rowHeader>
      <Text as="span" weight="medium">
        {group.page === undefined ? (
          group.name
        ) : (
          <TextLink asChild variant="plain">
            <Link params={{ noteId: group.page }} to="/brain/$noteId">
              {group.name}
            </Link>
          </TextLink>
        )}
      </Text>{" "}
      <span {...stylex.props(styles.count)}>{shown}</span>
    </TableCell>
  </TableRow>
);

/** One row: its name as the way to its note, then a cell per column. */
const Row = <Row extends ListRow>({
  row,
  columns,
  textOf,
}: {
  row: Row;
  columns: ListColumn<Row>[];
  textOf: (cell: ListCell) => string;
}) => (
  <TableRow interactive>
    <TableCell rowHeader wrap>
      <span {...stylex.props(styles.named)}>
        <Link
          data-row-target=""
          params={{ noteId: row.id }}
          to="/brain/$noteId"
          {...stylex.props(styles.name)}
        >
          {row.name}
        </Link>
        {row.detail === undefined ? null : (
          <Text as="span" color="muted" size="xs">
            {row.detail}
          </Text>
        )}
      </span>
    </TableCell>
    {columns.map((column) => {
      const cell = column.cell(row);
      return (
        <TableCell
          key={column.key}
          {...(column.align === undefined ? {} : { align: column.align })}
        >
          <Cell cell={cell} text={textOf(cell)} />
        </TableCell>
      );
    })}
  </TableRow>
);

/** A list of the Brain as rows, with its filter and its search, both kept in the address. */
export const BrainList = <Row extends ListRow>({
  title,
  icon,
  intro,
  nameHead,
  columns,
  groups,
  options,
  filterLabel,
  search,
  onSearch,
}: {
  title: string;
  icon: IconData;
  /** What the list holds, in a sentence or two under its title. */
  intro?: ReactNode;
  /** The name column's heading: what one row is. */
  nameHead: string;
  columns: ListColumn<Row>[];
  groups: ListGroup<Row>[];
  /** The filter's choices after All, in the list's own words. */
  options: ListOption<Row>[];
  /** What the filter chooses, as a screen reader says it. */
  filterLabel: string;
  search: ListSearch;
  onSearch: (next: ListSearch) => void;
}) => {
  const { t } = useLingui();
  const textOf = useCellText();
  const all = groups.flatMap((group) => group.rows);
  // A choice the address names that this list doesn't have shows every row.
  const chosen = options.find((option) => option.value === search.show);
  // The box holds what is typed, which the address follows a moment later
  // (`sent`: what it was sent and hasn't come to yet). An address changed by
  // anything else, a link or Back, the box follows.
  const asked = search.q ?? "";
  const [typed, setTyped] = useState(asked);
  const [seen, setSeen] = useState(asked);
  const [sent, setSent] = useState<readonly string[]>([]);
  if (asked !== seen) {
    const came = sent.indexOf(asked);
    setSeen(asked);
    setSent(came === -1 ? [] : sent.slice(came + 1));
    if (came === -1) {
      setTyped(asked);
    }
  }
  const type = (value: string) => {
    setTyped(value);
    setSent([...sent, value]);
  };
  const query = folded(typed).trim();
  const headings = groups.some((group) => group.name !== undefined);
  // A row is found by every word shown with it, its group's heading too where headings show.
  const words = new Map(
    groups.flatMap((group) =>
      group.rows.map((row) => [
        row.id,
        folded(
          [
            headings ? (group.name ?? "") : "",
            row.name,
            row.detail ?? "",
            ...columns.map((column) => textOf(column.cell(row))),
          ].join(" ")
        ),
      ])
    )
  );
  const kept = (row: Row) =>
    (chosen === undefined || chosen.keeps(row)) &&
    (query === "" || (words.get(row.id) ?? "").includes(query));
  const shownGroups = groups
    .map((group) => ({ ...group, rows: group.rows.filter(kept) }))
    .filter((group) => group.rows.length > 0);
  const shown = shownGroups.reduce((sum, group) => sum + group.rows.length, 0);
  // A choice that keeps nothing is left out, unless it is the one chosen.
  const choices = options
    .map((option) => ({ option, count: all.filter(option.keeps).length }))
    .filter(({ option, count }) => count > 0 || option === chosen);
  const span = columns.length + 1;
  return (
    <div {...stylex.props(brainStyles.pane)}>
      <div {...stylex.props(brainStyles.wideColumn)}>
        <div {...stylex.props(styles.page)}>
          <PageHeader
            badge={<Badge icon={icon}>{shown}</Badge>}
            breadcrumb={<BackButton />}
            {...(intro === undefined ? {} : { description: intro })}
            descriptionLineClamp="all"
            title={title}
            toolbar={
              <PageHeaderToolbar
                end={
                  <InputGroup style={styles.search}>
                    <InputGroupAddon>
                      <Icon icon={SearchIcon} />
                    </InputGroupAddon>
                    <InputGroupInput
                      aria-label={t`Search this list`}
                      onValueChange={(value) => {
                        type(value);
                        onSearch({
                          ...(chosen === undefined
                            ? {}
                            : { show: chosen.value }),
                          ...(value === "" ? {} : { q: value }),
                        });
                      }}
                      placeholder={t`Search this list`}
                      type="search"
                      value={typed}
                    />
                    <InputGroupClear aria-label={t`Clear search`} />
                  </InputGroup>
                }
                start={
                  <ToggleGroup
                    aria-label={filterLabel}
                    onValueChange={(pressed) => {
                      // A press on the pressed one lifts nothing: one choice always stands.
                      const [next] = pressed;
                      if (next === undefined) {
                        return;
                      }
                      onSearch({
                        ...(next === "all" ? {} : { show: next }),
                        ...(typed === "" ? {} : { q: typed }),
                      });
                    }}
                    size="default"
                    value={[chosen?.value ?? "all"]}
                  >
                    <ToggleGroupItem value="all">
                      <OptionLabel
                        count={all.length}
                        label={t({
                          message: "All",
                          context: "a Brain list's filter: every row",
                        })}
                      />
                    </ToggleGroupItem>
                    {choices.map(({ option, count }) => (
                      <ToggleGroupItem key={option.value} value={option.value}>
                        <OptionLabel count={count} label={option.label} />
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                }
              />
            }
          />
          {shown === 0 ? (
            <Empty align="start" size="sm">
              <EmptyHeader>
                <EmptyTitle>
                  {all.length === 0
                    ? t`Nothing here yet.`
                    : t`Nothing in this list matches.`}
                </EmptyTitle>
              </EmptyHeader>
              {all.length === 0 ? null : (
                <EmptyContent>
                  <Button
                    onClick={() => {
                      type("");
                      onSearch({});
                    }}
                    size="sm"
                    variant="outline"
                  >
                    {t`Show every row`}
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          ) : (
            <Table aria-label={title}>
              <TableHeader>
                <TableRow>
                  <TableHead>{nameHead}</TableHead>
                  {columns.map((column) => (
                    <TableHead
                      key={column.key}
                      wrap
                      {...(column.align === undefined
                        ? {}
                        : { align: column.align })}
                    >
                      {column.head}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownGroups.flatMap((group) => [
                  ...(headings && group.name !== undefined
                    ? [
                        <GroupHeading
                          group={group}
                          key={`group:${group.key}`}
                          shown={group.rows.length}
                          span={span}
                        />,
                      ]
                    : []),
                  ...group.rows.map((row) => (
                    <Row
                      columns={columns}
                      key={row.id}
                      row={row}
                      textOf={textOf}
                    />
                  )),
                ])}
              </TableBody>
            </Table>
          )}
        </div>
      </div>
    </div>
  );
};
