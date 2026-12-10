import type {
  BrainContestedFact,
  BrainEntityRef,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { brainShelfSearchMaxLength } from "@grasp-os/shared/brain-memories";
import { CardLink } from "@grasp-os/ui/components/card";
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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, LockIcon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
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
  memoryCount,
  MetaLine,
  useAttributeLabel,
  useKindName,
  useOnlyYou,
} from "./memory-words.tsx";

// The Brain's memories (GRA-1746), as a shelf: a card for each thing the
// Brain remembers that the person may read, of every kind, the person
// themselves first, each with the first of what it holds, how many
// memories and whether sources disagree on something nobody settled;
// searched by name and by what memories say. A card opens its document
// (memory-document.tsx). Core answers each from what they may read alone;
// what is theirs alone is marked with a lock. Quietly under the shelf,
// only when there is any: the disagreements waiting to be settled, and
// what they shared with others (GRA-1815). Texts are shown as text, never
// markup.

/** How long typing rests before the shelf is searched for it. */
const searchRest = 250;

const styles = stylex.create({
  // A page of the brain: its own pane that scrolls, round the library's page column.
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  page: { display: "flex", flexDirection: "column", gap: space["6"] },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  search: { maxWidth: "28rem" },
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
  card: { display: "flex", flexDirection: "column", gap: space["2"] },
  titleRow: { display: "flex", alignItems: "center", gap: space["2"] },
  // A small dot in the warning colour: sources disagree on something.
  dot: {
    flexShrink: 0,
    width: space["2"],
    height: space["2"],
    borderRadius: radius.full,
    backgroundColor: colors.warning,
  },
  // The first few things it holds, three lines at most.
  preview: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 3,
    overflowWrap: "anywhere",
  },
  quiet: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
});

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
  children,
}: {
  entity: BrainEntityRef;
  children: ReactNode;
}) => (
  <Link
    search={{ store: entity.store, entity: entity.id }}
    to="/brain/memories"
  >
    {children}
  </Link>
);

/** One entity's card: its name, a lock if it is theirs alone, a dot if something waits to be settled, what it holds. */
const ShelfCard = ({ entity }: { entity: BrainShelfEntity }) => {
  const { t } = useLingui();
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  const own = entity.entity.store === "own";
  return (
    <li>
      <CardLink asChild>
        <DocumentLink entity={entity.entity}>
          <span {...stylex.props(styles.card)}>
            <span {...stylex.props(styles.titleRow)}>
              <Heading level={2} size="sm">
                <EntityName entity={entity} you={entity.you} />
              </Heading>
              {own ? <Icon icon={LockIcon} label={onlyYou} /> : null}
              {entity.contested ? (
                <>
                  <span aria-hidden="true" {...stylex.props(styles.dot)} />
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
            <MetaLine
              facts={[
                own ? onlyYou : kindName(entity.kind),
                memoryCount(entity.count),
              ]}
            />
          </span>
        </DocumentLink>
      </CardLink>
    </li>
  );
};

/** The shelf: every card matching the search, a page at a time. */
const Shelf = ({
  shelf,
  search,
}: {
  shelf: ReturnType<typeof useShelf>;
  search: string | null;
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
        {items.map((entity) => (
          <ShelfCard entity={entity} key={keyOf(entity.entity)} />
        ))}
      </ul>
      <ShowMore listing={shelf} />
    </div>
  );
};

/**
 * The facts sources disagree on that nobody settled yet, as a quiet
 * whisper under the shelf, each a link to where it is settled: none while
 * there are none.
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
    <Collapsible fitContent variant="plain">
      <CollapsibleTrigger weight="normal">
        {next === null ? (
          plural(count, {
            one: "# disagreement to settle",
            other: "# disagreements to settle",
          })
        ) : (
          <Trans>Disagreements to settle</Trans>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div {...stylex.props(styles.stack)}>
          <ul {...stylex.props(styles.quiet)}>
            {unsettled.map((fact) => {
              const label = attributeLabel(fact.attribute);
              return (
                <li key={keyOfFact(fact)}>
                  <Text as="span" size="sm">
                    <Trans>
                      <TextLink asChild variant="plain">
                        <DocumentLink entity={fact.about.entity}>
                          <EntityName
                            entity={fact.about}
                            you={
                              fact.about.entity.store === "own" &&
                              fact.about.entity.id === own
                            }
                          />
                        </DocumentLink>
                      </TextLink>
                      : {label}
                    </Trans>
                  </Text>
                </li>
              );
            })}
          </ul>
          <ShowMore listing={contested} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};

/**
 * The shelf, under the page's title and its search: the cards, then,
 * quietly, what waits to be settled and what the person shared.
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
  const shelf = useShelf(search, changes);
  const contested = useContested(changes);
  const shared = useShared(changes);
  return (
    <div {...stylex.props(styles.page)}>
      <PageHeader
        description={
          <Trans>What the Brain remembers, and where sources disagree.</Trans>
        }
        title={<Trans context="the Brain's memories page">Memories</Trans>}
      />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <InputGroup style={styles.search}>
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
      <Shelf search={search} shelf={shelf} />
      <Disagreements contested={contested} own={own} />
      <SharedDisclosure
        onChanged={onChanged}
        read={changes}
        shared={shared}
        teams={teams}
      />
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
