import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLinkProps } from "@tanstack/react-router";

import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import type { HomeItem } from "./home-items.ts";
import { listStyles } from "./home-list-styles.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// Home's list of what waits on the person: a row each, in the cards'
// order and with their titles, its source's mark on a tile (a check once
// settled this visit) and what to do, nothing more. A row leads to its
// card (`?item=`), which comes into view with a ring; the row of the card
// looked at stands out, and a row shows its chevron only under the pointer
// or with focus. Past the first few, the rest fold under Show all. Only
// that row is the current one (`aria-current`): the address keeps the row
// last picked, which the person may since have scrolled away from, so the
// router's own sense of the current link is left out.

/** Rows the list shows before Show all. */
export const SHOWN_ROWS = 6;

/** A row of the list. */
export interface HomeRow {
  item: HomeItem;
  /** Settled this visit: ticked and struck, until Home is read anew. */
  settled: boolean;
}

const HomeListRow = ({
  row: { item, settled },
  selected,
  onPick,
}: {
  row: HomeRow;
  selected: boolean;
  onPick: (id: string) => void;
}) => {
  const { t } = useLingui();
  const link = useLinkProps({
    to: "/inbox",
    search: { item: item.id },
    replace: true,
    onClick: (event) => {
      // A row opened elsewhere (a new tab or window) moves nothing here.
      const elsewhere =
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey;
      if (!elsewhere) {
        onPick(item.id);
      }
    },
  });
  return (
    <li {...stylex.props(stylex.defaultMarker(), arrival.rise)}>
      <Item active={selected} asChild showChevron={false} size="sm">
        <a {...link} aria-current={selected ? "page" : undefined}>
          <ItemMedia>
            {settled ? (
              <span {...stylex.props(listStyles.tick)}>
                <CompletionCheckmark label={t`Done`} />
              </span>
            ) : (
              <HomeSourceBadge source={item.source} />
            )}
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              <span
                {...stylex.props(
                  listStyles.rowTitle,
                  selected && listStyles.rowChosen,
                  settled && listStyles.struck
                )}
              >
                {item.title}
              </span>
            </ItemTitle>
          </ItemContent>
          <span aria-hidden="true" {...stylex.props(listStyles.rowChevron)}>
            <Icon icon={ChevronRightIcon} />
          </span>
        </a>
      </Item>
    </li>
  );
};

/** The list of what waits; past `SHOWN_ROWS`, the rest unfold while `all`. */
export const HomeList = ({
  rows,
  selected,
  all,
  onPick,
}: {
  rows: readonly HomeRow[];
  /** The row whose card is looked at. */
  selected: string | undefined;
  all: boolean;
  onPick: (id: string) => void;
}) => {
  const { t } = useLingui();
  const row = (each: HomeRow) => (
    <HomeListRow
      key={each.item.id}
      onPick={onPick}
      row={each}
      selected={each.item.id === selected}
    />
  );
  const rest = rows.slice(SHOWN_ROWS);
  return (
    <ul
      aria-label={t`What waits on you`}
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(listStyles.list, listStyles.listOutset)}
    >
      {rows.slice(0, SHOWN_ROWS).map((each) => row(each))}
      {rest.length === 0 ? null : (
        <CollapsibleSection as="li" open={all}>
          <ul
            // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
            role="list"
            {...stylex.props(listStyles.list)}
          >
            {rest.map((each) => row(each))}
          </ul>
        </CollapsibleSection>
      )}
    </ul>
  );
};
