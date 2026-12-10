import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { formatAge } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { CollapsibleSection } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// Home's list of what waits on the person: a row each, the most urgent
// first, its source's mark (a check once settled this visit), what to do
// and what it is about, and how long it has waited. A row leads to its
// card (`?item=`). Past the first few, the rest fold under Show all.

/** Rows the list shows before Show all. */
export const SHOWN_ROWS = 6;

/** How long ago something came in, short, with the long words for a screen reader. */
export const HomeAge = ({ at }: { at: string }) => {
  const now = useMinute();
  const { short, long } = formatAge(at, now);
  return (
    <time aria-label={long} dateTime={at}>
      {short}
    </time>
  );
};

/** A row of the list. */
export interface HomeRow {
  item: HomeItem;
  /** Settled this visit: ticked and struck, until Home is read anew. */
  settled: boolean;
}

const HomeListRow = ({
  row: { item, settled },
  chosen,
}: {
  row: HomeRow;
  chosen: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Item active={chosen} asChild size="sm">
      <Link replace search={{ item: item.id }} to="/inbox">
        <ItemMedia>
          {settled ? (
            <CompletionCheckmark label={t`Done`} />
          ) : (
            <HomeSourceBadge source={item.source} />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            <span
              {...stylex.props(cardStyles.title, settled && cardStyles.struck)}
            >
              {item.title}
            </span>
          </ItemTitle>
          <ItemDescription>
            <span>{item.context}</span> · <HomeAge at={item.at} />
            {item.urgent ? (
              <>
                {" "}
                <Badge size="sm" variant="warning">
                  {t({
                    message: "Blocks work",
                    context: "inbox: something waits on this item",
                  })}
                </Badge>
              </>
            ) : null}
          </ItemDescription>
        </ItemContent>
      </Link>
    </Item>
  );
};

/** The list of what waits; past `SHOWN_ROWS`, the rest unfold while `all`. */
export const HomeList = ({
  rows,
  chosen,
  all,
}: {
  rows: readonly HomeRow[];
  /** The row whose card was picked. */
  chosen: string | undefined;
  all: boolean;
}) => {
  const { t } = useLingui();
  const shown = rows.slice(0, SHOWN_ROWS);
  const rest = rows.slice(SHOWN_ROWS);
  const row = (each: HomeRow) => (
    <HomeListRow
      chosen={each.item.id === chosen}
      key={each.item.id}
      row={each}
    />
  );
  return (
    <ItemGroup aria-label={t`What waits on you`}>
      {shown.map(row)}
      {rest.length === 0 ? null : (
        <CollapsibleSection as="li" open={all}>
          <ItemGroup>{rest.map(row)}</ItemGroup>
        </CollapsibleSection>
      )}
    </ItemGroup>
  );
};
