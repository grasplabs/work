import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { BellIcon, CircleMinusIcon, Icon } from "@grasp-os/ui/lib/icons";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLinkProps } from "@tanstack/react-router";
import type { RefObject } from "react";

import { formatMeetingTime } from "../format.ts";
import { useMinute } from "../hooks/use-minute.ts";
import { useStands } from "../teammates/draft-words.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import type { CardOutcome } from "./home-card.tsx";
import type { DepartStage } from "./home-departed.ts";
import type { HomeItem } from "./home-items.ts";
import { listStyles } from "./home-list-styles.ts";
import { ItemBadge } from "./home-source-badge.tsx";
import { OutcomeMark } from "./mail/mail-parts.tsx";
import { isMail } from "./mail/mail-stack.ts";
import { markOf, receiptWords, whoOf } from "./mail/mail-words.ts";
import type { MailMark } from "./mail/mail-words.ts";
import { layout } from "./tray-styles.ts";

// Home's list of what waits on the person: a row each, in the cards'
// order and with their titles: its source's mark on a tile (a done/left
// mark once it left this visit, with a line drawn through its title), what
// to do, who it is from or when on a quiet line under it, and how much or
// how pressing at its end. All mail is one row. A row
// leads to its card (`?item=`), which is shown beside the list; its row
// stands out, also once what it leads to was settled. Past the first few,
// the rest fold under Show all. Only that row is the current one
// (`aria-current`): the address keeps the row last picked, which may have
// left since, so the router's own sense of the current link is left out.

/** Rows the list shows before Show all. */
export const SHOWN_ROWS = 6;

/** A row of the list. */
export interface HomeRow {
  item: HomeItem;
  /** How it left this visit, if it did: kept struck until it fades out. */
  outcome?: CardOutcome | undefined;
  /** Departure stage: struck while `striking` or `done`, collapsing while `leaving`. */
  stage?: DepartStage | undefined;
  /** All of Home's mail, as this one row. */
  mails?: {
    /** What became of them, once all of them left. */
    mark: MailMark | undefined;
    under: string;
    /** How many still wait. */
    left: number;
  };
}

const styles = stylex.create({
  // A phone has no room for the longest name on one line, so it goes on to
  // a second; inline, its strike runs through both.
  title: {
    display: { default: "block", [media.maxSm]: "inline" },
    whiteSpace: { default: "nowrap", [media.maxSm]: "normal" },
  },
});

/** The quiet line under a row's title: how the mails stand, who wrote, when it is, or whose it is. */
const useUnder = ({ item, outcome, mails }: HomeRow): string | undefined => {
  const now = useMinute();
  if (mails !== undefined) {
    return mails.under;
  }
  const { subject, title, context } = item;
  if (isMail(item)) {
    return outcome === undefined
      ? (whoOf(item.subject.entry) ?? item.subject.entry.subject ?? undefined)
      : receiptWords(outcome);
  }
  if (subject.kind === "brief" && subject.entry.kind === "meeting") {
    const { at, end } = subject.entry;
    return formatMeetingTime(at, end, now).when ?? undefined;
  }
  return context === "" || title.includes(context)
    ? item.source?.name
    : context;
};

/** The left row's mark once an item has left, matching the card head's mark. */
const RowLeftMark = ({ outcome }: { outcome: CardOutcome }) => {
  const { t } = useLingui();
  if (outcome.kind === "muted") {
    return <Icon icon={CircleMinusIcon} label={t`Left out`} />;
  }
  if (outcome.kind === "checked") {
    return outcome.card.state === "done" ? (
      <CompletionCheckmark label={t`Done`} />
    ) : (
      <Icon icon={CircleMinusIcon} label={t`Dismissed`} />
    );
  }
  if (outcome.kind === "sending") {
    return <OutcomeMark mark={markOf([outcome])} />;
  }
  if (outcome.kind === "setAside") {
    if (outcome.unneeded === true) {
      return <Icon icon={CircleMinusIcon} label={t`Dismissed`} />;
    }
    return outcome.state.status === "snoozed" ? (
      <Icon icon={BellIcon} label={t`For later`} />
    ) : (
      <CompletionCheckmark label={t`Done`} />
    );
  }
  return outcome.result === "declined" ? (
    <Icon icon={CircleMinusIcon} label={t`Declined`} />
  ) : (
    <CompletionCheckmark label={t`Done`} />
  );
};

/** Where a row comes from, on its tile; once it left, what became of it. */
const RowMark = ({ item, outcome, mails }: HomeRow) => {
  const mark = mails?.mark;
  if (outcome === undefined && mark === undefined) {
    return <ItemBadge item={item} />;
  }
  return (
    <span {...stylex.props(listStyles.tick)}>
      {mark === undefined ? null : <OutcomeMark mark={mark} />}
      {outcome === undefined ? null : <RowLeftMark outcome={outcome} />}
    </span>
  );
};

/** What stands at a row's end while it waits: how many mails are left, that a mail is urgent, or that a meeting is near. */
const RowEnd = ({ item, outcome, mails }: HomeRow) => {
  const { t } = useLingui();
  const now = useMinute();
  const { subject } = item;
  const stands = useStands();
  if (mails !== undefined) {
    const { left } = mails;
    return left === 0 ? null : (
      <Badge size="sm">
        {plural(left, { one: "# left", other: "# left" })}
      </Badge>
    );
  }
  if (outcome === undefined && subject.kind === "teammateDraft") {
    const { words, variant } = stands(subject.draft);
    return (
      <Badge size="sm" variant={variant}>
        {words}
      </Badge>
    );
  }
  if (outcome !== undefined || subject.kind !== "brief") {
    return null;
  }
  if (subject.entry.kind === "meeting") {
    const { at, end } = subject.entry;
    const { proximity } = formatMeetingTime(at, end, now);
    return proximity === null ? null : <Badge size="sm">{proximity}</Badge>;
  }
  return item.urgent ? (
    <Badge size="sm" variant="warning">{t`Urgent`}</Badge>
  ) : null;
};

/** Whether a row that left is finished: what was only put off comes back, and a reply on its way still may. */
const isStruck = ({ outcome, mails }: HomeRow): boolean => {
  const mark = outcome === undefined ? mails?.mark : markOf([outcome]);
  return mark === "done" || mark === "neutral";
};

const HomeListRow = ({
  row,
  selected,
  onPick,
}: {
  row: HomeRow;
  selected: boolean;
  /** `byKeys`: pressed from the keyboard. */
  onPick: (item: HomeItem, byKeys: boolean) => void;
}) => {
  const { item, stage } = row;
  const under = useUnder(row);
  const leaving = stage === "leaving";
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
        // A click from the keyboard counts no presses.
        onPick(item, event.detail === 0);
      }
    },
  });
  return (
    <li
      aria-hidden={leaving ? true : undefined}
      data-home-row={item.id}
      data-home-row-stage={stage ?? "open"}
      inert={leaving}
      {...stylex.props(
        stylex.defaultMarker(),
        listStyles.rowSlot,
        !leaving && arrival.rise,
        leaving && listStyles.rowLeaving
      )}
    >
      <div
        {...stylex.props(
          listStyles.rowInner,
          leaving && listStyles.rowClipping
        )}
      >
        <Item active={selected} asChild showChevron={false} size="sm">
          <a {...link} aria-current={selected ? "page" : undefined}>
            <ItemMedia>
              <RowMark {...row} />
            </ItemMedia>
            <ItemContent style={layout.grow}>
              <ItemTitle>
                <span
                  data-slot="home-row-title"
                  {...stylex.props(
                    listStyles.rowTitle,
                    listStyles.rowChosen,
                    styles.title,
                    isStruck(row) && listStyles.struck
                  )}
                >
                  {item.title}
                </span>
              </ItemTitle>
              {under === undefined ? null : (
                <Text
                  as="span"
                  color="muted"
                  size="sm"
                  style={layout.inline}
                  truncate
                >
                  {under}
                </Text>
              )}
            </ItemContent>
            <RowEnd {...row} />
          </a>
        </Item>
      </div>
    </li>
  );
};

/** The list of what waits; past `SHOWN_ROWS`, the rest unfold while `all`. */
export const HomeList = ({
  rows,
  selected,
  all,
  onPick,
  listRef,
}: {
  rows: readonly HomeRow[];
  /** The row whose card is looked at. */
  selected: string | undefined;
  all: boolean;
  /** `byKeys`: pressed from the keyboard. */
  onPick: (item: HomeItem, byKeys: boolean) => void;
  /** The list itself: how far the cards go down as it comes in above them. */
  listRef?: RefObject<HTMLUListElement | null>;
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
      ref={listRef}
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
