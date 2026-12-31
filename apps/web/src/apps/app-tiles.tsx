import type { AppOverview } from "@grasp-os/shared/apps";
import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { toast } from "@grasp-os/ui/components/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  AppWindowIcon,
  ArrowUpRightIcon,
  EllipsisIcon,
  Icon,
  LinkIcon,
  PencilIcon,
  PinFilledIcon,
  PinIcon,
  PinOffIcon,
  SettingsIcon,
  ShareIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ComponentProps, ReactNode } from "react";

import { copyText } from "../copy.ts";
import { useDrawnOnPage } from "../hooks/use-drawn.tsx";
import { ProcessTile } from "../workflows/business-process.tsx";
import { RemoveAppDialog, removesApp } from "./app-remove.tsx";
import { buildsApp, sharesApp } from "./app-role.ts";
import { AppSilhouette, tileSheet } from "./app-silhouette.tsx";
import { statusOf } from "./app-status.tsx";
import { tileMarker } from "./app-tiles.stylex.ts";
import type { Viewer } from "./apps-overview.tsx";
import type { AppsView } from "./kept-apps.ts";

// The Apps on the Apps page (apps-overview.tsx), as a grid of tiles or a
// list of one-line rows. A tile is a soft rounded ground with the App's
// picture on it (the one core keeps of its current version, apps/pictures.ts)
// or, with none or one that won't load, the silhouette of an App page
// (app-silhouette.tsx), or its process's mark; its name, one line, under
// it. A row is the same App small: its mark, its name and where
// it stands. The whole tile or row opens the App (/apps/$app).
//
// Over a tile, and while anything in it has focus, a pin stands at its top
// start and a "…" at its top end; a pinned App keeps its pin showing. On a
// screen without hover (touch) both always show. The "…" holds what the
// person can do with the App today, in this order: pin it, share it, copy
// its link, open it in a tab of its own, edit it, its settings, delete it.
// What they may not do now stays in the menu, not pressable, and says why
// on hover and focus.

const NARROW = "@container (width < 36rem)";

const ring = `${size.ringWidth} solid ${colors.ring}`;

const groundRest = `light-dark(${colors.muted}, ${colors.background})`;
const groundHover = `light-dark(${colors.accent}, color-mix(in oklch, ${colors.background} 60%, ${colors.muted}))`;

const styles = stylex.create({
  room: { containerType: "inline-size", minWidth: 0 },
  items: { listStyle: "none", margin: 0, padding: 0 },
  item: { minWidth: 0 },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(auto-fill, minmax(13.5rem, 1fr))",
      [NARROW]: "repeat(2, minmax(0, 1fr))",
    },
    columnGap: { default: space[6], [NARROW]: space[4] },
    rowGap: { default: space[8], [NARROW]: space[6] },
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space[1],
  },
  tile: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space[3],
    minWidth: 0,
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space[3],
    minWidth: 0,
    minHeight: space[12],
    paddingInline: space[2],
    paddingBlock: space[2],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      [stylex.when.ancestor(":hover", tileMarker)]: {
        default: "transparent",
        [media.hover]: colors.muted,
      },
    },
    outline: {
      default: "none",
      ":has([data-tile-link]:focus-visible)": ring,
    },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The ground: soft, rounded, the App standing on it, a step below the page
  // in either mode (muted in light, the darker background in dark, where
  // muted is all but the page's own tone). Under the pointer it shifts a
  // touch — a little deeper in light, a little lifted in dark while staying
  // below the page.
  ground: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    aspectRatio: "16 / 10",
    overflow: "clip",
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: {
      default: groundRest,
      [stylex.when.ancestor(":hover", tileMarker)]: {
        default: groundRest,
        [media.hover]: groundHover,
      },
    },
    outline: {
      default: "none",
      [stylex.when.ancestor(
        ":has([data-tile-link]:focus-visible)",
        tileMarker
      )]: ring,
    },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The App's picture on the tile's sheet: its first words at its top
  // start, the rest cut by the window's edge.
  picture: {
    objectFit: "cover",
    objectPosition: "left top",
  },
  // A row's mark: a picture this small would be noise.
  small: { display: "flex", flexShrink: 0 },
  name: {
    margin: 0,
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    color: colors.foreground,
  },
  tileName: { textAlign: "center", paddingInline: space[2] },
  rowName: { flexGrow: 1 },
  // The name opens the App, its press reaching over the whole tile.
  link: {
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    color: "inherit",
    textDecoration: "none",
    outline: "none",
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
    },
  },
  status: {
    flexShrink: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  // The controls stand over the link's reach. They show on hover, on
  // focus within the tile, while its menu is open, and always where there
  // is no hover.
  control: {
    position: "relative",
    zIndex: 1,
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0,
        [stylex.when.ancestor(":hover", tileMarker)]: 1,
        [stylex.when.ancestor(":focus-within", tileMarker)]: 1,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  start: {
    position: "absolute",
    insetBlockStart: space[2],
    insetInlineStart: space[2],
  },
  end: {
    position: "absolute",
    insetBlockStart: space[2],
    insetInlineEnd: space[2],
  },
  held: { opacity: 1 },
  rowControls: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    flexShrink: 0,
  },
});

/** The App's mark on its row: its process's, or an App's. */
const Mark = ({ overview }: { overview: AppOverview }) =>
  overview.app.process === null ? (
    <IconTile icon={AppWindowIcon} />
  ) : (
    <ProcessTile process={overview.app.process} />
  );

/**
 * What stands on the ground: the App's picture, or while none is kept or
 * the one kept won't load (gone, or no longer the person's to see) its
 * process's mark, or the silhouette of an App page.
 */
const Shown = ({ overview }: { overview: AppOverview }) => {
  const [failed, setFailed] = useState<string>();
  const { picture, app } = overview;
  if (picture === null || picture === failed) {
    return app.process === null ? (
      <AppSilhouette app={app} />
    ) : (
      <ProcessTile process={app.process} />
    );
  }
  return (
    <img
      alt=""
      decoding="async"
      draggable={false}
      loading="lazy"
      onError={() => {
        setFailed(picture);
      }}
      src={picture}
      {...stylex.props(tileSheet.sheet, styles.picture)}
    />
  );
};

/**
 * Whether `element`'s words run past its box, watched as Damsko's `Text`
 * watches its own: kept up to date as the box changes size, and as its
 * words change in a box that does not (a renamed App). Returns the clean-up.
 */
const watchCut = (element: HTMLElement, setCut: (cut: boolean) => void) => {
  const sized = new ResizeObserver(() => {
    setCut(element.scrollWidth > element.clientWidth);
  });
  // New words in a box of the same size: observed anew, the box is reported
  // again after the next layout, and measured then.
  const worded = new MutationObserver(() => {
    sized.unobserve(element);
    sized.observe(element);
  });
  sized.observe(element);
  worded.observe(element, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  return () => {
    sized.disconnect();
    worded.disconnect();
  };
};

/**
 * The App's name, a heading whose link opens the App, on one line. Cut, its
 * whole name is the link's `title`, which the browser shows on its own:
 * nothing drawn over the tile.
 */
const NameLink = ({
  overview,
  row,
  onFocus,
}: {
  overview: AppOverview;
  row: boolean;
  onFocus: () => void;
}) => {
  const { name, id } = overview.app;
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [cut, setCut] = useState(false);
  useEffect(
    () =>
      element === null || typeof ResizeObserver === "undefined"
        ? undefined
        : watchCut(element, setCut),
    [element]
  );
  return (
    <h3 {...stylex.props(styles.name, row ? styles.rowName : styles.tileName)}>
      <Link
        data-tile-link=""
        onFocus={onFocus}
        params={{ app: id }}
        ref={setElement}
        title={cut ? name : undefined}
        to="/apps/$app"
        {...stylex.props(styles.link)}
      >
        {name}
      </Link>
    </h3>
  );
};

/**
 * A menu item the person may not choose now: kept in the menu, reached by
 * the keys, and saying `why` on hover and focus. Drawn as a menu item's
 * element (`DropdownMenuItem asChild`), which gives it its props.
 */
const Unavailable = ({
  why,
  ...item
}: { why: string } & ComponentProps<"div">) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <div {...item} />
    </TooltipTrigger>
    <TooltipContent side="left">{why}</TooltipContent>
  </Tooltip>
);

/** One act in an App's menu: chosen, followed, or out of reach with why. */
interface Act {
  label: string;
  icon: IconData;
  /** Why the person may not do it now; undefined while they may. */
  why?: string | undefined;
  /** A link the item is: a router's or an `<a>`. */
  render?: ReactNode;
  onSelect?: () => void;
  destructive?: boolean;
}

const ActItem = ({ act }: { act: Act }) => {
  const variant = act.destructive === true ? "destructive" : "default";
  if (act.why !== undefined) {
    return (
      <DropdownMenuItem asChild disabled icon={act.icon} variant={variant}>
        <Unavailable why={act.why}>{act.label}</Unavailable>
      </DropdownMenuItem>
    );
  }
  if (act.render !== undefined) {
    return (
      <DropdownMenuItem asChild icon={act.icon} variant={variant}>
        {act.render}
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem
      icon={act.icon}
      onSelect={() => {
        act.onSelect?.();
      }}
      variant={variant}
    >
      {act.label}
    </DropdownMenuItem>
  );
};

/** The App's "…" and its menu, with Delete's question. */
const AppMenu = ({
  overview,
  viewer,
  pinned,
  onPin,
  open,
  onOpenChange,
}: {
  overview: AppOverview;
  viewer: Viewer;
  pinned: boolean;
  onPin: () => void;
  /** Whether the menu is open: its tile keeps its controls showing meanwhile. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const { app, contents } = overview;
  const { id, name } = app;
  const status = statusOf(app);
  const builds = buildsApp(app);

  let shareWhy: string | undefined;
  if (!builds) {
    shareWhy = t`Only its builders can share it.`;
  } else if (!sharesApp(app)) {
    shareWhy = t`Restore it to share it.`;
  }
  let editWhy: string | undefined;
  if (!builds) {
    editWhy = t`Only its builders can edit it.`;
  } else if (status === "archived") {
    editWhy = t`Restore it to edit it.`;
  }
  let openWhy: string | undefined;
  if (status === "archived") {
    openWhy = t`Restore it to open it.`;
  } else if (status !== "live" || !contents.pages) {
    openWhy = t`Publish it with a page to open it.`;
  }
  let deleteWhy: string | undefined;
  if (!removesApp(app, viewer)) {
    deleteWhy =
      app.owner === viewer.userId || isAdmin(viewer.role)
        ? t`Archive it in its settings first.`
        : t`Its owner or an admin can delete it.`;
  }

  const copyLink = async (): Promise<void> => {
    const address = new URL(`/apps/${id}`, window.location.origin).href;
    if (await copyText(address)) {
      toast.success(t`Link copied`);
      return;
    }
    toast.error(t`Copying didn't work`);
  };

  const acts: Act[] = [
    {
      label: pinned ? t`Unpin` : t`Pin`,
      icon: pinned ? PinOffIcon : PinIcon,
      onSelect: onPin,
    },
    {
      label: t`Share`,
      icon: ShareIcon,
      why: shareWhy,
      render: (
        <Link
          params={{ app: id }}
          search={{ section: "sharing" }}
          to="/apps/$app/settings"
        >
          {t`Share`}
        </Link>
      ),
    },
    {
      label: t`Copy link`,
      icon: LinkIcon,
      onSelect: () => {
        void copyLink();
      },
    },
    {
      label: t`Open in a new tab`,
      icon: ArrowUpRightIcon,
      why: openWhy,
      render: (
        <a href={`/apps/${id}/full`} rel="noopener" target="_blank">
          {t`Open in a new tab`}
        </a>
      ),
    },
    {
      label: t`Edit`,
      icon: PencilIcon,
      why: editWhy,
      render: (
        <Link params={{ app: id }} to="/apps/$app">
          {t`Edit`}
        </Link>
      ),
    },
    {
      label: t`Settings`,
      icon: SettingsIcon,
      render: (
        <Link params={{ app: id }} to="/apps/$app/settings">
          {t`Settings`}
        </Link>
      ),
    },
  ];
  const remove: Act = {
    label: t`Delete`,
    icon: TrashIcon,
    why: deleteWhy,
    destructive: true,
    onSelect: () => {
      setDeleting(true);
    },
  };

  return (
    <>
      <DropdownMenu
        onOpenChange={(next) => {
          onOpenChange(next);
        }}
        open={open}
      >
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`More, ${name}`}
            size="icon-sm"
            tooltip={false}
            variant="ghost"
          >
            <Icon icon={EllipsisIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {acts.map((act) => (
            <ActItem act={act} key={act.label} />
          ))}
          <DropdownMenuSeparator />
          <ActItem act={remove} />
        </DropdownMenuContent>
      </DropdownMenu>
      <RemoveAppDialog
        app={app}
        onOpenChange={setDeleting}
        onRemoved={async () => {
          setDeleting(false);
          await router.invalidate({ sync: true });
        }}
        open={deleting}
      />
    </>
  );
};

/** The pin: pins or unpins the App in one press, filled while pinned. */
const PinButton = ({
  name,
  pinned,
  onPin,
}: {
  name: string;
  pinned: boolean;
  onPin: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-label={pinned ? t`Unpin ${name}` : t`Pin ${name}`}
      aria-pressed={pinned}
      onClick={onPin}
      size="icon-sm"
      tooltip={false}
      variant="ghost"
    >
      <Icon icon={pinned ? PinFilledIcon : PinIcon} />
    </Button>
  );
};

/** How many Apps are drawn at first, and with every step further down: whole rows of two to six tiles. */
const step = 60;

/** One App: a tile in the grid, a row in the list. */
const AppTile = ({
  overview,
  view,
  viewer,
  pinned,
  onPin,
  at,
  total,
  onFocusAt,
}: {
  overview: AppOverview;
  view: AppsView;
  viewer: Viewer;
  pinned: boolean;
  /** The same function on every draw, as `onFocusAt` is, so drawing more Apps draws none of the others again. */
  onPin: (app: string) => void;
  /** Its place among all the `total` Apps, from 0. */
  at: number;
  total: number;
  /** Called as its link takes focus, so more is drawn before the keyboard reaches the end. */
  onFocusAt: (at: number) => void;
}) => {
  const { t } = useLingui();
  const { id, name } = overview.app;
  const togglePin = () => {
    onPin(id);
  };
  const onFocus = () => {
    onFocusAt(at);
  };
  // Said by a screen reader where not all the Apps are drawn.
  const place =
    total > step ? { "aria-posinset": at + 1, "aria-setsize": total } : {};
  const words = {
    live: t({ message: "Published", context: "an App's status" }),
    draft: t`Draft`,
    archived: t({ message: "Archived", context: "an App put away" }),
  };
  const [open, setOpen] = useState(false);
  const pin = <PinButton name={name} onPin={togglePin} pinned={pinned} />;
  const menu = (
    <AppMenu
      onOpenChange={setOpen}
      onPin={togglePin}
      open={open}
      overview={overview}
      pinned={pinned}
      viewer={viewer}
    />
  );
  if (view === "list") {
    return (
      <li {...place} {...stylex.props(styles.item)}>
        <article {...stylex.props(styles.row, tileMarker)}>
          <span aria-hidden="true" {...stylex.props(styles.small)}>
            <Mark overview={overview} />
          </span>
          <NameLink onFocus={onFocus} overview={overview} row />
          <span {...stylex.props(styles.status)}>
            {words[statusOf(overview.app)]}
          </span>
          <span {...stylex.props(styles.rowControls)}>
            <span
              {...stylex.props(styles.control, (pinned || open) && styles.held)}
            >
              {pin}
            </span>
            <span {...stylex.props(styles.control, open && styles.held)}>
              {menu}
            </span>
          </span>
        </article>
      </li>
    );
  }
  return (
    <li {...place} {...stylex.props(styles.item)}>
      <article {...stylex.props(styles.tile, tileMarker)}>
        <div aria-hidden="true" {...stylex.props(styles.ground)}>
          <Shown overview={overview} />
        </div>
        <NameLink onFocus={onFocus} overview={overview} row={false} />
        <span
          {...stylex.props(
            styles.control,
            styles.start,
            (pinned || open) && styles.held
          )}
        >
          {pin}
        </span>
        <span
          {...stylex.props(styles.control, styles.end, open && styles.held)}
        >
          {menu}
        </span>
      </article>
    </li>
  );
};

/**
 * The Apps, pinned first, as tiles or rows, the first `step` drawn and more
 * as the reader nears their end; `empty` in their place, one calm line, when
 * there are none.
 */
export const AppTiles = ({
  apps,
  view,
  viewer,
  pinned,
  onPin,
  empty,
  scope,
}: {
  apps: readonly AppOverview[];
  view: AppsView;
  viewer: Viewer;
  pinned: readonly string[];
  onPin: (app: string) => void;
  empty: ReactNode;
  /** Changes on a new search, tab or filter, so the list starts over from the first part. */
  scope?: string;
}) => {
  const { drawn, mark, drawFor } = useDrawnOnPage(
    "apps",
    apps.length,
    step,
    scope
  );
  // The App whose pin was pressed last. Unpinned, it may go back to past
  // what is drawn, and takes the focus that is on it along.
  const [moved, setMoved] = useState<string>();
  const movedTo =
    moved === undefined ? -1 : apps.findIndex(({ app }) => app.id === moved);
  if (moved !== undefined) {
    if (movedTo >= drawn) {
      drawFor(movedTo);
    }
    setMoved(undefined);
  }
  const pin = (app: string) => {
    setMoved(app);
    onPin(app);
  };
  if (apps.length === 0) {
    return <div {...stylex.props(styles.room)}>{empty}</div>;
  }
  return (
    <div {...stylex.props(styles.room)}>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(
          styles.items,
          view === "grid" ? styles.grid : styles.list
        )}
      >
        {apps.slice(0, drawn).map((overview, at) => (
          <AppTile
            at={at}
            key={overview.app.id}
            onFocusAt={drawFor}
            onPin={pin}
            overview={overview}
            pinned={pinned.includes(overview.app.id)}
            total={apps.length}
            view={view}
            viewer={viewer}
          />
        ))}
      </ul>
      {mark}
    </div>
  );
};
