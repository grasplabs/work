import type { Workspace } from "@grasp-os/shared/brain";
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
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGrid,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  PageHeader,
  PageHeaderToolbar,
} from "@grasp-os/ui/components/page-header";
import { Section, SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  markScrollEdges,
  useScrollEdges,
} from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  BrainIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  Icon,
  SearchIcon,
  SparklesIcon,
  StickyNoteIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { edgeFade, scrollbarHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";

import { formatDay } from "../format.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import type { Atlas } from "./brain-atlas.ts";
import { kindLabel } from "./brain.ts";
import type { Brain } from "./brain.ts";
import { useLessMotion } from "./less-motion.ts";
import { pageMatches, shelvesOf } from "./overview-shelf.ts";
import type { Shelf, ShelfPage } from "./overview-shelf.ts";
import { PageCard } from "./page-card.tsx";

// The Brain's own page (`/brain`), the company's knowledge as a shelf: the company's name in the
// serif over what it is, then each space's pages as sheets of paper in their pockets
// (page-card.tsx), as the Skills library draws its skills, then the Library. The row under the
// title narrows the shelf to one space or to what is searched, and opens the 3D map: in the page,
// clear of the corner where the chat opens. Browsing every space, each space's pages stand in one
// row that scrolls sideways, so a space never wraps onto a second row; one space chosen, or a
// search, lays its pages out in full, row under row.

/**
 * How many pages a space's row holds while the whole shelf is browsed, its featured page aside.
 * The rest are a press away.
 */
const PREVIEW = 8;

/** A page's card in a space's row: about four stand in the widest page, the next peeking in. */
const RAIL_CARD = "16rem";

/** How far the row's buttons move it: most of a view, so the card at its end stays in sight. */
const RAIL_STEP = 0.8;

/** A filter of the shelf: every space, or one. */
const ALL = "all";

/** The page that leads its space across the shelf: the Vision page, or a space's only page. */
const isFeatured = (page: ShelfPage, shelf: Shelf): boolean =>
  page.note.kind === "vision" || shelf.pages.length === 1;

const styles = stylex.create({
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // The search takes the toolbar's room up to a comfortable width, and the whole row when stacked.
  search: {
    flexGrow: 1,
    minWidth: 0,
    maxWidth: { default: "18rem", "@container (width < 40rem)": "none" },
  },
  // The shelf's grid, by its own width: one page a row on a narrow room, then two and three, and
  // four across the full page, the rhythm of every library of cards.
  room: { containerType: "inline-size", width: "100%", minWidth: 0 },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 30rem)": "repeat(2, minmax(0, 1fr))",
      "@container (width >= 44rem)": "repeat(3, minmax(0, 1fr))",
      "@container (width >= 56rem)": "repeat(4, minmax(0, 1fr))",
    },
    columnGap: space[4],
    rowGap: space[5],
  },
  // A space's pages in one row that scrolls sideways, with no bar: the side with more beyond it
  // fades (edgeFade), and the buttons by the space's name move it. Its room above and below holds
  // a card's lift and ring, which the scroller would otherwise cut; its margins give that room
  // back, so it lines up with the page.
  rail: {
    display: "flex",
    gap: space[4],
    overflowX: "auto",
    overflowY: "hidden",
    overscrollBehaviorX: "contain",
    scrollSnapType: "x proximity",
    paddingBlockStart: space[2],
    paddingBlockEnd: space[5],
    paddingInline: space[1],
    marginBlockStart: `calc(-1 * ${space[2]})`,
    marginBlockEnd: `calc(-1 * ${space[5]})`,
    marginInline: `calc(-1 * ${space[1]})`,
  },
  railCard: {
    flexShrink: 0,
    flexBasis: `min(${RAIL_CARD}, 85%)`,
    scrollSnapAlign: "start",
  },
  // The featured page in the row: two cards wide, as on the shelf.
  railWide: {
    flexBasis: `min(calc(2 * ${RAIL_CARD} + ${space[4]}), 100%)`,
  },
  steps: { display: "flex", alignItems: "center", gap: space[1] },
  library: { display: "flex", flexDirection: "column", gap: space[3] },
});

/** What the company is, in a line: the company page's own summary, once the Brain knows its trade and size. */
const useCompanyLine = (ws: Workspace, brain: Brain): string => {
  const { t } = useLingui();
  const company = brain.notes.find((note) => note.kind === "company");
  const known =
    ws.company.sector.trim() !== "" &&
    ws.company.people > 0 &&
    company !== undefined &&
    company.summary !== "";
  return known
    ? company.summary
    : t`What Grasp knows about the company, space by space.`;
};

/** A space's facts under its name: what it holds, its pages, and the day they last changed. */
const ShelfFacts = ({ shelf }: { shelf: Shelf }) => {
  const { t } = useLingui();
  const count = shelf.pages.length;
  const date = formatDay(shelf.updated);
  return [
    shelf.about,
    plural(count, { one: "# page", other: "# pages" }),
    shelf.updated === "" ? undefined : t`Updated ${date}`,
  ]
    .filter((fact) => fact !== undefined)
    .join(" · ");
};

/** A page's facts under its lead: what is still open, and its own day where its space's pages differ. */
const pageFacts = (page: ShelfPage, shelf: Shelf): string | undefined => {
  const open = page.note.open.length;
  const facts = [
    open === 0
      ? undefined
      : plural(open, {
          one: "# thing still open",
          other: "# things still open",
        }),
    shelf.oneDay || page.updated === "" ? undefined : formatDay(page.updated),
  ].filter((fact) => fact !== undefined);
  return facts.length === 0 ? undefined : facts.join(" · ");
};

/** A page's card on the shelf, in its row or its grid. */
const ShelfCard = ({
  page,
  shelf,
  inRow,
}: {
  page: ShelfPage;
  shelf: Shelf;
  inRow: boolean;
}) => {
  const wide = isFeatured(page, shelf);
  return (
    <PageCard
      facts={pageFacts(page, shelf)}
      kind={i18n._(kindLabel[page.note.kind])}
      lead={page.lead}
      noteId={page.note.id}
      sheet={page.sheet}
      style={inRow ? [styles.railCard, wide && styles.railWide] : undefined}
      title={page.note.title}
      wide={wide}
    />
  );
};

/**
 * One space on the shelf: its name and facts, its pages, and the rest of them a press away. In a
 * row (`inRow`), its pages scroll sideways, moved by the buttons by its name while there is more
 * to either side.
 */
const ShelfSection = ({
  shelf,
  pages,
  inRow,
  onShowAll,
}: {
  shelf: Shelf;
  /** Its pages shown: all of them, those the search found, or the first few. */
  pages: ShelfPage[];
  inRow: boolean;
  onShowAll?: () => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  const lessMotion = useLessMotion();
  const count = shelf.pages.length;
  const row = useRef<HTMLElement | null>(null);
  const [before, setBefore] = useState(false);
  const [after, setAfter] = useState(false);
  const edges = useScrollEdges({
    onChange: (found, element) => {
      markScrollEdges(found, element);
      setBefore(found.start);
      setAfter(found.end);
    },
  });
  /** Moves the row most of a view on, or back; right to left, the other way on the screen. */
  const step = (forward: boolean) => {
    const element = row.current;
    if (element === null) {
      return;
    }
    const sideways = getComputedStyle(element).direction === "rtl" ? -1 : 1;
    element.scrollBy({
      left: element.clientWidth * RAIL_STEP * (forward ? 1 : -1) * sideways,
      behavior: lessMotion ? "auto" : "smooth",
    });
  };
  const steps =
    inRow && (before || after) ? (
      <div {...stylex.props(styles.steps)}>
        <Button
          aria-label={t`Previous pages`}
          disabled={!before}
          onClick={() => {
            step(false);
          }}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ChevronLeftIcon} />
        </Button>
        <Button
          aria-label={t`Next pages`}
          disabled={!after}
          onClick={() => {
            step(true);
          }}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ChevronRightIcon} />
        </Button>
      </div>
    ) : null;
  const showAll =
    onShowAll === undefined ? null : (
      <Button onClick={onShowAll} size="sm" variant="ghost">
        {plural(count, {
          one: "Show # page",
          other: "Show all # pages",
        })}
      </Button>
    );
  const cards = pages.map((page) => (
    <ShelfCard inRow={inRow} key={page.note.id} page={page} shelf={shelf} />
  ));
  return (
    <Section aria-labelledby={id}>
      <SectionHeader
        {...(steps === null && showAll === null
          ? {}
          : {
              actions: (
                <>
                  {showAll}
                  {steps}
                </>
              ),
            })}
        description={<ShelfFacts shelf={shelf} />}
        id={id}
        title={shelf.name}
      />
      <div {...stylex.props(styles.room)}>
        {inRow ? (
          <div
            data-shelf-row=""
            ref={(element) => {
              row.current = element;
              return edges(element);
            }}
            {...stylex.props(styles.rail, scrollbarHidden, edgeFade)}
          >
            {cards}
          </div>
        ) : (
          <div {...stylex.props(styles.grid)}>{cards}</div>
        )}
      </div>
    </Section>
  );
};

/** A way into one of the Brain's own pages: its icon, its name and a line about it, then a chevron. */
const LibraryLink = ({
  to,
  icon,
  title,
  line,
}: {
  to:
    | "/brain/sources"
    | "/brain/memories"
    | "/brain/skills"
    | "/brain/opportunities";
  icon: IconData;
  title: string;
  line: string;
}) => (
  <Item asChild size="sm" variant="outline">
    <Link to={to}>
      <ItemMedia variant="icon">
        <Icon icon={icon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{line}</ItemDescription>
      </ItemContent>
    </Link>
  </Item>
);

/**
 * The Library, under the shelf: the Brain's sources, memories and skills, and for an admin its
 * opportunities, each a small card that opens its own page.
 */
const Library = ({ sources, admin }: { sources: number; admin: boolean }) => {
  const { t } = useLingui();
  const id = useId();
  return (
    <nav aria-labelledby={id} {...stylex.props(styles.library)}>
      <SectionHeader id={id} size="sm" title={t`Library`} />
      <ItemGrid columns={admin ? 4 : 3} tileSize="sm">
        <LibraryLink
          icon={FolderIcon}
          line={
            sources === 0
              ? t`Nothing added yet`
              : plural(sources, { one: "# source", other: "# sources" })
          }
          title={t({ message: "Sources", context: "the Brain's sources page" })}
          to="/brain/sources"
        />
        <LibraryLink
          icon={StickyNoteIcon}
          line={t`What the Brain remembers`}
          title={t({
            message: "Memories",
            context: "the Brain's memories page",
          })}
          to="/brain/memories"
        />
        <LibraryLink
          icon={ZapIcon}
          line={t`How things are done here`}
          title={t({ message: "Skills", context: "the Brain's skills page" })}
          to="/brain/skills"
        />
        {admin ? (
          <LibraryLink
            icon={SparklesIcon}
            line={t`What Grasp could take on`}
            title={t({
              message: "Opportunities",
              context: "the Brain's opportunities page",
            })}
            to="/brain/opportunities"
          />
        ) : null}
      </ItemGrid>
    </nav>
  );
};

/** Nothing in the search's reach: what to try next, and the way back to every page. */
const NoMatch = ({
  query,
  within,
  onAllSpaces,
  onClear,
}: {
  query: string;
  /** The space the shelf is narrowed to, if any. */
  within: Shelf | undefined;
  onAllSpaces: () => void;
  onClear: () => void;
}) => {
  const spaceName = within?.name ?? "";
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia illustration="search" />
        <EmptyTitle>
          <Trans comment="Use the quotation marks of your language.">
            No pages match “{query}”
          </Trans>
        </EmptyTitle>
        <EmptyDescription>
          {within === undefined ? (
            <Trans>Try other words, or clear the search.</Trans>
          ) : (
            <Trans>
              Nothing in {spaceName} matches. Search all spaces, or try other
              words.
            </Trans>
          )}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {within === undefined ? null : (
          <Button onClick={onAllSpaces} size="sm" variant="outline">
            <Trans>Search all spaces</Trans>
          </Button>
        )}
        <Button onClick={onClear} size="sm" variant="ghost">
          <Trans>Clear search</Trans>
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/**
 * The Brain's overview: the company's name and what it is, the row that narrows the shelf (its
 * spaces, a search, the 3D map), each space's pages as paper on a shelf, and the Library.
 */
export const BrainOverview = ({
  atlas,
  brain,
  workspace,
  admin,
  onOpenMap,
}: {
  atlas: Atlas;
  brain: Brain;
  workspace: Workspace;
  /** The person is an admin of the organization, who alone sees its opportunities. */
  admin: boolean;
  onOpenMap: () => void;
}) => {
  const { t } = useLingui();
  const companyLine = useCompanyLine(workspace, brain);
  const [chosen, setChosen] = useState(ALL);
  const [query, setQuery] = useState("");
  const shelves = shelvesOf(workspace, atlas, brain);
  // The space chosen, while the shelf still has it.
  const narrowed = shelves.find((shelf) => shelf.id === chosen);
  const searching = query.trim() !== "";
  // Browsing the whole shelf, each space shows its first pages; narrowed, all of them.
  const browsing = narrowed === undefined && !searching;
  const shown = (narrowed === undefined ? shelves : [narrowed])
    .map((shelf) => {
      const found = shelf.pages.filter((page) => pageMatches(page, query));
      const pages = browsing
        ? [
            ...found.filter((page) => isFeatured(page, shelf)),
            ...found
              .filter((page) => !isFeatured(page, shelf))
              .slice(0, PREVIEW),
          ]
        : found;
      return { shelf, pages, more: found.length > pages.length };
    })
    .filter(({ pages }) => pages.length > 0);
  const sources = brain.notes.filter((note) => note.kind === "source").length;
  const empty = shelves.length === 0;

  return (
    <div {...stylex.props(styles.pane)}>
      <CalmPage>
        <Container size="lg">
          <PageHeader
            description={companyLine}
            title={workspace.company.name || t`Company Knowledge`}
            toolbar={
              <PageHeaderToolbar
                end={
                  <>
                    {empty ? null : (
                      <InputGroup size="sm" style={styles.search}>
                        <InputGroupAddon>
                          <Icon icon={SearchIcon} />
                        </InputGroupAddon>
                        <InputGroupInput
                          aria-label={t`Search pages`}
                          onValueChange={setQuery}
                          placeholder={t`Search pages`}
                          type="search"
                          value={query}
                        />
                        <InputGroupClear aria-label={t`Clear search`} />
                      </InputGroup>
                    )}
                    <Button onClick={onOpenMap} size="sm" variant="outline">
                      <Icon icon={BrainIcon} />
                      {t`3D Map`}
                    </Button>
                  </>
                }
                start={
                  // One space needs no choosing between spaces.
                  shelves.length < 2 ? undefined : (
                    <ToggleGroup
                      aria-label={t`Spaces`}
                      onValueChange={(values: unknown[]) => {
                        const [value] = values;
                        // Pressing the space chosen again keeps it.
                        if (typeof value === "string") {
                          setChosen(value);
                        }
                      }}
                      size="sm"
                      value={[narrowed?.id ?? ALL]}
                    >
                      <ToggleGroupItem value={ALL}>{t`All`}</ToggleGroupItem>
                      {shelves.map((shelf) => (
                        <ToggleGroupItem key={shelf.id} value={shelf.id}>
                          {shelf.name}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )
                }
              />
            }
          />

          {empty ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia illustration="nothing" />
                <EmptyTitle>
                  <Trans>Nothing in the Brain yet</Trans>
                </EmptyTitle>
                <EmptyDescription>
                  <Trans>
                    Pages appear here as Grasp learns about the company, from
                    interviews, documents and connections.
                  </Trans>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}

          {!empty && shown.length === 0 ? (
            <NoMatch
              onAllSpaces={() => {
                setChosen(ALL);
              }}
              onClear={() => {
                setQuery("");
              }}
              query={query.trim()}
              within={narrowed}
            />
          ) : null}

          {shown.map(({ shelf, pages, more }) => (
            <ShelfSection
              inRow={browsing}
              key={shelf.id}
              pages={pages}
              shelf={shelf}
              {...(more
                ? {
                    onShowAll: () => {
                      setChosen(shelf.id);
                    },
                  }
                : {})}
            />
          ))}

          <Library admin={admin} sources={sources} />
        </Container>
      </CalmPage>
    </div>
  );
};
