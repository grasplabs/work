import type {
  BrainContestedFact,
  BrainEntityKind,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import {
  brainShelfSearchMaxLength,
  brainShelfSearchMinLength,
} from "@grasp-os/shared/brain-memories";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { frameChanged, useFrameRead } from "../frame/frame-read.ts";
import { PagePanel } from "../frame/page-panel.tsx";
import {
  ErrorState,
  LoadingLines,
  NotLoadedState,
} from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { ConflictBody } from "../inbox/conflict-detail.tsx";
import type { ConflictItem } from "../inbox/conflicts.ts";
import { conflictItemId } from "../inbox/conflicts.ts";
import { conflictsFor } from "../inbox/sidebar-inbox.tsx";
import { decidesRequests } from "../inbox/waiting.ts";
import type { Viewer } from "../inbox/waiting.ts";
import { brainStyles } from "./brain-styles.ts";
import { usePaged } from "./memories-asks.ts";
import { ShowMore } from "./memories-show-more.tsx";
import type { MemoriesPill, MemoriesView } from "./memories-view.ts";
import {
  keyOf,
  MemoryCard,
  MemoryCardGrid,
} from "./memory-card/memory-card.tsx";
import { MemoryDocument } from "./memory-document.tsx";
import { ShareDialog, SharedDisclosure, useShared } from "./memory-share.tsx";
import type { Team } from "./memory-share.tsx";
import { useAttributeLabel } from "./memory-words.tsx";
import { RepeatedRequestNotice } from "./repeated-request.tsx";
import { MemoriesHead } from "./shelf-head.tsx";
import { shelfStyles } from "./shelf-parts.tsx";

// The Brain's memories (GRA-1746), in the family of its Sources page
// (shelf-parts.tsx): the title and a line under it; one row with the
// pills at its start (All, Only you, the kinds the shelf holds, and To
// check with how many wait) and the search at its end; under it the
// shelf, a miniature-sheet card for each thing the Brain remembers that
// the person may read, of every kind, the person themselves first
// (memory-card/), each with a dossier of the first of what it holds, how
// many memories and whether sources disagree on something nobody
// settled; searched by name and by what memories say. A card opens its
// memories in the page's panel beside the shelf (memory-document.tsx).
// To check lists the facts sources disagree on that are the person's to
// settle, one line each, the same the sidebar counts (inbox/conflicts.ts):
// one opens under its line on the card Home settled it on, the same call,
// and keeping a side opens the next, so they are settled one after
// another without losing the place. Core answers each from what they may
// read alone; what is theirs alone is marked with a lock. Under the shelf,
// what they shared with others (GRA-1815). Texts are shown as text, never
// markup.

/** How long typing rests before the shelf is searched for it. */
const searchRest = 250;

const ring = `${size.ringWidth} solid ${colors.ring}`;
const hairline = `${size.hairline} solid ${colors.border}`;

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  // To check: one line per fact, a hairline between them.
  checks: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
    borderBlock: hairline,
  },
  check: { borderBlockStart: { default: hairline, ":first-child": "none" } },
  // A fact's line: its question, what it is about at the end, a chevron.
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    minHeight: size.controlDefault,
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: "transparent",
        [media.hover]: `color-mix(in oklab, ${colors.muted} 50%, transparent)`,
      },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // One line, cut with an ellipsis rather than wrapped.
  question: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: font.weightMedium,
  },
  about: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "40%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
  },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transform: {
      default: "none",
      [stylex.when.ancestor("[aria-expanded='true']")]: "rotate(180deg)",
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The open fact's card body, under its line.
  body: {
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["5"],
    paddingInline: space["2"],
  },
  // What the last Keep did, in one line.
  said: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** The shelf's kinds, the pills after All. */
type Kind = "own" | "routines" | "people" | "customers" | "things";

const kinds: readonly Kind[] = [
  "own",
  "routines",
  "people",
  "customers",
  "things",
];

/** The kinds each pill shows, after the one of what is theirs alone. */
const kindsOf: Record<
  Exclude<Kind, "own" | "things">,
  readonly BrainEntityKind[]
> = {
  routines: ["routine"],
  people: ["person", "team"],
  customers: ["customer", "supplier"],
};

/** Whether `entity` is of the kind `filter` shows. */
const inFilter = (filter: "all" | Kind, entity: BrainShelfEntity): boolean => {
  if (filter === "all") {
    return true;
  }
  if (filter === "own") {
    return entity.entity.store === "own";
  }
  return filter === "things"
    ? !Object.values(kindsOf).some((group) => group.includes(entity.kind))
    : kindsOf[filter].includes(entity.kind);
};

/** What each pill says. */
const usePillName = (): ((pill: MemoriesPill) => string) => {
  const { t } = useLingui();
  const names: Record<MemoriesPill, string> = {
    all: t({ message: "All", context: "every memory on the shelf" }),
    own: t({ message: "Only you", context: "a memory nobody else may read" }),
    routines: t({ message: "Routines", context: "memories of a kind" }),
    people: t({ message: "People", context: "memories of a kind" }),
    customers: t({ message: "Customers", context: "memories of a kind" }),
    things: t({ message: "Products & terms", context: "memories of a kind" }),
    check: t({
      message: "To check",
      context: "what sources disagree on, waiting to be settled",
    }),
  };
  return (pill) => names[pill];
};

/** The entities on the shelf matching `search`, as read at `changes`. */
const useShelf = (search: string | null, changes: number) =>
  usePaged(
    `shelf#${search ?? ""}#${changes}`,
    "shelf",
    async (memories, next?: BrainMemoryPageNext) => {
      const page = await memories.shelf(search, next);
      return { items: page.entities, next: page.next };
    },
    ({ entity }: BrainShelfEntity) => keyOf(entity)
  );

/** The shelf: every card matching the search and the kind, a page at a time. */
const Shelf = ({
  shelf,
  search,
  filter,
  pill,
}: {
  shelf: ReturnType<typeof useShelf>;
  search: string | null;
  filter: "all" | Kind;
  /** The pill chosen, which a card's link keeps. */
  pill: MemoriesPill;
}) => {
  const { first, items, next } = shelf;
  if (first === undefined) {
    return null;
  }
  if (first.state !== "ready") {
    return <NotLoadedState again={shelf.again} heading="h2" page={first} />;
  }
  // A page can hold no entity and still have more after it.
  if (items.length === 0 && next === null) {
    return search === null ? (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <Trans>Nothing remembered yet</Trans>
          </EmptyTitle>
          <EmptyDescription>
            <Trans>
              What the Brain learns from sources and from what you tell it shows
              here.
            </Trans>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <Trans>Nothing matches {search}</Trans>
          </EmptyTitle>
          <EmptyDescription>
            <Trans>
              Search finds names and what memories you may read say. Try other
              words.
            </Trans>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <MemoryCardGrid>
        {items
          .filter((entity) => inFilter(filter, entity))
          .map((entity) => (
            <MemoryCard
              entity={entity}
              key={keyOf(entity.entity)}
              pill={pill}
            />
          ))}
      </MemoryCardGrid>
      <ShowMore listing={shelf} />
    </div>
  );
};

/** A fact's line in To check, and the key it is kept under. */
const checkIdOf = (fact: BrainContestedFact): string =>
  conflictItemId(fact.about.entity, fact.attribute);

/** The question a fact's line asks, about what it is about, whole. */
const useQuestion = (own: string | null) => {
  const { t } = useLingui();
  return (fact: BrainContestedFact): string => {
    const { entity, unreadable, name } = fact.about;
    if (entity.store === "own" && entity.id === own) {
      return t`Which is right about you?`;
    }
    if (unreadable) {
      return t`Which is right about something you corrected, which you can no longer read?`;
    }
    return name === null
      ? t`Which is right about something without a name?`
      : t`Which is right about ${name}?`;
  };
};

/**
 * To check: each fact sources disagree on that is the person's to settle,
 * one line each; one open under its line on the card Home settled it on.
 * Keeping a side opens the next (the one after, else the one before),
 * focus with it, so the person settles one after another in place.
 */
const ToCheck = ({
  facts,
  failed,
  again,
  own,
  onSettled,
  onOpenEntity,
  onNoneNext,
}: {
  /** What waits, as the frame read it; undefined until it has. */
  facts: readonly BrainContestedFact[] | undefined;
  /** Whether that read didn't answer, and how to read it again. */
  failed: boolean;
  again: () => void;
  own: string | null;
  /** A side was kept or found settled elsewhere: everything reads again. */
  onSettled: () => void;
  onOpenEntity: (fact: BrainContestedFact) => void;
  /** Takes focus where no line is left after the one settled: the page's heading. */
  onNoneNext: () => void;
}) => {
  const { t } = useLingui();
  const question = useQuestion(own);
  const attributeLabel = useAttributeLabel();
  const [open, setOpen] = useState<string>();
  const [said, setSaid] = useState<string>();
  // Kept here until the read that leaves them out: a fact just settled
  // never shows again for a moment.
  const [settled, setSettled] = useState<{
    of: readonly BrainContestedFact[] | undefined;
    ids: ReadonlySet<string>;
  }>({ of: facts, ids: new Set() });
  const hidden = settled.of === facts ? settled.ids : new Set<string>();
  const shown = (facts ?? []).filter((fact) => !hidden.has(checkIdOf(fact)));
  const list = useRef<HTMLUListElement>(null);
  // Where focus goes once drawn, as one is settled: the next line, or,
  // with none left (`to` undefined), the page's heading.
  const focusNext = useRef<{ to: string | undefined }>(undefined);
  useEffect(() => {
    const want = focusNext.current;
    if (want === undefined) {
      return;
    }
    focusNext.current = undefined;
    const line =
      want.to === undefined
        ? null
        : list.current?.querySelector<HTMLElement>(
            `[data-check="${CSS.escape(want.to)}"]`
          );
    if (line === null || line === undefined) {
      onNoneNext();
    } else {
      line.focus();
    }
  });
  if (facts === undefined) {
    return failed ? (
      <ErrorState
        again={again}
        heading="h2"
        reason={undefined}
        title={t`What sources disagree on didn't load`}
      />
    ) : (
      <LoadingLines />
    );
  }
  // Kept, or found settled elsewhere: either way not the person's to
  // settle here any more, so it leaves until a read shows it again.
  const done = (id: string, words: string) => {
    setSaid(words);
    const at = shown.findIndex((fact) => checkIdOf(fact) === id);
    const next = shown[at + 1] ?? shown[at - 1];
    const nextId = next === undefined ? undefined : checkIdOf(next);
    focusNext.current = { to: nextId };
    setOpen(nextId);
    setSettled({ of: facts, ids: new Set([...hidden, id]) });
    onSettled();
  };
  // The quiet line: what is asked; once one is settled, what was kept or
  // found settled elsewhere, after, with no line left, that nothing is:
  // two whole sentences side by side, the state first, as what was kept
  // need not end in a full stop.
  let line = t`Sources say different things here. Pick the one Grasp should keep.`;
  if (said !== undefined) {
    line =
      shown.length === 0 ? `${t`Nothing is left to check.`} ${said}` : said;
  } else if (shown.length === 0) {
    line = t`Nothing to check. Sources agree on everything that is yours to settle.`;
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <Text as="p" color="muted" size="sm">
        <output aria-live="polite" title={line} {...stylex.props(styles.said)}>
          {line}
        </output>
      </Text>
      {shown.length === 0 ? null : (
        <ul
          aria-label={t`What sources disagree on`}
          ref={list}
          {...stylex.props(styles.checks)}
        >
          {shown.map((fact) => {
            const id = checkIdOf(fact);
            const asked = question(fact);
            const expanded = open === id;
            const subject: ConflictItem = {
              kind: "conflict",
              id,
              at: "",
              urgent: false,
              fact,
              you:
                fact.about.entity.store === "own" &&
                fact.about.entity.id === own,
            };
            return (
              <li key={id} {...stylex.props(styles.check)}>
                <button
                  aria-expanded={expanded}
                  data-check={id}
                  onClick={() => {
                    setOpen(expanded ? undefined : id);
                  }}
                  type="button"
                  {...stylex.props(styles.line)}
                >
                  <span title={asked} {...stylex.props(styles.question)}>
                    {asked}
                  </span>
                  <span {...stylex.props(styles.about)}>
                    {attributeLabel(fact.attribute)}
                  </span>
                  <span aria-hidden="true" {...stylex.props(styles.chevron)}>
                    <Icon icon={ChevronDownIcon} />
                  </span>
                </button>
                {expanded ? (
                  <div {...stylex.props(styles.body)}>
                    <ConflictBody
                      busy={false}
                      onChangedElsewhere={(words) => {
                        done(id, words);
                      }}
                      onOpen={() => {
                        onOpenEntity(fact);
                      }}
                      onSettled={(words) => {
                        done(id, words);
                      }}
                      subject={subject}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

/** The Brain's memories page: the pills, the search, the shelf or To check, and the entity open beside them. */
export const MemoriesPage = ({
  teams,
  viewer,
  view,
  onView,
}: {
  teams: Team[];
  /** Who reads it: what they settle, and what waits on them, follow their role. */
  viewer: Viewer;
  /** What the address shows. */
  view: MemoriesView;
  /** Shows another pill, or opens or closes an entity. */
  onView: (view: MemoriesView) => void;
}) => {
  const { t } = useLingui();
  const pillName = usePillName();
  const decides = decidesRequests(viewer);
  const { pill, open } = view;
  // What the address shows now, for an action that finishes later.
  const shownNow = useRef(view);
  useEffect(() => {
    shownNow.current = view;
  }, [view]);
  // What is typed, and what the shelf is searched for: it rests a moment
  // first, or is sent at once with Enter. Kept while an entity is open.
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState<string | null>(null);
  // A letter alone searches nothing yet: it would match nearly everything.
  const wanted =
    typed.trim().length < brainShelfSearchMinLength ? null : typed.trim();
  useEffect(() => {
    const resting = setTimeout(() => {
      setSearch(wanted);
    }, searchRest);
    return () => {
      clearTimeout(resting);
    };
  }, [wanted]);
  // The share being made, apart from the line that opened it: each
  // opening is one share (`ShareDialog`).
  const [sharing, setSharing] = useState<{
    memory: BrainMemoryShown;
    about: string;
    opening: string;
  }>();
  // Each change the person makes reads everything again, in place, so
  // what they confirmed, corrected, settled or added shows where it now
  // stands, and an action still running elsewhere on the page keeps its
  // state; what the frame shows of it (the count of what waits) with it.
  const [changes, setChanges] = useState(0);
  const changed = () => {
    setChanges((count) => count + 1);
    frameChanged();
  };
  // Which entity is the person themselves: theirs to ask alone. Read again
  // with each change, as their first memory about themselves makes it.
  const { loaded: ownRead } = useHeldCoreRead(
    `own-entity#${changes}`,
    async (session) => await session.brainMemories.ownEntity(),
    "own-entity"
  );
  const own = ownRead?.state === "ready" ? ownRead.data : null;
  // What waits on the person to settle: the frame's read, the one the
  // sidebar counts, so the pill and the sidebar never disagree.
  const {
    value: waiting,
    failed: waitingFailed,
    readAgain: readWaitingAgain,
  } = useFrameRead(conflictsFor(viewer.role));
  const shelf = useShelf(search, changes);
  const shared = useShared(changes);
  // A kind's pill shows only while some card of the shelf as read is of it
  // and not every card is; To check while anything waits, or it is chosen.
  const present = kinds.filter((each) => {
    const of = shelf.items.filter((entity) => inFilter(each, entity)).length;
    return of > 0 && of < shelf.items.length;
  });
  const checking = pill === "check";
  const count = waiting?.length ?? 0;
  const pills: MemoriesPill[] = [
    "all",
    ...present,
    ...(count > 0 || checking ? (["check"] as const) : []),
  ];
  // A chosen kind that has none left shows all.
  const chosen: MemoriesPill = pills.includes(pill) ? pill : "all";
  const filter: "all" | Kind =
    chosen === "check" || chosen === "all" ? "all" : chosen;
  const tabs: PillTab<MemoriesPill>[] = pills.map((each) => ({
    value: each,
    label: pillName(each),
    // A count only while something waits: never a 0.
    ...(each === "check" && count > 0 ? { count } : {}),
  }));
  // The shelf's heading, and the card that last had focus: where focus
  // goes back as the panel closes.
  const heading = useRef<HTMLSpanElement>(null);
  const lastCard = useRef<HTMLElement | null>(null);
  const backTo = (): HTMLElement | null =>
    lastCard.current?.isConnected === true ? lastCard.current : heading.current;
  const close = () => {
    onView({ pill: shownNow.current.pill });
    backTo()?.focus();
  };
  const sharingDialog =
    sharing === undefined ? null : (
      <ShareDialog
        about={sharing.about}
        key={sharing.opening}
        memory={sharing.memory}
        onClose={() => {
          setSharing(undefined);
        }}
        onShared={changed}
        opening={sharing.opening}
      />
    );
  const body =
    chosen === "check" ? (
      <ToCheck
        again={readWaitingAgain}
        facts={waiting}
        failed={waitingFailed}
        onNoneNext={() => {
          heading.current?.focus();
        }}
        onOpenEntity={(fact) => {
          onView({ pill: "check", open: fact.about.entity });
        }}
        onSettled={changed}
        own={own}
      />
    ) : (
      <>
        {open === undefined &&
        typed.trim() === "" &&
        search === null &&
        (chosen === "all" || chosen === "own") ? (
          <RepeatedRequestNotice key={chosen} />
        ) : null}
        <Shelf filter={filter} pill={chosen} search={search} shelf={shelf} />
        <SharedDisclosure
          onChanged={changed}
          read={changes}
          shared={shared}
          teams={teams}
        />
      </>
    );
  return (
    <div {...stylex.props(brainStyles.pillsPane)}>
      {/* The entity open, in the frame's page panel: beside the page in its
          card, outside the page's scroll; in a sheet over it on a narrow card. */}
      <PagePanel
        byRequest
        finalFocus={backTo}
        label={t({
          message: "Memory",
          context: "one thing the Brain remembers",
        })}
        onOpenChange={(shown) => {
          if (!shown) {
            onView({ pill: shownNow.current.pill });
          }
        }}
        open={open !== undefined}
      >
        {open === undefined ? null : (
          <MemoryDocument
            changes={changes}
            decides={decides}
            entity={open}
            key={keyOf(open)}
            onChanged={changed}
            onClose={close}
            onShare={(memory, about) => {
              setSharing({ memory, about, opening: crypto.randomUUID() });
            }}
            you={open.store === "own" && open.id === own}
          />
        )}
      </PagePanel>
      <div {...stylex.props(brainStyles.wideColumn, shelfStyles.page)}>
        <MemoriesHead heading={heading} />
        <PillTabs
          label={t`Kinds of memories`}
          onChange={(next) => {
            onView({
              pill: next,
              ...(open === undefined ? {} : { open }),
            });
          }}
          tabs={tabs}
          trailing={
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setSearch(wanted);
              }}
              {...stylex.props(shelfStyles.search)}
            >
              <InputGroup>
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t`Search memories`}
                  maxLength={brainShelfSearchMaxLength}
                  onValueChange={(value) => {
                    setTyped(value);
                    // A search is of the shelf: To check gives way to it.
                    if (
                      value.trim() !== "" &&
                      shownNow.current.pill === "check"
                    ) {
                      onView({
                        pill: "all",
                        ...(open === undefined ? {} : { open }),
                      });
                    }
                  }}
                  placeholder={t`Search names and what they hold`}
                  type="search"
                  value={typed}
                />
                <InputGroupClear aria-label={t`Clear search`} />
              </InputGroup>
            </form>
          }
          value={chosen}
          wrap
        >
          <div
            onFocusCapture={(event) => {
              if (
                event.target instanceof HTMLAnchorElement &&
                event.target.closest("li") !== null
              ) {
                lastCard.current = event.target;
              }
            }}
            {...stylex.props(shelfStyles.shelf)}
          >
            {body}
          </div>
        </PillTabs>
      </div>
      {sharingDialog}
    </div>
  );
};
