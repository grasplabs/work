import type {
  BrainContestedFact,
  BrainEntityKind,
  BrainEntityRef,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { brainShelfSearchMaxLength } from "@grasp-os/shared/brain-memories";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Container } from "@grasp-os/ui/components/container";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Heading } from "@grasp-os/ui/components/heading";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronRightIcon,
  Icon,
  SearchIcon,
  TriangleAlertIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { usePaged } from "./memories-asks.ts";
import { ShowMore } from "./memories-show-more.tsx";
import { MemoryDocument } from "./memory-document.tsx";
import { ShareDialog, SharedDisclosure, useShared } from "./memory-share.tsx";
import type { Team } from "./memory-share.tsx";
import {
  EntityName,
  entityIcon,
  memoryCount,
  MetaLine,
  useAttributeLabel,
  useKindName,
  useOnlyYou,
} from "./memory-words.tsx";
import { shelfCardMarker } from "./shelf-card.stylex.ts";

// The Brain's memories (GRA-1746), as a shelf: a paper card for each thing
// the Brain remembers that the person may read, of every kind, the person
// themselves first, each with its kind's tile, the first of what it holds,
// how many memories and whether sources disagree on something nobody
// settled; searched by name and by what memories say, and sorted by kind
// with the tabs over it. A card opens its document (memory-document.tsx).
// Core answers each from what they may read alone; what is theirs alone is
// marked with a lock. Over the shelf, only when there is any: the
// disagreements waiting to be settled; under it, what they shared with
// others (GRA-1815). Texts are shown as text, never markup.

/** How long typing rests before the shelf is searched for it. */
const searchRest = 250;

const ring = `${size.ringWidth} solid ${colors.ring}`;
/** The warning colour, washed into a ground or an edge. */
const warmEdge = `color-mix(in oklab, ${colors.warning} 34%, ${colors.border})`;
const hairline = `color-mix(in oklab, ${colors.border} 70%, transparent)`;

const styles = stylex.create({
  // A page of the brain: its own pane that scrolls, round the library's page column.
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  page: { display: "flex", flexDirection: "column", gap: space["6"] },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  body: { display: "flex", flexDirection: "column", gap: space["5"] },
  // The kinds at the start, the search at the end, on one line where there
  // is room; the search under them on a phone.
  toolbar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    columnGap: space["4"],
    rowGap: space["3"],
    minWidth: 0,
  },
  kinds: { flexGrow: 1, minWidth: 0, maxWidth: "100%" },
  search: {
    width: "100%",
    maxWidth: { default: "18rem", [media.maxSm]: "none" },
    marginInlineStart: "auto",
  },
  // Three cards a row on a wide page, two on a tablet, one on a phone.
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "repeat(2, minmax(0, 1fr))",
      [media.lg]: "repeat(3, minmax(0, 1fr))",
    },
    gap: space["4"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "flex", minWidth: 0 },
  // A paper card: white, a hairline edge and a soft lift that rises a
  // little under the pointer; still with reduced motion.
  card: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    flexGrow: 1,
    boxSizing: "border-box",
    minWidth: 0,
    height: "100%",
    padding: space["5"],
    backgroundColor: colors.card,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    color: colors.foreground,
    textDecorationLine: "none",
    boxShadow: {
      default: shadow.sm,
      ":hover": { default: shadow.sm, [media.hover]: shadow.md },
    },
    transform: {
      default: "none",
      ":hover": {
        default: "none",
        [media.hover]: "translateY(-2px)",
        [media.reducedMotion]: "none",
      },
      ":active": "none",
    },
    transitionProperty: "transform, box-shadow, border-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    outline: {
      default: "none",
      ":focus-visible": {
        default: ring,
        [media.forcedColors]: "2px solid Highlight",
      },
    },
    outlineOffset: size.ringOffset,
  },
  // Sources disagree on something here: a warm edge.
  contested: { borderColor: warmEdge },
  // The tile and the mark at the card's head, drawn above its name, which
  // comes first to a screen reader.
  top: {
    order: -1,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // The first few things it holds, three lines at most.
  preview: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 3,
    overflowWrap: "anywhere",
    lineHeight: 1.55,
  },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    marginBlockStart: "auto",
    paddingBlockStart: space["3"],
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: hairline,
  },
  // The arrow at the card's foot: brighter, a step on, under the pointer.
  arrow: {
    display: "inline-flex",
    flexShrink: 0,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":hover", shelfCardMarker)]: colors.foreground,
    },
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", shelfCardMarker)]: {
        default: "none",
        [media.hover]: "translateX(2px)",
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "transform, color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // What waits to be settled: a calm, warm note over the shelf.
  callout: {
    paddingBlock: space["3"],
    paddingInline: space["4"],
    backgroundColor: `color-mix(in oklab, ${colors.warning} 7%, ${colors.card})`,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in oklab, ${colors.warning} 32%, ${colors.border})`,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  warm: { display: "inline-flex", color: colors.warning },
  trigger: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  facts: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    marginBlockStart: space["2"],
    padding: 0,
    listStyle: "none",
  },
  // One fact to settle: the whole row opens its document.
  fact: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["2"],
    borderBlockStartWidth: { default: 1, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: `color-mix(in oklab, ${colors.warning} 18%, ${colors.border})`,
  },
  factName: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  factLink: {
    color: colors.foreground,
    fontWeight: font.weightMedium,
    textDecorationLine: {
      default: "none",
      ":hover": { default: "none", [media.hover]: "underline" },
    },
    textUnderlineOffset: size.linkUnderlineOffset,
    borderRadius: radius.sm,
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    // The link's press reaches over its whole row.
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
    },
  },
});

/** A card's or a fact's link, styled as one. */
type Look = stylex.StyleXStyles;

/** The kinds the shelf sorts by, after all of it. */
type Filter = "all" | "own" | "routines" | "people" | "customers" | "things";

const filters: readonly Exclude<Filter, "all">[] = [
  "own",
  "routines",
  "people",
  "customers",
  "things",
];

/** The kinds each tab shows, after the one of what is theirs alone. */
const filterKinds: Record<
  Exclude<Filter, "all" | "own">,
  readonly BrainEntityKind[]
> = {
  routines: ["routine"],
  people: ["person", "team"],
  customers: ["customer", "supplier"],
  things: [
    "product",
    "term",
    "project",
    "tool",
    "app",
    "workflow",
    "connection",
  ],
};

/** Whether `entity` is of the kind `filter` shows. */
const inFilter = (filter: Filter, entity: BrainShelfEntity): boolean => {
  if (filter === "all") {
    return true;
  }
  if (filter === "own") {
    return entity.entity.store === "own";
  }
  return filterKinds[filter].includes(entity.kind);
};

/** What each kind's tab says. */
const useFilterName = (): ((filter: Filter) => string) => {
  const { t } = useLingui();
  const names: Record<Filter, string> = {
    all: t({ message: "All", context: "every memory on the shelf" }),
    own: t({ message: "Only you", context: "a memory nobody else may read" }),
    routines: t({ message: "Routines", context: "memories of a kind" }),
    people: t({ message: "People", context: "memories of a kind" }),
    customers: t({ message: "Customers", context: "memories of a kind" }),
    things: t({ message: "Products & terms", context: "memories of a kind" }),
  };
  return (filter) => names[filter];
};

/** An entity's key, for React and for `usePaged`. */
const keyOf = ({ store, id }: BrainEntityRef): string => `${store}:${id}`;

/** A contested fact's key, for React and for `usePaged`. */
const keyOfFact = ({ about, attribute }: BrainContestedFact): string =>
  `${keyOf(about.entity)}#${attribute}`;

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

/** The facts sources disagree on, as read at `changes`. */
const useContested = (changes: number) =>
  usePaged(
    `contested#${changes}`,
    "contested",
    async (memories, next?: BrainMemoryPageNext) => {
      const page = await memories.contested(next);
      return { items: page.facts, next: page.next };
    },
    keyOfFact
  );

/** The link that opens an entity's document. */
const DocumentLink = ({
  entity,
  look,
  children,
}: {
  entity: BrainEntityRef;
  look: Look;
  children: ReactNode;
}) => (
  <Link
    search={{ store: entity.store, entity: entity.id }}
    to="/brain/memories"
    {...stylex.props(look)}
  >
    {children}
  </Link>
);

/**
 * One entity's card: its kind's tile (a lock if it is theirs alone), its
 * name, a warm badge if something waits to be settled, what it holds, and
 * a quiet line of whose it is and how many memories.
 */
const ShelfCard = ({ entity }: { entity: BrainShelfEntity }) => {
  const { t } = useLingui();
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  const own = entity.entity.store === "own";
  return (
    <li {...stylex.props(styles.item)}>
      <DocumentLink
        entity={entity.entity}
        look={[
          shelfCardMarker,
          styles.card,
          entity.contested && styles.contested,
        ]}
      >
        <Heading level={2} size="sm">
          <EntityName entity={entity} you={entity.you} />
        </Heading>
        <span {...stylex.props(styles.top)}>
          <IconTile
            icon={entityIcon(entity.entity, entity.kind)}
            size="sm"
            variant={own ? "default" : "tinted"}
          />
          {entity.contested ? (
            <>
              <span aria-hidden="true">
                <Badge icon={TriangleAlertIcon} size="sm" variant="warning">
                  {t({
                    message: "Disagreement",
                    context: "sources disagree on something, on a card",
                  })}
                </Badge>
              </span>
              <span {...stylex.props(visuallyHidden)}>
                {t`Sources disagree on something here`}
              </span>
            </>
          ) : null}
        </span>
        {entity.preview.length === 0 ? null : (
          <Text as="span" color="secondary" size="sm">
            <span {...stylex.props(styles.preview)}>
              {entity.preview.join(" ")}
            </span>
          </Text>
        )}
        <span {...stylex.props(styles.foot)}>
          <MetaLine
            facts={[
              own ? onlyYou : kindName(entity.kind),
              memoryCount(entity.count),
            ]}
          />
          <span {...stylex.props(styles.arrow)}>
            <Icon icon={ChevronRightIcon} />
          </span>
        </span>
      </DocumentLink>
    </li>
  );
};

/** The shelf: every card matching the search and the kind, a page at a time. */
const Shelf = ({
  shelf,
  search,
  filter,
}: {
  shelf: ReturnType<typeof useShelf>;
  search: string | null;
  filter: Filter;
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
      <ul {...stylex.props(styles.grid)}>
        {items
          .filter((entity) => inFilter(filter, entity))
          .map((entity) => (
            <ShelfCard entity={entity} key={keyOf(entity.entity)} />
          ))}
      </ul>
      <ShowMore listing={shelf} />
    </div>
  );
};

/**
 * The facts sources disagree on that nobody settled yet, as a calm, warm
 * note over the shelf that opens to them, each a row to where it is
 * settled: none while there are none.
 */
const Disagreements = ({
  contested,
  own,
}: {
  contested: ReturnType<typeof useContested>;
  own: string | null;
}) => {
  const attributeLabel = useAttributeLabel();
  const { first, items, next } = contested;
  if (first === undefined) {
    return null;
  }
  if (first.state !== "ready") {
    return <NotLoadedState again={contested.again} heading="h2" page={first} />;
  }
  // A confirmed side settles its fact: its sides stay current.
  const unsettled = items.filter(({ sides }) =>
    sides.every(({ confirmed }) => confirmed === null)
  );
  if (unsettled.length === 0 && next === null) {
    return null;
  }
  const count = unsettled.length;
  return (
    <div {...stylex.props(styles.callout)}>
      <Collapsible fitContent variant="plain">
        <CollapsibleTrigger weight="normal">
          <span {...stylex.props(styles.trigger)}>
            {next === null ? (
              plural(count, {
                one: "# disagreement to settle",
                other: "# disagreements to settle",
              })
            ) : (
              <Trans>Disagreements to settle</Trans>
            )}
            <span {...stylex.props(styles.warm)}>
              <Icon icon={TriangleAlertIcon} />
            </span>
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div {...stylex.props(styles.stack)}>
            <ul {...stylex.props(styles.facts)}>
              {unsettled.map((fact) => (
                <li key={keyOfFact(fact)} {...stylex.props(styles.fact)}>
                  <Text as="span" size="sm">
                    <span {...stylex.props(styles.factName)}>
                      <DocumentLink
                        entity={fact.about.entity}
                        look={styles.factLink}
                      >
                        <EntityName
                          entity={fact.about}
                          you={
                            fact.about.entity.store === "own" &&
                            fact.about.entity.id === own
                          }
                        />
                      </DocumentLink>
                    </span>
                  </Text>
                  <Badge size="sm" variant="secondary">
                    {attributeLabel(fact.attribute)}
                  </Badge>
                  <span {...stylex.props(styles.arrow)}>
                    <Icon icon={ChevronRightIcon} />
                  </span>
                </li>
              ))}
            </ul>
            <ShowMore listing={contested} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};

/**
 * The shelf, under the page's title: the kinds and the search on one line,
 * what waits to be settled, the cards, then what the person shared.
 */
const ShelfView = ({
  typed,
  onTyped,
  search,
  onSearch,
  changes,
  onChanged,
  teams,
  own,
}: {
  typed: string;
  onTyped: (typed: string) => void;
  /** What the shelf is searched for: null for all of it. */
  search: string | null;
  /** Searches at once for what is typed. */
  onSearch: () => void;
  changes: number;
  onChanged: () => void;
  teams: Team[];
  own: string | null;
}) => {
  const { t } = useLingui();
  const filterName = useFilterName();
  const shelf = useShelf(search, changes);
  const contested = useContested(changes);
  const shared = useShared(changes);
  const [chosen, setChosen] = useState<Filter>("all");
  // A kind's tab shows only while some card of the shelf as read is of it
  // and not every card is; a chosen kind that has none left shows all.
  const present = filters.filter((each) => {
    const of = shelf.items.filter((entity) => inFilter(each, entity)).length;
    return of > 0 && of < shelf.items.length;
  });
  const filter: Filter =
    chosen !== "all" && present.includes(chosen) ? chosen : "all";
  const tabbed = present.length > 0;
  const cards = <Shelf filter={filter} search={search} shelf={shelf} />;
  return (
    <div {...stylex.props(styles.page)}>
      <PageHeader
        description={
          <Trans>What the Brain remembers, and where sources disagree.</Trans>
        }
        title={<Trans context="the Brain's memories page">Memories</Trans>}
      />
      <Tabs
        onValueChange={(value) => {
          const next = filters.find((each) => each === value);
          setChosen(next ?? "all");
        }}
        value={filter}
      >
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.toolbar)}>
            {tabbed ? (
              <TabsList
                aria-label={t`Kinds of memories`}
                style={styles.kinds}
                variant="line"
              >
                {(["all", ...present] as const).map((each) => (
                  <TabsTrigger key={each} value={each}>
                    {filterName(each)}
                  </TabsTrigger>
                ))}
              </TabsList>
            ) : null}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                onSearch();
              }}
              {...stylex.props(styles.search)}
            >
              <InputGroup>
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t`Search memories`}
                  maxLength={brainShelfSearchMaxLength}
                  onValueChange={onTyped}
                  placeholder={t`Search names and what they hold`}
                  type="search"
                  value={typed}
                />
                <InputGroupClear aria-label={t`Clear search`} />
              </InputGroup>
            </form>
          </div>
          <Disagreements contested={contested} own={own} />
          {tabbed ? <TabsContent value={filter}>{cards}</TabsContent> : cards}
          <SharedDisclosure
            onChanged={onChanged}
            read={changes}
            shared={shared}
            teams={teams}
          />
        </div>
      </Tabs>
    </div>
  );
};

/** The Brain's memories page: the shelf, or the document of the entity in the address. */
export const MemoriesPage = ({
  teams,
  open,
}: {
  teams: Team[];
  /** The entity whose document shows (a card's link, or another page's). */
  open?: BrainEntityRef;
}) => {
  // What is typed, and what the shelf is searched for: it rests a moment
  // first, or is sent at once with Enter. Kept while a document is open,
  // so the shelf comes back as the person left it.
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState<string | null>(null);
  const wanted = typed.trim() === "" ? null : typed.trim();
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
  // what they confirmed, corrected or added shows where it now stands,
  // and an action still running elsewhere on the page keeps its state.
  // Counted from the latest count: two changes at once are two reads.
  const [changes, setChanges] = useState(0);
  const changed = () => {
    setChanges((count) => count + 1);
  };
  // Which entity is the person themselves: theirs to ask alone. Read again
  // with each change, as their first memory about themselves makes it.
  const { loaded: ownRead } = useHeldCoreRead(
    `own-entity#${changes}`,
    async (session) => await session.brainMemories.ownEntity(),
    "own-entity"
  );
  const own = ownRead?.state === "ready" ? ownRead.data : null;
  return (
    // A page of the brain, in the library's page column: a new view starts
    // at its top.
    <div
      key={open === undefined ? "shelf" : keyOf(open)}
      {...stylex.props(styles.pane)}
    >
      <Container size="lg">
        {open === undefined ? (
          <ShelfView
            changes={changes}
            onChanged={changed}
            onSearch={() => {
              setSearch(wanted);
            }}
            onTyped={setTyped}
            own={own}
            search={search}
            teams={teams}
            typed={typed}
          />
        ) : (
          <MemoryDocument
            changes={changes}
            entity={open}
            onChanged={changed}
            onShare={(memory, about) => {
              setSharing({ memory, about, opening: crypto.randomUUID() });
            }}
            you={open.store === "own" && open.id === own}
          />
        )}
      </Container>
      {sharing === undefined ? null : (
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
      )}
    </div>
  );
};
