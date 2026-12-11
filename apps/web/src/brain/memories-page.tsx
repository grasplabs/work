import type {
  BrainEntityKind,
  BrainEntityRef,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { brainShelfSearchMaxLength } from "@grasp-os/shared/brain-memories";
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
import { PageHeader } from "@grasp-os/ui/components/page-header";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { brainStyles } from "./brain-styles.ts";
import { usePaged } from "./memories-asks.ts";
import { ShowMore } from "./memories-show-more.tsx";
import {
  keyOf,
  MemoryCard,
  MemoryCardGrid,
} from "./memory-card/memory-card.tsx";
import { MemoryDocument } from "./memory-document.tsx";
import { ShareDialog, SharedDisclosure, useShared } from "./memory-share.tsx";
import type { Team } from "./memory-share.tsx";

// The Brain's memories (GRA-1746), as a shelf: a miniature-sheet card for
// each thing the Brain remembers that the person may read, of every kind,
// the person themselves first (memory-card/), each with a dossier of the
// first of what it holds, how many memories and whether sources disagree
// on something nobody settled; searched by name and by what memories say,
// and sorted by kind with the tabs over it. A card opens its document
// (memory-document.tsx). Core answers each from what they may read alone;
// what is theirs alone is marked with a lock. What sources disagree on
// waits in the Inbox of whoever settles it (inbox/conflicts.ts), not here;
// under the shelf, what they shared with others (GRA-1815). Texts are
// shown as text, never markup.

/** How long typing rests before the shelf is searched for it. */
const searchRest = 250;

const styles = stylex.create({
  // A page of the brain: its own pane that scrolls, round the library's page column.
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // A document: the Artifact workspace, filling the card.
  workspace: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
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
});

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
      <MemoryCardGrid>
        {items
          .filter((entity) => inFilter(filter, entity))
          .map((entity) => (
            <MemoryCard entity={entity} key={keyOf(entity.entity)} />
          ))}
      </MemoryCardGrid>
      <ShowMore listing={shelf} />
    </div>
  );
};

/**
 * The shelf, under the page's title: the kinds and the search on one line,
 * the cards, then what the person shared.
 */
const ShelfView = ({
  typed,
  onTyped,
  search,
  onSearch,
  changes,
  onChanged,
  teams,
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
}) => {
  const { t } = useLingui();
  const filterName = useFilterName();
  const shelf = useShelf(search, changes);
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
  decides,
  open,
}: {
  teams: Team[];
  /** Whether the person settles what the company's sources disagree on (an admin): theirs waits in their Inbox. */
  decides: boolean;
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
  if (open !== undefined) {
    // A document fills the card from edge to edge, in the Artifact
    // workspace with its own bar: a new one starts at its top.
    return (
      <div key={keyOf(open)} {...stylex.props(styles.workspace)}>
        <MemoryDocument
          changes={changes}
          decides={decides}
          entity={open}
          onChanged={changed}
          onShare={(memory, about) => {
            setSharing({ memory, about, opening: crypto.randomUUID() });
          }}
          you={open.store === "own" && open.id === own}
        />
        {sharingDialog}
      </div>
    );
  }
  return (
    // A page of the brain, full width in the card's page room.
    <div {...stylex.props(styles.pane)}>
      <div {...stylex.props(brainStyles.wideColumn)}>
        <ShelfView
          changes={changes}
          onChanged={changed}
          onSearch={() => {
            setSearch(wanted);
          }}
          onTyped={setTyped}
          search={search}
          teams={teams}
          typed={typed}
        />
      </div>
      {sharingDialog}
    </div>
  );
};
