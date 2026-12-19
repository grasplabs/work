import { Button } from "@grasp-os/ui/components/button";
import { ButtonGroup } from "@grasp-os/ui/components/button-group";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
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
import { font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
} from "@tanstack/react-router";
import { useState } from "react";

import { pageHref, pathEnd } from "../pages/app-address.ts";
import type { ReadOnlyShown } from "./app-workspace.tsx";
import { useWorkspaceSearch } from "./workspace-search.ts";

// The preview's own controls while the App's preview shows, as one group
// in the middle of the App's bar (app-workspace.tsx): how wide the App is
// drawn (preview-canvas.tsx), kept in the address (`?width=`); which page
// of the App the preview shows, which follows the App's own router, with
// the App's pages to go to; Reload; and Open in a new tab, at the route
// open now. A phone has none of them: its bar has no room, and its
// preview is as wide as the phone.
//
// Who builds an App needn't know what a route is, so a page is named in
// words first, its path quiet under the name. The pages are those of the
// build the preview shows, as its route tree names them
// (`PreviewRefresh.pages`, the compiler's route-tree.ts): the draft's
// newest build it took, or a checkpoint's or a version's while one shows,
// each named from its path: `/` is Home, `/orders` Orders. A page with a
// parameter (`/orders/$orderId`, one order) is listed by its path with
// the value left out (`/orders/…`): picked, the person types which order.
// Any address of the App typed is offered by its page's name, and the
// orders the preview went to are listed to go back to.

/** How wide the preview is drawn. */
export type PreviewWidth = "desktop" | "tablet" | "phone";

/** The widths, in their order. */
const previewWidthOrder: readonly PreviewWidth[] = [
  "desktop",
  "tablet",
  "phone",
];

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

// The App's bar (item-shell.tsx), as wide as the shell.
const BAR = "@container bar";

const styles = stylex.create({
  // The preview is what the workspace is for, so its controls stay beside
  // Share and Publish (icons where it is this narrow,
  // drafts/share-with-team.tsx) until the bar is a phone's.
  group: {
    display: { default: "inline-flex", [`${BAR} (width < 30rem)`]: "none" },
    alignItems: "center",
    gap: space[1],
    flexShrink: 0,
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  // The center pill (Reload + page picker): as wide as its controls, so the
  // App's name before it is cut first.
  pill: { maxWidth: "none", flexShrink: 0 },
  // The pill reads as one: while the page panel is open its half draws
  // no fill of its own beside Reload's bare one, the panel under it says
  // it is open.
  joined: {
    display: "contents",
    [ghostVars.active]: { default: null, ":has([data-open])": "transparent" },
  },
  // Joined controls inside the pill have no gap to extend into. Keep the original target width.
  icon: { minWidth: size.controlSm },
  // A width in its menu: its device's icon before its name.
  width: { display: "inline-flex", alignItems: "center", gap: space[2] },
  // The page shown, by name, a long one cut at its end: one width whatever
  // the page is called, so the pill holds still as the preview moves
  // between pages; narrower where the bar is, as beside the docked chat,
  // so the App's name before it keeps its words. End margin balances the
  // reload button on the pill's left so the name reads centered.
  name: {
    display: "block",
    marginInlineEnd: space[2],
    width: {
      default: `calc(2 * ${space[20]})`,
      [`${BAR} (width < 56rem)`]: space[24],
    },
    overflow: "hidden",
    textAlign: "center",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The panel of pages: room for a name and its path.
  pages: { width: `calc(3 * ${space[24]})`, maxWidth: "100%" },
  // Its field in the words of its rows and of the pill that opens it
  // (text-sm), not the larger ones of a search field standing alone; on
  // a touch screen it keeps the 16px that stops a phone zooming in.
  field: {
    display: "contents",
    "--damsko-text-base": font.textSm,
    "--damsko-text-base-line": font.textSmLine,
  },
});

/** How wide the App's preview is drawn, as `/apps/<id>`'s address says. */
export const usePreviewWidth = (): PreviewWidth =>
  useWorkspaceSearch().width ?? "desktop";

/** What the preview shows, as a key: the draft, or a checkpoint or a version read-only. */
export const shownKey = (shown: ReadOnlyShown | undefined): string => {
  if (shown === undefined) {
    return "draft";
  }
  return "point" in shown ? `point:${shown.point}` : `version:${shown.version}`;
};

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
 * of its own moves through `onMoved`), the pages of the build its frame
 * shows, and whether it reads sample data (`onPages`, as the frame opens
 * and takes each build), and each
 * Reload, which starts it afresh where it was (`reloads`, a key).
 * `theirs` when it shows what the team sees, else the builders' draft, or
 * a checkpoint or a version read-only (`shown`), which has no page of its
 * own to open in a new tab: another lists no page until its frame says its
 * build's. It starts at `start`, the route a link to one of the App's
 * pages names, else the App's `/`.
 */
export const usePreviewControls = (
  app: { id: string },
  {
    theirs,
    shown,
    start,
    resets = 0,
    pageless = false,
  }: {
    theirs: boolean;
    shown: ReadOnlyShown | undefined;
    start: string | undefined;
    resets?: number;
    pageless?: boolean;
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
  // Of the build shown when the frame said them: cleared whenever the
  // preview switches view, reloads, resets, or becomes pageless.
  const of = pageless
    ? "none"
    : `${theirs ? "live" : shownKey(shown)}/${resets}/${reloads}`;
  const [seenOf, setSeenOf] = useState(of);
  const [told, setTold] = useState<{
    of: string;
    pages: readonly string[];
    sampleData: boolean;
  }>();
  if (of !== seenOf) {
    setSeenOf(of);
    setTold(undefined);
  }
  const build = !pageless && told?.of === of ? told : undefined;
  const controls: PreviewControlsProps = {
    opens: opensOf(app.id, theirs, shown),
    pages: build?.pages ?? [],
    at,
    width,
    onPage: setAt,
    onReload: () => {
      setReloads((before) => before + 1);
    },
  };
  return {
    controls,
    sampleData: build?.sampleData === true,
    width,
    at,
    onMoved: setAt,
    onPages: (built: readonly string[], sampleData = false) => {
      setTold({ of, pages: built, sampleData });
    },
    reloads,
  };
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

/**
 * That the draft shows mail or a calendar Grasp made up, beside the choice
 * of Draft or Live, on a phone's bar too: who sees it there must never take
 * it for their own. Why, and where their own is, on hover, on focus and on
 * a tap: there is nothing else to press it for.
 */
export const SampleData = () => {
  const { t } = useLingui();
  return (
    <Tooltip toggleable>
      <TooltipTrigger asChild>
        <Button size="xs" variant="secondary">{t`Sample data`}</Button>
      </TooltipTrigger>
      <TooltipContent>
        {t`Made-up mail and meetings to try the app. Live uses your own.`}
      </TooltipContent>
    </Tooltip>
  );
};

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
  const held = useWorkspaceSearch();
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
          size="icon-xs"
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
                search: {
                  ...held,
                  width: picked === "desktop" ? undefined : picked,
                },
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
  // Until the frame names its build's pages (a draft not built yet), the
  // App's `/` is there to go back to.
  const known = pages.length === 0 ? ["/"] : pages;
  const pageOf = pageFinder(known);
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
  const plain = known.filter((page) => !takesValue(page));
  const valued = known.filter(takesValue);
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
        <Button aria-label={t`Page: ${name}`} size="xs" variant="ghost">
          <span {...stylex.props(styles.name)}>{name}</span>
          <Icon icon={ChevronDownIcon} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="center" style={styles.pages}>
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
          <div {...stylex.props(styles.field)}>
            <CommandInput aria-label={field} placeholder={field} />
          </div>
          {/* Said only of a search: before one, the pages are listed. */}
          {search === "" ? null : (
            <CommandEmpty>{t`No page has that name or address`}</CommandEmpty>
          )}
          <CommandList />
        </Command>
      </PopoverContent>
    </Popover>
  );
};

/**
 * The preview's controls: device width on the left, a pill with Reload and
 * the page picker in the middle, and Open in a new tab on the right.
 */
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
    <fieldset aria-label={t`Preview`} {...stylex.props(styles.group)}>
      <WidthChoice width={width} />
      <span {...stylex.props(styles.joined)}>
        <ButtonGroup style={styles.pill}>
          <Button
            aria-label={t`Reload`}
            onClick={onReload}
            size="icon-xs"
            style={styles.icon}
            variant="ghost"
          >
            <Icon icon={RefreshCwIcon} />
          </Button>
          <PageChoice at={at} onPage={onPage} pages={pages} />
        </ButtonGroup>
      </span>
      {opens === undefined ? null : (
        <Button
          aria-label={t`Open in a new tab`}
          size="icon-xs"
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
    </fieldset>
  );
};
