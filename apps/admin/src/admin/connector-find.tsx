/**
 * Finding in a long list of apps, for an organization's Connectors
 * (src/admin/connectors.tsx) and the apps every company asked for
 * (src/admin/integrations.tsx): a search that matches what a row says, any
 * other choices the page narrows by beside it, and how many rows show, said
 * to a screen reader as it changes. A short list needs none: each page
 * shows it only from `findFrom` rows.
 */
import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

/** How many rows a list holds before the page offers to search it. */
export const findFrom = 7;

const styles = stylex.create({
  // The controls over how many rows show.
  bar: { display: "grid", gap: space["2"] },
  // The search, and what else narrows the list beside it once there is
  // room; one under the other on a phone.
  controls: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "minmax(0, 1fr) minmax(0, 13rem)",
    },
    gap: space["2"],
  },
  count: { fontVariantNumeric: "tabular-nums" },
  // What says nothing matches, and the way back to every row.
  none: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
});

/** Words as a search compares them: lower case, without accents. */
const foldWords = (words: string): string =>
  words.normalize("NFD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase("en");

/**
 * Whether a row saying `words` is one `query` finds: each of the query's
 * words somewhere in them, in any order. An empty query finds every row.
 */
export const matches = (query: string, words: readonly string[]): boolean => {
  const said = foldWords(words.join(" "));
  return foldWords(query)
    .split(/\s+/u)
    .filter((word) => word !== "")
    .every((word) => said.includes(word));
};

/**
 * The search over a list and what else narrows it (`children`, a Choice),
 * with how many of its rows show: `shown` of `total` `noun`s.
 */
export const FindBar = ({
  label,
  placeholder,
  query,
  onQuery,
  shown,
  total,
  noun,
  children,
}: {
  /** What the search finds, for a screen reader ("Find an app"). */
  label: string;
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  shown: number;
  total: number;
  /** One row, and several: ["app", "apps"]. */
  noun: readonly [string, string];
  /** What else narrows it, beside the search: a Choice. */
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.bar)}>
    <div {...stylex.props(styles.controls)}>
      <InputGroup>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={label}
          autoComplete="off"
          onChange={(event) => {
            onQuery(event.target.value);
          }}
          placeholder={placeholder}
          spellCheck={false}
          type="search"
          value={query}
        />
      </InputGroup>
      {children}
    </div>
    <Text as="span" color="muted" size="sm">
      <span aria-live="polite" {...stylex.props(styles.count)}>
        {shown === total
          ? `${total} ${total === 1 ? noun[0] : noun[1]}`
          : `${shown} of ${total} ${total === 1 ? noun[0] : noun[1]}`}
      </span>
    </Text>
  </div>
);

/** Where a list goes while what is asked finds none of its rows: saying so, and the way back to all. */
export const NoneFound = ({
  children,
  onClear,
}: {
  children: ReactNode;
  onClear: () => void;
}) => (
  <div {...stylex.props(styles.none)}>
    <Text as="span" color="muted" size="sm">
      {children}
    </Text>
    <Button onClick={onClear} size="sm" variant="outline">
      Show all
    </Button>
  </div>
);
