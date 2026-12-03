import type { Identity } from "@grasp-os/shared/rpc";
import type {
  AppShellNavGroup,
  AppShellNavRow,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  BellIcon,
  ClockIcon,
  LayoutGridIcon,
  SunIcon,
  LightbulbIcon,
  ScanIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation } from "@tanstack/react-router";

import type { CoreConnection } from "../core-connection.ts";
import { formatAge } from "../format.ts";
import { useFrameRead } from "../frame/frame-read.ts";
import { useHorizonWords, useLayoutWords } from "./day-words.ts";
import { dayViews, entriesOf, horizons } from "./day.ts";
import type { DayEntry, DayView } from "./day.ts";
import { kindMark } from "./inbox-kind.tsx";
import { inboxItems, unread } from "./items.ts";
import type { InboxItem } from "./items.ts";
import { readWaiting } from "./read-waiting.ts";
import { sampleDayFor } from "./sample-day.ts";
import type { Waiting } from "./waiting.ts";

// The sidebar's Inbox view: the inbox's own navigation, the day as the
// page lays it out (useInboxGroups).
//
// What waits is read where the frame reads its counts (frame/frame-read.ts),
// without marking a notification read (only the inbox, which shows them
// whole, does that), and of the notifications only those still unread
// count. The counted items are the Inbox tab's dot too, so the view and the
// dot never disagree.

/** What waits, with the notifications already read left out: they need nothing. */
const unreadOnly = (waiting: Waiting): Waiting =>
  waiting.notifications.state === "ready"
    ? {
        ...waiting,
        notifications: {
          ...waiting.notifications,
          data: {
            ...waiting.notifications.data,
            page: {
              ...waiting.notifications.data.page,
              notifications:
                waiting.notifications.data.page.notifications.filter(
                  ({ read }) => !read
                ),
            },
          },
        },
      }
    : waiting;

/** The frame's read of what waits, one for each person who signs in. */
const reads = new WeakMap<
  Identity,
  (core: CoreConnection) => Promise<InboxItem[] | undefined>
>();

/**
 * What waits on `identity` and needs them, read without marking anything
 * read; none when core couldn't say any of it (the dot then shows nothing).
 */
const readFor = (
  identity: Identity
): ((core: CoreConnection) => Promise<InboxItem[] | undefined>) => {
  const known = reads.get(identity);
  if (known !== undefined) {
    return known;
  }
  const read = async (
    core: CoreConnection
  ): Promise<InboxItem[] | undefined> => {
    let said: InboxItem[] | undefined;
    try {
      const waiting = await readWaiting(core, identity, {
        markShownRead: false,
      });
      const items = inboxItems(
        unreadOnly(waiting),
        identity,
        new Date().toISOString()
      );
      // Nothing read and something unread: core couldn't say, so say nothing.
      if (items.length > 0 || unread(waiting).length === 0) {
        said = items;
      }
    } catch {
      // Core couldn't be read: say nothing.
    }
    return said;
  };
  reads.set(identity, read);
  return read;
};

/** What waits on the person and needs them; `undefined` until core says. */
export const useWaitingItems = (identity: Identity): InboxItem[] | undefined =>
  useFrameRead(readFor(identity)).value;

/** How many things the day holds, in words, for a screen reader. */
const waitingLabel = (count: number): string =>
  plural(count, {
    one: "# thing today",
    other: "# things today",
  });

/** Each layout's mark in the sidebar. */
const layoutMark: Record<DayView, IconData> = {
  day: SunIcon,
  quiet: ClockIcon,
  who: UsersIcon,
  focus: ScanIcon,
  lab: LightbulbIcon,
  basis: LayoutGridIcon,
};

/** An entry of the day as a sidebar row: its short name, its mark, and its time where it has one. */
const entryRow = (
  entry: DayEntry,
  v: DayView | undefined,
  openItem: unknown,
  now: Date,
  waitedLabel: (duration: string) => string
): AppShellNavRow => {
  const link = (
    <Link
      search={{ item: entry.id, ...(v === undefined ? {} : { v }) }}
      to="/inbox"
    />
  );
  if (entry.card !== undefined) {
    const { card } = entry;
    return {
      id: card.id,
      label: card.short ?? card.title,
      icon: card.source.logo ?? BellIcon,
      ...(card.at === undefined ? {} : { end: card.at }),
      render: link,
      current: openItem === card.id,
    };
  }
  const { item } = entry;
  const age = item.date === "" ? undefined : formatAge(item.date, now);
  return {
    id: item.id,
    label: item.title,
    icon: kindMark[item.kind],
    ...(age === undefined
      ? {}
      : { end: age.short, endText: waitedLabel(age.long) }),
    render: link,
    current: openItem === item.id,
  };
};

/**
 * The Inbox view's groups: the inbox's own navigation. First Today, the
 * whole day with its count, and the three layouts the page can take;
 * then a group for each part of the day (Now, Later today, This week),
 * each entry a row to its card. It reads the same day as the page
 * (day.ts, sample-day.ts), so the two agree. None while the day is
 * empty, when the sidebar's `empty` sentence shows.
 */
export const useInboxGroups = (
  items: readonly InboxItem[] | undefined
): AppShellNavGroup[] => {
  const { t, i18n } = useLingui();
  const { pathname, search } = useLocation();
  const horizonWords = useHorizonWords();
  const layoutWords = useLayoutWords();
  const waitedLabel = (duration: string): string => t`Waiting for ${duration}`;
  const entries = entriesOf(items ?? [], sampleDayFor(i18n.locale).cards);
  if (entries.length === 0) {
    return [];
  }
  const onInbox = pathname === "/inbox";
  const asked: { item?: unknown; v?: unknown } = search;
  const openItem = onInbox ? asked.item : undefined;
  const v = dayViews.find((each) => each === asked.v);
  const shownView: DayView = v ?? "day";
  const today: AppShellNavRow = {
    id: "view-today",
    label: t({ message: "Today", context: "sidebar: the inbox's whole day" }),
    icon: BellIcon,
    count: entries.length,
    countText: waitingLabel(entries.length),
    render: <Link search={v === undefined ? {} : { v }} to="/inbox" />,
    // The layout rows under it say which way the day is shown: one row
    // stands chosen at a time.
    current: false,
  };
  const layouts: AppShellNavRow[] = dayViews.map((each) => ({
    id: `layout-${each}`,
    label: layoutWords[each],
    icon: layoutMark[each],
    render: <Link search={{ v: each }} to="/inbox" />,
    current: onInbox && shownView === each,
  }));
  const now = new Date();
  // The day's own cards by its parts; what waits on the person (an
  // approval, a share, a question from a workflow or an App) in a group of
  // its own, each with how long it has waited, so the day's times and the
  // waiting ages never mix in one list.
  const parts: AppShellNavGroup[] = horizons.flatMap((horizon) => {
    const rows = entries
      .filter((entry) => entry.card !== undefined && entry.horizon === horizon)
      .map((entry) => entryRow(entry, v, openItem, now, waitedLabel));
    return rows.length === 0
      ? []
      : [{ id: `inbox-${horizon}`, label: horizonWords[horizon], rows }];
  });
  const waitingRows = entries
    .filter((entry) => entry.item !== undefined)
    .map((entry) => entryRow(entry, v, openItem, now, waitedLabel));
  const waiting: AppShellNavGroup[] =
    waitingRows.length === 0
      ? []
      : [
          {
            id: "inbox-waiting",
            label: t`What waits on you`,
            rows: waitingRows,
          },
        ];
  return [
    { id: "inbox-views", rows: [today, ...layouts] },
    ...parts,
    ...waiting,
  ];
};
