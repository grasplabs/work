import { Button } from "@grasp-os/ui/components/button";
import {
  ButtonGroup,
  ButtonGroupSeparator,
} from "@grasp-os/ui/components/button-group";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type { CommandItems } from "@grasp-os/ui/components/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  Icon,
  LaptopIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  TabletIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useState } from "react";

import { pageHref, pathEnd } from "../pages/app-address.ts";
import type { ReadOnlyShown } from "./app-workspace.tsx";
import { useCoreRead } from "./use-core-read.ts";

// The preview's own controls while the App's preview shows, as one group
// in the middle of the App's bar (app-workspace.tsx): how wide the App is
// drawn (preview-canvas.tsx), kept in the address (`?width=`); which page
// of the App the preview shows, which follows the App's own router, with
// the App's pages to go to; Reload; and Open in a new tab, at the route
// open now. A phone has none of them: its bar has no room, and its
// preview is as wide as the phone.
//
// Who builds an App needn't know what a route is, so a page is named in
// words first, its path quiet under the name. Core names no pages of an
// App (its contents say only whether it has any), so the pages are read
// from its route files, as TanStack Router's file routes name them, and
// named from their paths: `src/routes/index.tsx` is "/", Home;
// `orders.tsx` and `orders/index.tsx` are "/orders", Orders. A layout
// (`_layout`, `__root`) is no page of its own, and an excluded file
// (`-parts.tsx`) is no route: neither is listed. A pathless segment
// (`_layout/`) and a group (`(admin)/`) add nothing to the path. A page
// with a parameter (`orders/$orderId.tsx`, one order) is listed by its
// path with the value left out (`/orders/…`): picked, the person types
// which order. Any address of the App typed is offered by its page's
// name, and the orders the preview went to are listed to go back to.

/** How wide the preview is drawn. */
export type PreviewWidth = "desktop" | "tablet" | "phone";

/** The widths, in their order. */
const previewWidthOrder: readonly PreviewWidth[] = [
  "desktop",
  "tablet",
  "phone",
];

const routeFile = /^src\/routes\/(?<route>.+)\.(?:tsx|ts|jsx|js)$/u;

/** The path a route file serves, or undefined for one that is no page. */
export const pathOfRoute = (file: string): string | undefined => {
  const route = routeFile.exec(file)?.groups?.route;
  if (route === undefined) {
    return undefined;
  }
  const segments = route.split(/[/.]/u);
  const last = segments.at(-1) ?? "";
  if (last.startsWith("_") || segments.some((each) => each.startsWith("-"))) {
    return undefined;
  }
  const kept = segments
    .filter(
      (segment, at) =>
        !segment.startsWith("_") &&
        !(segment.startsWith("(") && segment.endsWith(")")) &&
        !(segment === "index" && at === segments.length - 1)
    )
    .map((segment) => (segment.endsWith("_") ? segment.slice(0, -1) : segment));
  return `/${kept.join("/")}`;
};

/** Whether `segment` of a page's path is a parameter (`$id`, `{-$lang}`, the splat `$`). */
const isParameter = (segment: string): boolean =>
  segment.startsWith("$") || segment.startsWith("{");

/** Whether page `page` opens only on a value of its own (`/orders/$orderId`). */
const takesValue = (page: string): boolean => page.split("/").some(isParameter);

/** A segment of an address as it reads: `caf%C3%A9` as `café`. */
const decoded = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/**
 * Finds the page of an address of the App, as the App's own router does:
 * TanStack Router over a route of each page, so a route of its own comes
 * before a parameter, a parameter before the rest (`$`), an optional
 * parameter matches with or without its value, and the address is read
 * as the router reads the browser's (`parseLocation`: its search and hash
 * apart, its path decoded). None where the router finds no page for all
 * of it (`getMatchedRoutes` leaves some of the path over, `**`).
 */
export const pageFinder = (
  pages: readonly string[]
): ((href: string) => string | undefined) => {
  const root = createRootRoute();
  // A page with no value of its own is an index route, as its file is in
  // file-based routing (`files/index.tsx`, `/files/`), so it comes before
  // a sibling that takes the rest or an optional value.
  const routes = pages.map((page) =>
    createRoute({
      getParentRoute: () => root,
      path: takesValue(page) || page === "/" ? page : `${page}/`,
    })
  );
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory(),
  });
  return (href) => {
    const { pathname } = router.parseLocation(
      createMemoryHistory({ initialEntries: [href] }).location
    );
    const [, rest, found] = router.getMatchedRoutes(pathname);
    const index = routes.findIndex((route) => route.id === found?.id);
    return index === -1 || rest["**"] !== undefined ? undefined : pages[index];
  };
};

/**
 * Page `page` named in words, from its last segment that is no parameter
 * (`/settings/billing-history`: "Billing history"); undefined for the
 * App's first page, and for one with no such segment, which are Home.
 */
export const pageName = (page: string): string | undefined => {
  const named = page
    .split("/")
    .findLast((segment) => segment !== "" && !isParameter(segment));
  if (named === undefined) {
    return undefined;
  }
  const words = decoded(named).replaceAll(/[-_]+/gu, " ").trim();
  return words === ""
    ? undefined
    : `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}`;
};

/** The first route first, then the rest by path. */
const byPage = (a: string, b: string): number => {
  if (a === "/" || b === "/") {
    return a === "/" ? -1 : 1;
  }
  return a.localeCompare(b);
};

/** The pages of `files`, by path, the first route first. */
export const pagesOf = (files: readonly string[]): string[] =>
  [
    ...new Set(
      files.flatMap((file) => {
        const path = pathOfRoute(file);
        return path === undefined ? [] : [path];
      })
    ),
  ].toSorted(byPage);

/**
 * The pages of what the preview shows: the draft's files while it changes
 * the App (`revision`), else the live version's. None while they are read.
 */
const useAppPages = (
  app: string,
  draft: { revision: number } | undefined,
  version: number | null
): string[] => {
  const read = useCoreRead(
    `${app}/${draft === undefined ? `v${version ?? ""}` : `r${draft.revision}`}`,
    async (session) => {
      if (draft !== undefined) {
        return Object.keys(
          await session.drafts.files({ kind: "app", id: app })
        );
      }
      return version === null
        ? []
        : Object.keys(
            await session.versions.files({ kind: "app", id: app }, version)
          );
    },
    app
  );
  return read?.state === "ready" ? pagesOf(read.data) : [];
};

// The App's bar (item-shell.tsx), as wide as the shell.
const BAR = "@container bar";

const styles = stylex.create({
  // The preview is what the workspace is for, so its controls stay beside
  // Share and Publish (icons where it is this narrow,
  // drafts/share-with-team.tsx) until the bar is a phone's.
  group: {
    display: { default: "inline-flex", [`${BAR} (width < 30rem)`]: "none" },
    // As wide as its controls: the name before it is cut instead.
    maxWidth: "none",
    flexShrink: 0,
  },
  // A width in its menu: its device's icon before its name.
  width: { display: "inline-flex", alignItems: "center", gap: space[2] },
  // The page shown, by name, a long one cut at its end: one width whatever
  // the page is called, so the group holds still as the preview moves
  // between pages; narrower where the bar is, as beside the docked chat,
  // so the App's name before it keeps its words.
  name: {
    display: "block",
    width: {
      default: `calc(2 * ${space[20]})`,
      [`${BAR} (width < 56rem)`]: space[24],
    },
    overflow: "hidden",
    textAlign: "start",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The panel of pages: room for a name and its path.
  pages: { width: `calc(3 * ${space[24]})`, maxWidth: "100%" },
});

/** How wide the App's preview is drawn, as its address says. */
export const usePreviewWidth = (): PreviewWidth =>
  useSearch({
    from: "/_shell/apps/$app",
    shouldThrow: false,
    select: (search) => search.width,
  }) ?? "desktop";

/**
 * Where Open in a new tab goes: the team's version, or the builders'
 * draft; nowhere for a checkpoint or a version shown read-only, which no
 * page of its own opens.
 */
const opensOf = (
  app: string,
  theirs: boolean,
  shown: ReadOnlyShown | undefined
): string | undefined => {
  if (shown !== undefined) {
    return undefined;
  }
  return theirs ? `/apps/${app}/full` : `/apps/${app}/draft`;
};

/**
 * The preview's controls as the workspace holds them: how wide it is
 * drawn, where in the App it is (`at`, which the frame follows and tells
 * of its own moves through `onMoved`), and each Reload, which starts it
 * afresh where it was (`reloads`, a key). `theirs` when it shows what the
 * team sees, else the builders' draft, or a checkpoint or a version
 * read-only (`shown`), which has no page of its own to open in a new tab.
 * It starts at `start`, the route a link to one of the App's pages names,
 * else the App's `/`.
 */
export const usePreviewControls = (
  app: { id: string; currentVersion: number | null },
  {
    theirs,
    draft,
    shown,
    start,
  }: {
    theirs: boolean;
    draft: { revision: number } | undefined;
    shown: ReadOnlyShown | undefined;
    start: string | undefined;
  }
) => {
  const width = usePreviewWidth();
  const [at, setAt] = useState(start);
  const [seenStart, setSeenStart] = useState(start);
  if (start !== seenStart) {
    setSeenStart(start);
    if (start !== undefined) {
      setAt(start);
    }
  }
  const [reloads, setReloads] = useState(0);
  const pages = useAppPages(
    app.id,
    theirs ? undefined : draft,
    app.currentVersion
  );
  const controls: PreviewControlsProps = {
    opens: opensOf(app.id, theirs, shown),
    pages,
    at,
    width,
    onPage: setAt,
    onReload: () => {
      setReloads((before) => before + 1);
    },
  };
  return { controls, width, at, onMoved: setAt, reloads };
};

/** The preview's controls, as the workspace holds them. */
export interface PreviewControlsProps {
  /**
   * Where Open in a new tab goes: the App's `/`, its other routes under
   * it; none while a checkpoint or a version shows read-only.
   */
  opens: string | undefined;
  pages: readonly string[];
  /** Where in the App the preview is; its `/` until it went anywhere. */
  at: string | undefined;
  width: PreviewWidth;
  onPage: (page: string) => void;
  onReload: () => void;
}

/** Each width's icon, as its choice and the group's button show it. */
const widthIcons: Readonly<Record<PreviewWidth, IconData>> = {
  desktop: LaptopIcon,
  tablet: TabletIcon,
  phone: SmartphoneIcon,
};

/** How wide the preview is drawn: the width now as the button, the three to choose from. */
const WidthChoice = ({ width }: { width: PreviewWidth }) => {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/apps/$app" });
  const names: Readonly<Record<PreviewWidth, string>> = {
    desktop: t`Desktop`,
    tablet: t`Tablet`,
    phone: t`Phone`,
  };
  const name = names[width];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={t`Preview width: ${name}`}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={widthIcons[width]} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          onValueChange={(value: unknown) => {
            const picked = previewWidthOrder.find((each) => each === value);
            if (picked !== undefined) {
              void navigate({
                replace: true,
                search: (before) => ({
                  ...before,
                  width: picked === "desktop" ? undefined : picked,
                }),
              });
            }
          }}
          value={width}
        >
          {previewWidthOrder.map((each) => (
            <DropdownMenuRadioItem
              closeOnSelect
              key={each}
              label={names[each]}
              value={each}
            >
              <span {...stylex.props(styles.width)}>
                <Icon icon={widthIcons[each]} />
                {names[each]}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** A page's path, quiet at the end of its row. */
const PathText = ({ path }: { path: string }) => (
  <Text as="span" color="muted" size="xs">
    {path}
  </Text>
);

/** A page with a value of its own, its value left out (`/cards/…`), as a person reads it. */
const readablePattern = (page: string): string =>
  page
    .split("/")
    .map((segment) => (isParameter(segment) ? "…" : segment))
    .join("/");

/** The path before the first value of page `page`, with its slash (`/cards/`). */
const pathBefore = (page: string): string => {
  const segments = page.split("/");
  return `${segments.slice(0, segments.findIndex(isParameter)).join("/")}/`;
};

/** The address typed, as the App's route: from its `/`, without spaces round it. */
const typedPath = (typed: string): string => {
  const trimmed = typed.trim();
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

/** A command's value: going to an address, or picking a page that takes a value. */
const GO = "go:";
const PICK = "pick:";

/**
 * The places of the App the preview went to that take a value
 * (`/cards/7`), newest first, while the workspace is open: each, after it
 * went there, a row of its own to go back to, while a page of the App
 * still serves it.
 */
const useOpened = (
  pageOf: (href: string) => string | undefined,
  path: string
): string[] => {
  const [opened, setOpened] = useState<string[]>([]);
  const page = pageOf(path);
  if (page !== undefined && takesValue(page) && opened[0] !== path) {
    setOpened([path, ...opened.filter((each) => each !== path)]);
  }
  return opened.filter((each) => pageOf(each) !== undefined);
};

/**
 * Which page of the App the preview shows (`at`), by name; pressed, a
 * panel to find one by its name or its path, or to type an address of
 * the App, over the App's pages, each named with its path quiet under
 * it. A page that takes a value (one card) is listed by its path with the
 * value left out: picked, the field takes the path before the value, for
 * the person to type which. The ones the preview went to are listed too.
 */
const PageChoice = ({
  pages,
  at,
  onPage,
}: Pick<PreviewControlsProps, "pages" | "onPage"> & { at: string }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  // What a page is listed by: the route without its search and hash.
  const path = at.slice(0, pathEnd(at));
  const pageOf = pageFinder(pages);
  const opened = useOpened(pageOf, path);
  const nameOf = (page: string): string =>
    pageName(page) ?? t({ message: "Home", context: "an App's first page" });
  const here = pageOf(path);
  const name = nameOf(here ?? path);
  const search = typed.trim().toLowerCase();
  const shows = (label: string, where: string): boolean =>
    search === "" ||
    label.toLowerCase().includes(search) ||
    where.toLowerCase().includes(search);
  const address = typedPath(typed);
  const reached = search === "" ? undefined : pageOf(address);
  const target = reached === undefined ? "" : nameOf(reached);
  const plain = pages.filter((page) => !takesValue(page));
  const valued = pages.filter(takesValue);
  const go =
    reached === undefined || reached === address || opened.includes(address)
      ? []
      : [
          {
            value: `${GO}${address}`,
            label: t`Go to ${target}`,
            end: <PathText path={address} />,
          },
        ];
  const listed = [
    ...plain
      .filter((page) => shows(nameOf(page), page))
      .map((page) => ({
        value: `${GO}${page}`,
        label: nameOf(page),
        end: <PathText path={page} />,
        current: page === here,
      })),
    ...valued
      .filter(
        (page) =>
          shows(nameOf(page), readablePattern(page)) ||
          // A value first (`/$slug`): every address starts with its "/".
          (pathBefore(page) !== "/" && address.startsWith(pathBefore(page)))
      )
      .map((page) => ({
        value: `${PICK}${page}`,
        label: nameOf(page),
        keywords: [readablePattern(page)],
        end: <PathText path={readablePattern(page)} />,
      })),
  ];
  const went = opened
    .filter((each) => shows(nameOf(pageOf(each) ?? each), each))
    .map((each) => ({
      value: `${GO}${each}`,
      label: nameOf(pageOf(each) ?? each),
      end: <PathText path={each} />,
      current: each === path,
    }));
  const items: CommandItems = [
    ...go,
    ...listed,
    ...(went.length === 0
      ? []
      : [
          {
            type: "group" as const,
            label: t({
              message: "Opened",
              context:
                "a group of an App's pages, the ones the preview went to",
            }),
            items: went,
          },
        ]),
  ];
  const field = t`Find a page or type its address`;
  return (
    <Popover
      onOpenChange={(next: boolean) => {
        setOpen(next);
        setTyped("");
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button aria-label={t`Page: ${name}`} size="sm" variant="ghost">
          <span {...stylex.props(styles.name)}>{name}</span>
          <Icon icon={ChevronDownIcon} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" style={styles.pages}>
        <Command
          filter={false}
          inputValue={typed}
          items={items}
          onAction={(value) => {
            if (value.startsWith(PICK)) {
              // It takes a value: the field takes the path before it, for
              // the person to type which.
              setTyped(pathBefore(value.slice(PICK.length)));
              return;
            }
            setOpen(false);
            setTyped("");
            onPage(value.slice(GO.length));
          }}
          onInputValueChange={setTyped}
        >
          <CommandInput aria-label={field} placeholder={field} />
          <CommandEmpty>{t`No page has that name or address`}</CommandEmpty>
          <CommandList />
        </Command>
      </PopoverContent>
    </Popover>
  );
};

/** The preview's width, where it is, Reload and Open in a new tab, as one group. */
export const PreviewControls = ({
  opens,
  pages,
  at = "/",
  width,
  onPage,
  onReload,
}: PreviewControlsProps) => {
  const { t } = useLingui();
  return (
    <ButtonGroup aria-label={t`Preview`} style={styles.group}>
      <WidthChoice width={width} />
      <ButtonGroupSeparator />
      <PageChoice at={at} onPage={onPage} pages={pages} />
      <ButtonGroupSeparator />
      <Button
        aria-label={t`Reload`}
        onClick={onReload}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={RefreshCwIcon} />
      </Button>
      {opens === undefined ? null : (
        <Button
          aria-label={t`Open in a new tab`}
          size="icon-sm"
          variant="ghost"
          asChild
        >
          <a
            aria-label={t`Open in a new tab`}
            href={pageHref({ root: opens, sub: opens }, at)}
            rel="noreferrer"
            target="_blank"
          >
            <Icon icon={ArrowUpRightIcon} />
          </a>
        </Button>
      )}
    </ButtonGroup>
  );
};
