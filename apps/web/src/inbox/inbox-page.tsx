import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Container } from "@grasp-os/ui/components/container";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemDetail as ItemNote,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Section } from "@grasp-os/ui/components/section-header";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { PagePanel } from "../frame/page-panel.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { useWide } from "../frame/wide.ts";
import { notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { AllClear } from "./all-clear.tsx";
import {
  DayCardView,
  DayDetail,
  WaitingCard,
  WaitingGroup,
} from "./day-card.tsx";
import { useHorizonWords } from "./day-words.ts";
import { entriesOf, horizons, partOfDay } from "./day.ts";
import type { Day, DayCard, DayEntry, DayView } from "./day.ts";
import { kindLabel } from "./inbox-kind.tsx";
import { inboxStyles } from "./inbox-styles.ts";
import { ItemDetail } from "./item-detail.tsx";
import type { Frame } from "./item-detail.tsx";
import type { InboxItem } from "./items.ts";
import { BasisBoard } from "./lab/basis.tsx";
import { labDayFor } from "./lab/lab-day.ts";
import { DirectionsBoard } from "./lab/lab.tsx";
import { StreamDay } from "./lab/stream.tsx";
import { toolDayFor } from "./lab/tools-day.ts";
import { orderOf, placeIn, skip, stepFrom } from "./walk.ts";

// The Inbox, on Damsko, laid out as #2503's: what waits on the person, to
// work through quickly. The list is the page, under its bar; beside a wide
// list, seated by the frame (page-panel.tsx) from the bar's top down, Damsko's side
// panel holds the walk through what waits at its head ("1 of 3", back,
// next, Skip), the item to decide, then its facts. On a phone the list
// stands alone and a row opens the panel in a sheet. The open item is the
// page's address (`?item=<id>`), so a link, Back and a reload keep it; J
// and K (or the arrow keys in the list) go to the next and the one before;
// a settled item leaves the list and the one after it opens in its place.
// No tabs: what happened is Settings' audit trail. The weekly report stands
// at the head of the list once it is ready, quietly under it on other
// days. Items come from items.ts.

const styles = stylex.create({
  // The walk's head: where in what waits the item is, between its arrows, and Skip apart.
  // A row of its own on the line of the page's bar, kept clear of the
  // chat's button, which stands over the panel's top end corner
  // (frame/app-frame.tsx): raised by the panel's own room at its top.
  walk: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: `calc(-1 * ${space["4"]})`,
    paddingInlineEnd: `calc(${size.sidebarIconButton} + ${space["2"]})`,
  },
  place: { fontVariantNumeric: "tabular-nums" },
  skip: { marginInlineStart: "auto" },
  // The day, the page itself: it scrolls under its bar, and the chat box
  // floats over its foot, so the last card can always be moved clear of it.
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockStart: space["7"],
    // Room for the chat's box and, over it, a notice such as "Connect an
    // AI provider", so the last row is never under them.
    paddingBlockEnd: `calc(${space["24"]} + ${space["24"]})`,
    paddingInline: space["6"],
  },
  // The day's parts, each a quiet name over its cards.
  day: { display: "flex", flexDirection: "column", gap: space["8"] },
  partName: { margin: 0 },
  cards: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // One thing at a time: its walk's head, then it whole.
  focus: { display: "flex", flexDirection: "column", gap: space["4"] },
  // What comes next, under the one thing: a quiet list of links.
  next: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // The panel's parts stand as its own children, its gap between them.
  inspector: { display: "contents" },
  // Nothing waits: the report's row stands under the Empty, at a list's width.
  emptyFoot: {
    width: "100%",
    maxWidth: "24rem",
    marginInline: "auto",
  },
});

/** Whether a key press belongs to something being typed, not to the inbox. */
const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest("input, textarea, select, [role='textbox']") !== null);

/** A part of the day the page shows under one quiet name: by when, or by who. */
interface DayGroup {
  key: string;
  name: string;
  entries: DayEntry[];
}

/**
 * The day's parts: by when (now, later today, this week), or by who it is
 * about, what waits on an answer and what Grasp brings on its own apart;
 * each in the order the walk takes.
 */
const useGroups = (list: readonly DayEntry[], view: DayView): DayGroup[] => {
  const { t } = useLingui();
  const words = useHorizonWords();
  if (view !== "who") {
    return horizons.map((horizon) => ({
      key: horizon,
      name: words[horizon],
      entries: list.filter((entry) => entry.horizon === horizon),
    }));
  }
  const whose = (entry: DayEntry): string => {
    if (entry.item !== undefined) {
      return t`Waiting on your answer`;
    }
    return entry.card.about ?? t`From Grasp`;
  };
  const names = [...new Set(list.map(whose))];
  return names.map((name) => ({
    key: name,
    name,
    entries: list.filter((entry) => whose(entry) === name),
  }));
};

/** A card the day shows: one of the Brain's, or what waits of one kind, side by side. */
type Block =
  | { card: DayCard; items?: undefined }
  | { card?: undefined; items: InboxItem[] };

/** The cards of a part of the day: what waits of one kind together in one, in the order they stand. */
const blocksOf = (part: readonly DayEntry[]): Block[] => {
  const blocks: Block[] = [];
  for (const entry of part) {
    const last = blocks.at(-1);
    if (entry.item === undefined) {
      blocks.push({ card: entry.card });
    } else if (last?.items?.[0]?.kind === entry.item.kind) {
      last.items.push(entry.item);
    } else {
      blocks.push({ items: [entry.item] });
    }
  }
  return blocks;
};

/**
 * The day: now, later today and this week, each a section of cards whose
 * titles open them beside it; the arrow keys move from card to card.
 */
const DayList = ({
  list,
  view,
  selected,
  onOpen,
}: {
  list: readonly DayEntry[];
  view: DayView;
  selected: DayEntry | undefined;
  onOpen: (id: string, focus: boolean) => void;
}) => {
  const groups = useGroups(list, view);
  const step = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const at = list.findIndex(({ id }) => id === selected?.id);
    const next = list[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (next !== undefined) {
      event.preventDefault();
      onOpen(next.id, true);
    }
  });
  // On the day's own element, not as props: it is no control of its own.
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = element.current;
    const key = (event: globalThis.KeyboardEvent) => {
      step(event);
    };
    box?.addEventListener("keydown", key);
    return () => {
      box?.removeEventListener("keydown", key);
    };
  }, []);
  return (
    <div data-inbox-day ref={element} {...stylex.props(styles.day)}>
      {groups.map(({ key, name, entries: part }, index) => {
        if (part.length === 0) {
          return null;
        }
        const id = `inbox-part-${index}`;
        return (
          <Section aria-labelledby={id} key={key}>
            {/* The part's name, quiet, as a label over its cards. */}
            <h2 id={id} {...stylex.props(styles.partName)}>
              <Text as="span" color="muted" size="sm">
                {name}
              </Text>
            </h2>
            <ul aria-label={name} {...stylex.props(styles.cards)}>
              {blocksOf(part).map((block) => {
                if (block.card !== undefined) {
                  return (
                    <DayCardView
                      card={block.card}
                      key={block.card.id}
                      onOpen={() => {
                        onOpen(block.card.id, false);
                      }}
                    />
                  );
                }
                const [only] = block.items;
                if (block.items.length === 1 && only !== undefined) {
                  return (
                    <WaitingCard
                      item={only}
                      key={only.id}
                      onOpen={() => {
                        onOpen(only.id, false);
                      }}
                    />
                  );
                }
                return (
                  <WaitingGroup
                    items={block.items}
                    key={block.items.map((each) => each.id).join(" ")}
                    onOpen={(entry) => {
                      onOpen(entry, false);
                    }}
                  />
                );
              })}
            </ul>
          </Section>
        );
      })}
    </div>
  );
};

/** The day's greeting, by the part of the day it is, with the person's first name. */
const useGreeting = (name: string | undefined): string => {
  const { t } = useLingui();
  const first = name?.trim().split(/\s+/u)[0] ?? "";
  const part = partOfDay(new Date().getHours());
  if (first === "") {
    return {
      morning: t`Good morning`,
      afternoon: t`Good afternoon`,
      evening: t`Good evening`,
    }[part];
  }
  return {
    morning: t`Good morning, ${first}`,
    afternoon: t`Good afternoon, ${first}`,
    evening: t`Good evening, ${first}`,
  }[part];
};

/**
 * Nothing in the list: nothing waits, with the report's row under it; or
 * nothing loaded, said as a failure with Try again, never as an empty inbox.
 */
const NoItems = ({
  failed,
  foot,
}: {
  failed: readonly string[];
  foot: ReactNode;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  if (failed.length === 0) {
    return (
      <>
        <Empty size="lg">
          <EmptyHeader>
            <AllClear />
            <EmptyTitle level={2}>{t`Nothing waits for you`}</EmptyTitle>
          </EmptyHeader>
        </Empty>
        {foot === undefined ? null : (
          <div {...stylex.props(styles.emptyFoot)}>{foot}</div>
        )}
      </>
    );
  }
  return (
    <Empty size="lg" variant="destructive">
      <EmptyHeader>
        <EmptyMedia />
        <EmptyTitle level={2}>{t`The inbox didn't load`}</EmptyTitle>
        <EmptyDescription>{failed.join(" ")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {/* Reads the inbox again, and works until it has. */}
        <Button
          errorText={t`Not loaded`}
          loadingText={t`Trying again…`}
          onClick={async () => {
            await router.invalidate({ sync: true });
          }}
          successText={t`Loaded`}
        >
          {t`Try again`}
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/**
 * The walk's head over the item: where in what waits it is, the one before
 * and the next (round and round), and Skip, which puts it at the back.
 */
const WalkHead = ({
  place,
  count,
  onStep,
  onSkip,
  onClose,
}: {
  /** Where the item stands in what waits; undefined once it waits no more. */
  place: number | undefined;
  count: number;
  onStep: (by: 1 | -1) => void;
  onSkip: () => void;
  /** Closes the panel, back to the day alone; none where it stays open. */
  onClose?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  // One alone has nowhere to go: no head. One kept after it waits no more
  // has the rest to go on to.
  if (place === undefined ? count < 1 : count < 2) {
    return null;
  }
  return (
    <div {...stylex.props(styles.walk)}>
      <Button
        aria-label={t`The one before`}
        onClick={() => {
          onStep(-1);
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ChevronLeftIcon} />
      </Button>
      <span {...stylex.props(styles.place)}>
        <Text as="span" color="muted" size="sm">
          {place === undefined ? (
            <Trans>No longer waits for you</Trans>
          ) : (
            <Trans>
              {place} of {count}
            </Trans>
          )}
        </Text>
      </span>
      <Button
        aria-label={t`The next one`}
        onClick={() => {
          onStep(1);
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ChevronRightIcon} />
      </Button>
      {/* Skipping is no answer: it stands apart from the item's own. */}
      {place === undefined ? null : (
        <span {...stylex.props(styles.skip)}>
          <Button onClick={onSkip} size="sm" variant="ghost">
            <Trans context="put a to-do card at the back of the pile">
              Skip
            </Trans>
          </Button>
        </span>
      )}
      {onClose === undefined ? null : (
        <Button
          aria-label={t({
            message: "Close",
            context: "closes the inbox panel",
          })}
          onClick={onClose}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      )}
    </div>
  );
};

/** An item's heading: an approval's title (approval-request.tsx), or a card's (item-detail.tsx). */
const itemHeading = "[data-item-heading]";

/** Whether focus fell to the page: its element went, or was turned off. */
const focusFell = (): boolean => {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    !active.isConnected ||
    active.matches(":disabled")
  );
};

/** What is known about the item, in the panel under it: each fact, its label at the row's end. */
const Facts = ({ item }: { item: InboxItem }) => {
  const { t } = useLingui();
  if (item.facts.length === 0) {
    return null;
  }
  return (
    <SidePanelSection title={t`Facts`}>
      <ItemGroup aria-label={t`Facts`}>
        {item.facts.map(({ label, value }, index) => (
          <Fragment key={label}>
            {index === 0 ? null : <ItemSeparator />}
            <Item size="xs">
              <ItemContent>
                <ItemTitle>
                  {value}
                  <ItemNote>{label}</ItemNote>
                </ItemTitle>
              </ItemContent>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
    </SidePanelSection>
  );
};

/** The one thing in view, whole: a card of the Brain's, or something to answer. */
const Shown = ({
  entry,
  frame,
}: {
  entry: DayEntry;
  frame: Omit<Frame, "item">;
}) =>
  entry.item === undefined ? (
    <DayDetail card={entry.card} key={entry.card.id} />
  ) : (
    <ItemDetail key={entry.item.id} {...frame} item={entry.item} />
  );

/**
 * The panel's content: the walk's head, the one thing in view, answered
 * in place, then, for what waits, what is known about it. One element
 * holds them for the focus to find the item's heading in, laid out as the
 * panel's own.
 */
const Inspector = ({
  head,
  entry,
  frame,
  ref,
}: {
  head: ReactNode;
  entry: DayEntry;
  frame: Omit<Frame, "item">;
  ref: RefObject<HTMLDivElement | null>;
}) => (
  <SidePanelContent>
    <div ref={ref} {...stylex.props(styles.inspector)}>
      {head}
      <Shown entry={entry} frame={frame} />
      {entry.item === undefined ? null : <Facts item={entry.item} />}
    </div>
  </SidePanelContent>
);

/**
 * The item the panel shows: the one whose answer core refused while it is
 * kept, as it is now if it still waits, else as it was; otherwise the one
 * selected. With where it stands in the list, and whether it waits no
 * more (`gone`: kept, with nothing left to answer).
 */
const shownOf = (
  list: readonly DayEntry[],
  selected: DayEntry | undefined,
  refused: DayEntry | undefined
): { item: DayEntry | undefined; place: number; gone: boolean } => {
  const item =
    refused === undefined
      ? selected
      : (list.find(({ id }) => id === refused.id) ?? refused);
  const place =
    item === undefined ? -1 : list.findIndex(({ id }) => id === item.id);
  return { item, place, gone: item !== undefined && place === -1 };
};

/** An item whose answer core refused, with the row chosen then. */
interface Refused {
  item: DayEntry;
  chosen: string | undefined;
}

/** The item kept after its answer was refused: while the row chosen then still is. */
const keptOf = (
  refused: Refused | undefined,
  chosen: string | undefined
): DayEntry | undefined =>
  refused?.chosen === chosen ? refused?.item : undefined;

/**
 * The item selected: the one chosen; once it waits no more, the one that
 * came after it, now in its place, the first after the last (walk.ts).
 * With the address that one takes from then on (`successor`), so a reload
 * opens it again: none while the one chosen still waits, or is kept after
 * a refusal, whose address it still is.
 */
const selectedIn = (
  list: readonly DayEntry[],
  chosen: string | undefined,
  at: number,
  kept: DayEntry | undefined
): { selected: DayEntry | undefined; successor: string | undefined } => {
  const selected =
    list[
      placeIn(
        list.map(({ id }) => id),
        { id: chosen ?? "", index: at }
      )
    ];
  const moved =
    chosen !== undefined &&
    kept === undefined &&
    selected !== undefined &&
    selected.id !== chosen;
  return { selected, successor: moved ? selected.id : undefined };
};

/** Puts `item` in the page's address in place of the one there, once there is one. */
const useAddressOf = (item: string | undefined): void => {
  const navigate = useNavigate();
  useEffect(() => {
    if (item !== undefined) {
      void navigate({
        from: "/inbox",
        to: "/inbox",
        search: (before) => ({ ...before, item }),
        replace: true,
      });
    }
  }, [navigate, item]);
};

/**
 * The panel beside a wide list, seated by the frame beside the page, bar
 * and all, so the chat box centres over the list alone; on a phone, its
 * sheet, open once a row is chosen.
 */
const Beside = ({
  wide,
  reading,
  label,
  onBack,
  children,
}: {
  wide: boolean;
  reading: boolean;
  label: string;
  onBack: () => void;
  children: ReactNode;
}) => {
  if (wide) {
    // Beside the list whenever the window is wide: the page says when.
    return (
      <PagePanel label={label} open pageMinWidth={0}>
        <SidePanel aria-label={label}>{children}</SidePanel>
      </PagePanel>
    );
  }
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) {
          onBack();
        }
      }}
      open={reading}
    >
      <SheetContent side="end">
        <SheetHeader>
          <SheetTitle>{label}</SheetTitle>
        </SheetHeader>
        <SidePanel aria-label={label} framed={false}>
          {children}
        </SidePanel>
      </SheetContent>
    </Sheet>
  );
};

/** The page's own column: its bar, named Inbox, then what stands under it. */
// The day's layout is switched in the sidebar's Inbox view
// (sidebar-inbox.tsx), so the bar stays calm.
const PageColumn = ({ children }: { children: ReactNode }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(inboxStyles.column)}>
      <SiteHeader crumbs={[{ label: t`Inbox` }]} />
      {children}
    </div>
  );
};

/**
 * The list as the page, under its bar: no card, no tabs, what failed to
 * load over it, the report's row at its head. Empty beside an item kept
 * after it waits no more: nothing else waits.
 */
const ListColumn = ({
  list,
  failed,
  selected,
  onOpen,
  foot,
  tail,
  note,
  name,
  view,
}: {
  list: readonly DayEntry[];
  view: DayView | undefined;
  failed: readonly string[];
  selected: DayEntry | undefined;
  onOpen: (id: string, focus: boolean) => void;
  foot: ReactNode;
  tail: ReactNode;
  /** The Brain's note on the day; how many things there are, without one. */
  note: string | undefined;
  /** The person's name, for the greeting. */
  name: string | undefined;
}) => {
  const { t, i18n } = useLingui();
  const greeting = useGreeting(name);
  if (view === "day") {
    return (
      <PageColumn>
        <div {...stylex.props(styles.pane)}>
          <StreamDay
            day={labDayFor(i18n.locale)}
            name={name}
            tools={toolDayFor(i18n.locale)}
          />
        </div>
      </PageColumn>
    );
  }
  if (view === "basis") {
    return (
      <PageColumn>
        <div {...stylex.props(styles.pane)}>
          <Container size="lg">
            <PageHeader
              description={t`The foundation under the clean card, tried many ways: stacked sources, hover cards, pills, rows measured, and how many pills a card may carry.`}
              title={t({
                message: "Foundations",
                context:
                  "inbox layout: the board that tests the cards' foundation",
              })}
            />
            <BasisBoard />
          </Container>
        </div>
      </PageColumn>
    );
  }
  if (view === "lab") {
    return (
      <PageColumn>
        <div {...stylex.props(styles.pane)}>
          <Container size="lg">
            <PageHeader
              description={t`One card crafted five ways, each with the same three cards. Rest on a pill, a time, a figure or a face to see more. Choose one, and it goes everywhere.`}
              title={t({
                message: "Directions",
                context: "inbox layout: looks for the cards to choose from",
              })}
            />
            <DirectionsBoard />
          </Container>
        </div>
      </PageColumn>
    );
  }
  if (list.length === 0) {
    return (
      <PageColumn>
        <div {...stylex.props(inboxStyles.list, inboxStyles.listEmpty)}>
          <NoItems failed={failed} foot={foot ?? tail} />
        </div>
      </PageColumn>
    );
  }
  // By who, the Brain's note on the day leads; by time, the day speaks
  // for itself.
  const line =
    view === "quiet"
      ? undefined
      : (note ??
        plural(list.length, {
          one: "One thing is ready for you.",
          other: "# things are ready for you.",
        }));
  return (
    <PageColumn>
      <div {...stylex.props(styles.pane)}>
        <Container>
          <PageHeader description={line} title={greeting} />
          {failed.map((text) => (
            <Alert key={text} variant="warning">
              <AlertDescription>{text}</AlertDescription>
            </Alert>
          ))}
          {foot}
          <DayList
            list={list}
            onOpen={onOpen}
            selected={selected}
            view={view ?? "quiet"}
          />
          {tail}
        </Container>
      </div>
    </PageColumn>
  );
};

/** Up to three of what comes after the one in view, from `after` round to it. */
const nextOf = (
  list: readonly DayEntry[],
  shown: string,
  after: number
): DayEntry[] =>
  [...list.slice(after), ...list.slice(0, after)]
    .filter(({ id }) => id !== shown)
    .slice(0, 3);

/**
 * How the page stands: one thing at a time, in the page's column; or the
 * day, with the panel beside it. The day stands alone until something in
 * it is opened, and its panel closes back to it; what waits alone, with
 * no day, shows its first beside the list, always.
 */
const layoutOf = ({
  day,
  view,
  wide,
  chosen,
}: {
  day: boolean;
  view: DayView;
  wide: boolean;
  chosen: string | undefined;
}): { focus: boolean; beside: boolean; closable: boolean } => {
  if (!day) {
    return { focus: false, beside: true, closable: false };
  }
  return {
    focus: view === "focus",
    beside: chosen !== undefined,
    closable: wide && view !== "focus",
  };
};

/**
 * What the panel beside it is called: for a card of the day, who it is
 * about, else its title; for what waits, its kind.
 */
const labelOf = (entry: DayEntry, i18n: I18n): string =>
  entry.item === undefined
    ? (entry.card.about ?? entry.card.title)
    : i18n._(kindLabel[entry.item.kind]);

/** What a thing of the day is called, in a list of what comes next. */
const titleOf = (entry: DayEntry): string =>
  entry.item === undefined ? entry.card.title : entry.item.title;

/**
 * The day one at a time: where in it the person is, the one thing whole
 * in the page's column, and quietly under it what comes next.
 */
const FocusColumn = ({
  head,
  next,
  name,
  children,
}: {
  head: ReactNode;
  next: readonly DayEntry[];
  name: string | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const greeting = useGreeting(name);
  return (
    <PageColumn>
      <div {...stylex.props(styles.pane)}>
        <Container size="sm">
          <PageHeader title={greeting} />
          <div {...stylex.props(styles.focus)}>
            {head}
            {children}
          </div>
          {next.length === 0 ? null : (
            <Section aria-labelledby="inbox-next">
              <h2 id="inbox-next" {...stylex.props(styles.partName)}>
                <Text as="span" color="muted" size="sm">
                  {t({ message: "Next", context: "inbox: what comes next" })}
                </Text>
              </h2>
              <ul data-inbox-day {...stylex.props(styles.next)}>
                {next.map((entry) => (
                  <li key={entry.id}>
                    <Text as="span" color="muted" size="sm">
                      <TextLink asChild variant="plain">
                        <Link
                          data-entry={entry.id}
                          from="/inbox"
                          replace
                          search={(before) => ({ ...before, item: entry.id })}
                          to="/inbox"
                        >
                          {titleOf(entry)}
                        </Link>
                      </TextLink>
                    </Text>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </Container>
      </div>
    </PageColumn>
  );
};

/**
 * The list and, beside it or in a sheet, the walk through it: the item
 * shown with its head.
 */
const ToDo = ({
  items,
  day,
  view,
  name,
  chosen,
  notLoaded,
  onSaid,
  foot,
  tail,
}: {
  items: readonly InboxItem[];
  day: Day | undefined;
  view: DayView;
  name: string | undefined;
  chosen: string | undefined;
  notLoaded: readonly Loaded<unknown>[];
  onSaid: (said: string) => void;
  /** What stands at the head of the list: the weekly report, once it is ready. */
  foot: ReactNode;
  /** What stands quietly under the list: the week's report so far. */
  tail: ReactNode;
}) => {
  const { i18n } = useLingui();
  const navigate = useNavigate();
  const wide = useWide();
  // Where the open item stood, so the one after it opens once it is settled.
  const [at, setAt] = useState(0);
  // What was skipped this visit, last skipped last: it waits at the back.
  const [skipped, setSkipped] = useState<readonly string[]>([]);
  // An item whose answer core refused, kept in place with core's reason
  // until the person moves on: read again, it may wait no more (answered
  // elsewhere), and the one after it must not take its place, its answers
  // under the pointer, before the refusal is read. Kept with the row chosen
  // then: once the person chooses another, it goes.
  const [refused, setRefused] = useState<Refused>();
  const kept = keptOf(refused, chosen);
  if (refused !== undefined && kept === undefined) {
    setRefused(undefined);
  }
  // The item an answer settled: the one that opens in its place holds its
  // answers back a moment (item-detail.tsx).
  const [answered, setAnswered] = useState<string>();
  // Once an answer is through or refused, focus that fell to the page (the
  // button pressed went with its item, or was turned off) goes to the
  // heading of the item in view: the one after it, or the one kept.
  const panel = useRef<HTMLDivElement>(null);
  const [landed, setLanded] = useState(0);
  useEffect(() => {
    if (landed > 0 && focusFell()) {
      panel.current
        ?.querySelector<HTMLElement>(itemHeading)
        ?.focus({ preventScroll: true });
    }
  }, [landed]);
  const entries = entriesOf(items, day?.cards ?? []);
  const ids = entries.map(({ id }) => id);
  const list = orderOf(ids, skipped).flatMap(
    (id) => entries.find((entry) => entry.id === id) ?? []
  );
  const index = list.findIndex(({ id }) => id === chosen);
  if (index !== -1 && index !== at) {
    setAt(index);
  }
  const { selected, successor } = selectedIn(list, chosen, at, kept);
  useAddressOf(successor);
  const { item: shownItem, place, gone } = shownOf(list, selected, kept);
  // A row was chosen: on a phone its sheet opens.
  const reading = chosen !== undefined && shownItem !== undefined;

  const open = (id: string, focus: boolean) => {
    setRefused(undefined);
    setAnswered(undefined);
    void navigate({
      from: "/inbox",
      to: "/inbox",
      search: (before) => ({ ...before, item: id }),
      replace: true,
    });
    if (focus) {
      // The row keeps the focus as the keys move it, as a list's would.
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLAnchorElement>(
            `a[href$="item=${encodeURIComponent(id)}"]`
          )
          ?.focus();
      });
    }
  };
  // One on or one back, round and round, as the arrows and J and K go.
  // From an item kept after it waits no more: on to the one that came
  // after it, now in its place, or back to the one before.
  const step = (by: 1 | -1) => {
    const from = gone ? at - (by === 1 ? 1 : 0) : place;
    const next = list[stepFrom(list.length, from, by)];
    if (next !== undefined) {
      open(next.id, false);
    }
  };
  const skipShown = () => {
    if (shownItem === undefined || gone) {
      return;
    }
    const after = skip(ids, {
      at: { id: shownItem.id, index: place },
      skipped,
    });
    setSkipped(after.skipped);
    if (after.at !== null) {
      open(after.at.id, false);
    }
  };
  const back = () => {
    setRefused(undefined);
    setAnswered(undefined);
    void navigate({
      from: "/inbox",
      to: "/inbox",
      search: (before) => ({ ...before, item: undefined }),
      replace: true,
    });
  };

  // J and K anywhere on the page, but not while something is typed: the
  // next one and the one before, as the arrows go.
  const onKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (
      (event.key !== "j" && event.key !== "k") ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      typing(event.target) ||
      shownItem === undefined
    ) {
      return;
    }
    event.preventDefault();
    step(event.key === "j" ? 1 : -1);
  });
  useEffect(() => {
    const listen = (event: globalThis.KeyboardEvent) => {
      onKey(event);
    };
    document.addEventListener("keydown", listen);
    return () => {
      document.removeEventListener("keydown", listen);
    };
  }, []);

  // Each reason once: when several reads fail for the same reason (Grasp
  // can't be reached), it is said once, not once per read.
  const failed = [
    ...new Set(notLoaded.flatMap((part) => notLoadedText(part, i18n) ?? [])),
  ];
  if (shownItem === undefined) {
    return (
      <div {...stylex.props(inboxStyles.page)}>
        <PageColumn>
          <div {...stylex.props(inboxStyles.list, inboxStyles.listEmpty)}>
            <NoItems failed={failed} foot={foot ?? tail} />
          </div>
        </PageColumn>
      </div>
    );
  }
  const layout = layoutOf({ day: day !== undefined, view, wide, chosen });
  const head = (
    <WalkHead
      count={list.length}
      onClose={layout.closable ? back : undefined}
      onSkip={skipShown}
      onStep={step}
      place={gone ? undefined : place + 1}
    />
  );
  const label = labelOf(shownItem, i18n);
  const frame = {
    arriving: answered !== undefined && answered !== shownItem.id,
    gone,
    onLanded: () => {
      setLanded((count) => count + 1);
    },
    onRefused: () => {
      setRefused({ item: shownItem, chosen });
    },
    onSaid: (said: string) => {
      // Through at last, after a refusal: kept no longer, the one after
      // it opens in its place.
      setRefused(undefined);
      setAnswered(shownItem.id);
      onSaid(said);
    },
  };
  if (layout.focus) {
    return (
      <div {...stylex.props(inboxStyles.page)}>
        <FocusColumn
          head={head}
          name={name}
          next={nextOf(list, shownItem.id, gone ? at : place + 1)}
        >
          <div ref={panel} {...stylex.props(styles.inspector)}>
            <Shown entry={shownItem} frame={frame} />
          </div>
        </FocusColumn>
      </div>
    );
  }
  return (
    <div {...stylex.props(inboxStyles.page)}>
      <ListColumn
        failed={failed}
        foot={foot}
        list={list}
        name={name}
        note={day?.note}
        onOpen={open}
        selected={wide || reading ? shownItem : undefined}
        tail={tail}
        view={day === undefined ? undefined : view}
      />
      {layout.beside ? (
        <Beside label={label} onBack={back} reading={reading} wide={wide}>
          <Inspector entry={shownItem} frame={frame} head={head} ref={panel} />
        </Beside>
      ) : null}
    </div>
  );
};

/**
 * The inbox. `notLoaded` are the parts of what waits that couldn't be
 * read, said above the list rather than left to look like nothing waits.
 */
export const InboxPage = ({
  items,
  day,
  view = "quiet",
  name,
  chosen,
  notLoaded,
  foot,
  tail,
}: {
  items: readonly InboxItem[];
  /** The day as the Brain wrote it: its note and its cards, beside what waits. */
  day?: Day;
  /** The person's name, for the greeting. */
  name?: string;
  /** The item open, by its ID: the list's first when none is; the one after it once it waits no more. */
  chosen?: string;
  notLoaded: readonly Loaded<unknown>[];
  /** What stands at the head of the list: the weekly report, once it is ready. */
  foot?: ReactNode;
  /** What stands quietly under the list: the week's report so far. */
  tail?: ReactNode;
  /** How the day is laid out: by when, by who, or one at a time. */
  view?: DayView;
}) => {
  const [said, setSaid] = useState("");
  return (
    <>
      <ToDo
        chosen={chosen}
        day={day}
        foot={foot}
        items={items}
        name={name}
        notLoaded={notLoaded}
        onSaid={setSaid}
        tail={tail}
        view={view}
      />
      {/* What was done with an item, for a screen reader: the list only loses it. */}
      <output {...stylex.props(visuallyHidden)}>{said}</output>
    </>
  );
};
