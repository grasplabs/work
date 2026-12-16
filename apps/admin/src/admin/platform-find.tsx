/**
 * Finding one thing in a long list on Platform's pages: a search, a
 * filter or two when the list has kinds worth telling apart, how many it
 * shows of how many, and Clear filters while anything narrows it. Drawn
 * as the Inbox draws its own (src/admin/inbox.tsx), so a list reads the
 * same wherever staff search one. Short lists show none of it: every row
 * is in sight already.
 */
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { Choice } from "./choice.tsx";
import type { ChoiceItem } from "./choice.tsx";
import { EmptyPart } from "./page-part.tsx";
import { plural } from "./words.ts";

/** From this many rows on, a list offers its search and filters. */
export const findFrom = 7;

const styles = stylex.create({
  find: { display: "grid", gap: space["2"], minWidth: 0 },
  // The search takes the row; its filter a field's width beside it once
  // there is room, on a row of its own on a phone.
  controls: { display: "grid", gap: space["2"] },
  filtered: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "minmax(0, 1fr) minmax(0, 13rem)",
    },
  },
  result: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minHeight: space["8"],
  },
});

/** `words` as a search compares them: lower case, without accents. */
const fold = (words: string): string =>
  words
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Whether every word of `query` is somewhere in `texts`, ignoring case and accents. */
export const matches = (
  query: string,
  texts: readonly (string | null | undefined)[]
): boolean => {
  const haystack = fold(
    texts.filter((text) => text !== null && text !== undefined).join(" ")
  );
  return fold(query)
    .split(/\s+/u)
    .filter((word) => word !== "")
    .every((word) => haystack.includes(word));
};

/** A list's search and filter as `useFind` holds them, and what they leave. */
export interface Find<Row> {
  /** The rows the search and the filter leave, in the list's order. */
  shown: Row[];
  /** How many rows the list holds in all. */
  total: number;
  query: string;
  setQuery: (query: string) => void;
  /** The filter beside the search; null when the rows have fewer than two kinds to tell apart. */
  filter: {
    label: string;
    items: readonly ChoiceItem[];
    value: string;
    setValue: (value: string) => void;
  } | null;
  /** Whether the list is long enough to offer them (`findFrom`). */
  offered: boolean;
}

/**
 * A list's search and its filter, and how many rows they leave: what a
 * long list shows above its rows.
 */
export const FindBar = <Row,>({
  find,
  search,
  placeholder,
  noun,
}: {
  find: Find<Row>;
  /** The search's name ("Search releases"). */
  search: string;
  /** What can be typed, never the name ("Release, title or commit"). */
  placeholder: string;
  /** What a row is, one and many: ["release", "releases"]. */
  noun: readonly [string, string];
}) => {
  const field = useRef<HTMLInputElement>(null);
  const { filter, total } = find;
  const narrowed =
    find.query.trim() !== "" ||
    (filter !== null && filter.value !== filter.items[0]?.value);
  const rows = `${total} ${plural(total, noun[0], noun[1])}`;
  return (
    <div {...stylex.props(styles.find)}>
      <div
        {...stylex.props(styles.controls, filter !== null && styles.filtered)}
      >
        <Input
          aria-label={search}
          autoComplete="off"
          onChange={(event) => {
            find.setQuery(event.target.value);
          }}
          placeholder={placeholder}
          ref={field}
          type="search"
          value={find.query}
        />
        {filter === null ? null : (
          <Choice
            items={filter.items}
            label={filter.label}
            onValueChange={(value) => {
              filter.setValue(value);
            }}
            value={filter.value}
          />
        )}
      </div>
      <div {...stylex.props(styles.result)}>
        <output>
          <Text color="muted" size="sm">
            {narrowed ? `${find.shown.length} of ${rows}` : rows}
          </Text>
        </output>
        {narrowed ? (
          <Button
            onClick={() => {
              find.setQuery("");
              filter?.setValue(filter.items[0]?.value ?? "");
              field.current?.focus();
            }}
            size="sm"
            variant="outline"
          >
            Clear filters
          </Button>
        ) : null}
      </div>
    </div>
  );
};

/** What a list says when its search and filter leave none of its rows. */
export const NoMatch = ({ children }: { children: string }) => (
  <EmptyPart>{children}</EmptyPart>
);

/** The value of the filter's option that keeps every row. */
const everyRow = "all";

/**
 * A list's search and one filter, held while the page shows: what they
 * leave of `rows`, for the bar to show above them once there are enough
 * (`findFrom`). `kindsOf` names each row's kinds; the filter offers only
 * the kinds some row has, each with how many have it.
 */
export const useFind = <Row,>({
  rows,
  textOf,
  filter,
}: {
  rows: readonly Row[];
  /** The words a search finds a row by. */
  textOf: (row: Row) => readonly (string | null | undefined)[];
  filter?: {
    label: string;
    /** "Every release": the option that keeps every row. */
    all: string;
    /** Every kind, in the order the filter offers them, with its words. */
    kinds: readonly { value: string; label: string }[];
    kindsOf: (row: Row) => readonly string[];
  };
}): Find<Row> => {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState(everyRow);
  const has = (row: Row, value: string) =>
    filter !== undefined && filter.kindsOf(row).includes(value);
  const counted = (filter?.kinds ?? []).flatMap((each) => {
    const count = rows.filter((row) => has(row, each.value)).length;
    return count === 0
      ? []
      : [{ value: each.value, label: `${each.label} (${count})` }];
  });
  // A kind no row has any more (the list was read again) keeps none out.
  const current = counted.some(({ value }) => value === kind) ? kind : everyRow;
  return {
    shown: rows.filter(
      (row) =>
        (current === everyRow || has(row, current)) &&
        matches(query, textOf(row))
    ),
    total: rows.length,
    query,
    setQuery,
    filter:
      filter === undefined || counted.length < 2
        ? null
        : {
            label: filter.label,
            items: [{ value: everyRow, label: filter.all }, ...counted],
            value: current,
            setValue: setKind,
          },
    offered: rows.length >= findFrom,
  };
};
