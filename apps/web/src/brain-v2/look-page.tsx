import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Icon, ListIcon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { font, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { MountainIcon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { Activity, lazy, Suspense, useEffect, useState } from "react";
import type { ReactNode } from "react";

import { brainStyles } from "../brain/brain-styles.ts";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import type { Crumb } from "../frame/crumb.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { useMediaQuery } from "../use-media-query.ts";
import type { Library, LibraryScope, Page, SearchHit } from "./contract.ts";
import { DocumentMenu, DocumentReader } from "./document-reader.tsx";
import { FolderTile } from "./folder-tile.tsx";
import { LibraryLines } from "./library-lines.tsx";
import { docOf, islandShown, searchIn } from "./place.ts";
import type { LookSearch, Place } from "./place.ts";

// The library's page: one bar that says where the reader is and searches,
// and under it the one thing they look at, a folder's list, the island, a
// document or what the search found. The address says which (place.ts), so
// the sidebar, the island and Back agree. The folder's list stays as it was
// left, its pages read and its scroll, while a document of it is open.

/** The island's drawing, loaded only to be looked at. */
const IslandView = lazy(async () => {
  const { IslandView: view } = await import("./island-view.tsx");
  return { default: view };
});

/** The most folders drawn as tiles, two rows of seven; more are lines. */
const TILES = 14;

const styles = stylex.create({
  bar: {
    display: "flex",
    flexShrink: 0,
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["3"],
    minWidth: 0,
    marginBlockEnd: space["4"],
  },
  where: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: space["1"],
    minWidth: 0,
    minHeight: font.headingLgLine,
    flexGrow: { default: 0, [media.maxSm]: 1 },
  },
  tools: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["2"],
    // As tall as a title's line at the bar's top, with or without crumbs
    // beside it, so the search stays put from one place to the next.
    minHeight: font.headingLgLine,
    width: { default: "auto", [media.maxSm]: "100%" },
  },
  search: {
    width: { default: "16rem", [media.maxSm]: "auto" },
    flexGrow: { default: 0, [media.maxSm]: 1 },
    minWidth: 0,
  },
  island: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    marginInline: `calc(-1 * ${size.appShellPageInline})`,
    marginBlockEnd: `calc(-1 * ${size.appShellPageRoomBelow})`,
  },
  tiles: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(auto-fill, 104px)",
      [media.maxSm]: "repeat(3, minmax(0, 104px))",
    },
    justifyContent: { default: "start", [media.maxSm]: "space-between" },
    columnGap: space["7"],
    rowGap: space["6"],
    listStyle: "none",
    margin: 0,
    padding: 0,
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["8"],
  },
  tile: { minWidth: 0 },
});

/** A folder's own page: its folders as tiles, and its documents, a line each, under them. */
const FolderList = ({ place }: { place: Place }) => {
  const { t } = useLingui();
  const { entries, folder, library, scope } = place;
  const folders = entries.items.filter((item) => item.kind === "folder");
  // All of them came with the first page, and they fit.
  const tiled =
    folders.length > 0 &&
    folders.length <= TILES &&
    (entries.nextCursor === null || folders.length < entries.items.length);
  return (
    <LibraryLines
      empty={t`Nothing in this folder yet.`}
      first={entries}
      label={folder.title}
      lead={
        tiled ? (
          <ul
            aria-label={t({
              message: "Folders",
              context: "the folders inside the open folder",
            })}
            {...stylex.props(styles.tiles)}
          >
            {folders.map((each) => (
              <li key={each.id} {...stylex.props(styles.tile)}>
                <FolderTile folder={each} scope={scope} />
              </li>
            ))}
          </ul>
        ) : undefined
      }
      readNext={async (cursor) =>
        await library.children(scope, folder.id, cursor)
      }
      scope={scope}
      skip={tiled ? folders.length : 0}
    />
  );
};

/** What a search found: titles that start so as soon as they are there, then everything that bears on it. */
const useFound = (library: Library, scope: LibraryScope, asked: string) => {
  const [found, setFound] = useState<{
    key: string;
    asked: string;
    page: Page<SearchHit>;
  }>();
  const [error, setError] = useState<Error>();
  useEffect(() => {
    let left = false;
    let whole = false;
    const look = async (mode: "prefix" | "all") => {
      try {
        const page = await library.search(scope, asked, mode);
        if (mode === "all") {
          whole = true;
        }
        // Titles alone are only the start of what is found: they are shown
        // while the rest is looked for, never in its place.
        if (!left && (mode === "all" || (!whole && page.items.length > 0))) {
          setFound({
            key: `${scope}:${mode}:${asked}`,
            asked,
            page: mode === "all" ? page : { ...page, nextCursor: null },
          });
        }
      } catch (error_) {
        if (!left) {
          setError(
            error_ instanceof Error ? error_ : new Error(String(error_))
          );
        }
      }
    };
    void look("prefix");
    void look("all");
    return () => {
      left = true;
    };
  }, [library, scope, asked]);
  if (error) {
    throw error;
  }
  return found;
};

const Results = ({
  library,
  scope,
  asked,
}: {
  library: Library;
  scope: LibraryScope;
  asked: string;
}) => {
  const { t } = useLingui();
  const found = useFound(library, scope, asked);
  if (found === undefined) {
    return null;
  }
  const query = found.asked;
  return (
    <LibraryLines
      empty={t`Nothing matches “${query}”.`}
      first={found.page}
      key={found.key}
      label={t`Search results`}
      readNext={async (cursor) =>
        await library.search(scope, query, "all", cursor)
      }
      scope={scope}
    />
  );
};

/** The search in the bar. What is typed shows at once, and the address follows. */
const SearchField = ({ search }: { search: LookSearch }) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [typed, setTyped] = useState<string>();
  return (
    <InputGroup style={styles.search}>
      <InputGroupAddon>
        <Icon icon={SearchIcon} />
      </InputGroupAddon>
      <InputGroupInput
        aria-label={t`Search the Brain`}
        onValueChange={(value: string) => {
          setTyped(value);
          void (async () => {
            await navigate({
              to: "/brain-look",
              search: { ...search, q: value === "" ? undefined : value },
              replace: true,
            });
            // The address holds it now, unless more was typed meanwhile.
            setTyped((now) => (now === value ? undefined : now));
          })();
        }}
        placeholder={t`Search`}
        type="search"
        value={typed ?? search.q ?? ""}
      />
    </InputGroup>
  );
};

const crumbOf = (label: string, search: LookSearch): Crumb => ({
  label,
  to: "/brain-look",
  search,
});

/** The bar: where the reader is, the search, and what the place offers at its end. */
const Bar = ({
  crumbs,
  title,
  search,
  action,
}: {
  crumbs: Crumb[];
  /** The page's title; none over a document, which shows its own. */
  title: string | null;
  search: LookSearch;
  action: ReactNode;
}) => (
  <header {...stylex.props(styles.bar, calmPageStyles.heading)}>
    <div {...stylex.props(styles.where)}>
      <PageCrumbs crumbs={crumbs} />
      {title === null ? null : <Heading level={1}>{title}</Heading>}
    </div>
    <div {...stylex.props(styles.tools)}>
      <SearchField search={search} />
      {action}
    </div>
  </header>
);

export const LookPage = ({
  place,
  search,
}: {
  place: Place;
  search: LookSearch;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const phone = useMediaQuery("(width < 40rem)");
  const { document, folder, library, path, scope, trail } = place;
  const asked = search.q?.trim() ?? "";
  const island = asked === "" && islandShown(search, phone);
  const listed = asked === "" && document === null && !island;
  const brain = t`Brain`;
  // The whole island has no folder; every other place does.
  const zoomed = search.folder === undefined ? [] : path;

  let title: string | null = folder.title;
  let crumbs = trail
    .slice(0, -1)
    .map((each) => crumbOf(each.title, searchIn(scope, { folder: each.id })));
  let action: ReactNode = null;
  if (asked !== "") {
    const store = trail[0].title;
    title = t`Results in ${store}`;
    crumbs = [];
  } else if (document !== null) {
    title = null;
    crumbs = trail.map((each) =>
      crumbOf(each.title, searchIn(scope, { folder: each.id }))
    );
    action = (
      <DocumentMenu
        document={document}
        folder={folder.id}
        key={docOf(document.ref)}
        scope={scope}
      />
    );
  } else if (island) {
    title = zoomed.at(-1)?.title ?? brain;
    crumbs =
      zoomed.length === 0
        ? []
        : [
            crumbOf(brain, { view: "island" }),
            ...zoomed
              .slice(0, -1)
              .map((each) =>
                crumbOf(each.title, { folder: each.id, view: "island" })
              ),
          ];
    action = (
      <Button asChild variant="ghost">
        <Link search={{ folder: folder.id }} to="/brain-look">
          <Icon icon={ListIcon} />
          {t({ message: "List", context: "a folder's pages, not the island" })}
        </Link>
      </Button>
    );
  } else if (scope === "company") {
    action = (
      <Button asChild variant="ghost">
        <Link
          search={
            trail.length === 1
              ? { view: "island" }
              : { folder: folder.id, view: "island" }
          }
          to="/brain-look"
        >
          <Icon icon={MountainIcon} />
          {brain}
        </Link>
      </Button>
    );
  }

  return (
    <div {...stylex.props(brainStyles.body, calmPageStyles.clearance)}>
      <div {...stylex.props(brainStyles.page)}>
        <Bar action={action} crumbs={crumbs} search={search} title={title} />
        {asked === "" ? null : (
          <Results asked={asked} library={library} scope={scope} />
        )}
        {asked === "" && document !== null ? (
          <DocumentReader
            document={document}
            key={docOf(document.ref)}
            scope={scope}
          />
        ) : null}
        {island ? (
          <div {...stylex.props(styles.island)}>
            <Suspense fallback={null}>
              <IslandView
                library={library}
                onNavigate={(next) => {
                  void navigate({
                    to: "/brain-look",
                    search: { folder: next.at(-1), view: "island" },
                  });
                }}
                onOpenRef={(ref) => {
                  void navigate({
                    to: "/brain-look",
                    search: { doc: docOf(ref) },
                  });
                }}
                path={zoomed.map((each) => each.id)}
              />
            </Suspense>
          </div>
        ) : null}
        <Activity mode={listed ? "visible" : "hidden"}>
          <FolderList key={`${scope}:${folder.id}`} place={place} />
        </Activity>
      </div>
    </div>
  );
};
