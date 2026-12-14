import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@grasp-os/ui/components/breadcrumb";
import { breadcrumbVars } from "@grasp-os/ui/components/breadcrumb.stylex";
import { SidebarTrigger, useSidebar } from "@grasp-os/ui/components/sidebar";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { px } from "@grasp-os/ui/lib/tokens.values";
import { nothing } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useSyncExternalStore } from "react";
import type { ComponentPropsWithRef, ReactElement, ReactNode } from "react";

import { useOwnSidebarTrigger } from "./header-presence.tsx";
import { UnmarkedLink } from "./unmarked-link.tsx";

// The shell's bar container (item-shell.tsx): the 3-column centered grid stays
// active down to 30rem (so 1280-1344px laptops with a docked chat keep true
// centering without a mid-width jump); below 30rem (a phone's bar) centered
// preview controls hide and the bar switches to flex spacing.
const BAR = "@container bar";
const PHONE_BAR = `${BAR} (width < 30rem)`;

// The sidebar folded away, read from the sidebar's attributes alone (matches
// Damsko's AppShellHeader).
const FOLDED = ':has([data-slot="sidebar"][data-state="collapsed"])';

// Room a phone crumb link keeps round its words for its focus ring, given back
// by a negative margin, and the reach of that ring past the words.
const CRUMB_ROOM = `calc(${space["1"]} - ${size.hairline})`;
const RING_REACH = `calc(${size.ringWidth} + ${size.ringOffsetText} + ${CRUMB_ROOM})`;

// A phone's window, under 640px: the bar keeps only the page and the step before it.
const PHONE = `(width < ${px.sm}px)`;

const onPhoneChange = (changed: () => void): (() => void) => {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return nothing;
  }
  const list = window.matchMedia(PHONE);
  list.addEventListener("change", changed);
  return () => {
    list.removeEventListener("change", changed);
  };
};

/** Whether the window is a phone's now, followed as it changes; never on the server. */
const usePhone = (): boolean =>
  useSyncExternalStore(
    onPhoneChange,
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(PHONE).matches,
    () => false
  );

const styles = stylex.create({
  // The bar's line stops inside the card's own edge line, as the chat's
  // head line does (panels.tsx `headLine`): run to the card's edge, the two
  // lines cross and the pixel where they meet reads darker. A phone's card
  // has no edge line, so there it runs edge to edge.
  bar: {
    position: "sticky",
    insetBlockStart: 0,
    zIndex: 20,
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: space["2"],
    boxSizing: "border-box",
    minWidth: 0,
    height: size.appShellBar,
    marginInline: { default: size.hairline, [media.maxSm]: 0 },
    paddingInlineStart: size.appShellPageInline,
    paddingInlineEnd: `calc(${size.appShellPageInline} + ${appShellVars.barEndRoom})`,
    backgroundColor: colors.sidebarCard,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: colors.border,
      [media.maxSm]: colors.sidebarCardBorder,
      [media.forcedColors]: "CanvasText",
    },
  },
  // With centered controls, a 3-column grid places them at exact geometric
  // center of the bar down to 30rem while equal outer padding keeps the
  // center invariant to a collapsed chat button (`barEndRoom` sits inside the
  // end track). `minmax(min-content, 1fr)` on the end track stays symmetric
  // with `minmax(0, 1fr)` on the start whenever the actions fit half the
  // remaining width, and freezes at its content width before any collision.
  // Below 30rem, where centered controls hide, it falls back to flex spacing.
  centeredBar: {
    display: { default: "grid", [PHONE_BAR]: "flex" },
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto minmax(min-content, 1fr)",
      [PHONE_BAR]: null,
    },
    justifyContent: { default: null, [PHONE_BAR]: "space-between" },
    paddingInlineEnd: {
      default: size.appShellPageInline,
      [PHONE_BAR]: `calc(${size.appShellPageInline} + ${appShellVars.barEndRoom})`,
    },
  },
  // When the sidebar trigger shows in the bar (folded or narrow window), give
  // the start track at least the trigger's own width so the toggle can never
  // collapse into the centered controls while the breadcrumb still truncates.
  centeredBarWithTrigger: {
    gridTemplateColumns: {
      default: `minmax(${size.sidebarIconButton}, 1fr) auto minmax(min-content, 1fr)`,
      [PHONE_BAR]: null,
    },
  },
  start: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    alignItems: "center",
    columnGap: space["2"],
    minWidth: 0,
  },
  centeredStart: {
    justifySelf: { default: "stretch", [PHONE_BAR]: null },
    flexGrow: {
      default: 0,
      [PHONE_BAR]: 1,
    },
  },
  centeredStartWithTrigger: {
    minWidth: { default: size.sidebarIconButton, [PHONE_BAR]: 0 },
  },
  where: {
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    columnGap: space["3"],
    minWidth: 0,
    overflowX: "clip",
    paddingInlineEnd: space["1"],
    [breadcrumbVars.mutedForeground]: colors.sidebarSecondaryForeground,
    [breadcrumbVars.subtleForeground]: colors.sidebarTertiaryForeground,
    [breadcrumbVars.foreground]: colors.sidebarForeground,
    [breadcrumbVars.separatorInset]: space["1"],
  },
  trigger: {
    display: "flex",
    flexShrink: 0,
    width: {
      default: 0,
      [media.maxLg]: "auto",
      [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]:
        size.sidebarIconButton,
    },
    opacity: {
      default: 0,
      [media.maxLg]: 1,
      [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]: 1,
    },
    visibility: {
      default: "hidden",
      [media.maxLg]: "visible",
      [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]: "visible",
    },
    transitionProperty: "width, opacity, visibility",
    transitionDuration: motionVars.sidebarFold,
    transitionTimingFunction: duration.easeDrawer,
    marginInlineStart: `calc((${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    marginInlineEnd: `calc(-1 * ${size.sidebarRowGap})`,
    "--damsko-sidebar-secondary-foreground": {
      default: null,
      [media.maxSm]: colors.foreground,
    },
  },
  step: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: breadcrumbVars.foreground,
    fontWeight: font.weightMedium,
  },
  center: {
    display: { default: "flex", [PHONE_BAR]: "none" },
    alignItems: "center",
    justifyContent: "center",
    justifySelf: { default: "center", [PHONE_BAR]: null },
    flexShrink: 0,
    minWidth: 0,
  },
  end: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "flex-end",
    minWidth: 0,
    marginInlineStart: "auto",
  },
  centeredEnd: {
    justifySelf: { default: "stretch", [PHONE_BAR]: null },
    marginInlineStart: 0,
    paddingInlineEnd: {
      default: appShellVars.barEndRoom,
      [PHONE_BAR]: 0,
    },
  },
  // An empty end track still balances the 3-column grid and reserves
  // `barEndRoom`, then hides on phone flex bars so there is no phantom gap.
  emptyCenteredEnd: {
    display: { default: "flex", [PHONE_BAR]: "none" },
  },
  // What it is doing takes only the room left over in the end track, never
  // pushing the centered controls or squeezing the name. An idle live region
  // (`:empty` child) takes 0px with no phantom gap; while active it keeps
  // `size.iconSm` (16px) plus an 8px gap so the spinner/icon never clips
  // while long status text still counts for 0px (`contain: "inline-size"`).
  endStatus: {
    display: "flex",
    alignItems: "center",
    justifyContent: "safe flex-end",
    flexGrow: { default: 1, [PHONE_BAR]: 0 },
    flexShrink: 1,
    flexBasis: { default: 0, [PHONE_BAR]: "auto" },
    minWidth: {
      default: 0,
      ":has(> :not(:empty))": size.iconSm,
    },
    overflowX: "clip",
    contain: { default: "inline-size", [PHONE_BAR]: "none" },
  },
  // Reserve an 8px gap before actions only while the status region is non-empty.
  endStatusGap: {
    marginInlineEnd: {
      default: 0,
      ":has(> :not(:empty))": space["2"],
    },
  },
  actions: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: space["2"],
  },
  phoneTrail: {
    display: "flex",
    minWidth: `calc(${space["8"]} + 2 * ${RING_REACH})`,
    overflow: "clip",
    padding: RING_REACH,
    margin: `calc(-1 * ${RING_REACH})`,
    marginInlineEnd: `calc(2 * ${space["3"]} - ${space["2"]} - ${RING_REACH})`,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  phoneCrumbs: {
    display: "flex",
    flexDirection: "row-reverse",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    alignContent: "flex-start",
    columnGap: space["2"],
    rowGap: RING_REACH,
    blockSize: {
      default: font.textSmLine,
      [media.pointerCoarse]: size.tapTarget,
    },
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  phoneStep: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: space["2"],
    minBlockSize: { default: null, [media.pointerCoarse]: size.tapTarget },
    color: colors.sidebarSecondaryForeground,
  },
  phoneSlash: {
    display: "flex",
    flexShrink: 0,
    color: colors.sidebarTertiaryForeground,
  },
  phoneLink: {
    display: "inline-flex",
    minWidth: 0,
    alignItems: "center",
    minHeight: { default: null, [media.pointerCoarse]: size.tapTarget },
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    color: {
      default: colors.sidebarSecondaryForeground,
      ":hover": { default: null, [media.hover]: colors.sidebarForeground },
    },
    textDecoration: "none",
    whiteSpace: "nowrap",
    paddingInline: CRUMB_ROOM,
    marginInline: `calc(-1 * ${CRUMB_ROOM})`,
  },
  phonePage: {
    order: -100,
    display: "flex",
    alignItems: "center",
    flexShrink: 1,
    minWidth: space["8"],
    minBlockSize: { default: null, [media.pointerCoarse]: size.tapTarget },
  },
  phonePageWords: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.sidebarForeground,
    fontWeight: font.weightMedium,
  },
});

/** A step on the way to the page; the last one is the page itself. */
export type Crumb =
  | { label: string }
  | {
      label: string;
      to: "/" | "/brain" | "/apps" | "/workflows" | "/agents" | "/connectors";
    }
  | {
      label: string;
      to: "/brain";
      search: { space: string };
    }
  | { label: string; to: "/brain/$noteId"; params: { noteId: string } }
  | {
      label: string;
      to: "/brain/sections/$sectionId";
      params: { sectionId: string };
    }
  | { label: string; to: "/apps/$app"; params: { app: string } }
  | {
      label: string;
      to: "/workflows/$workflow";
      params: { workflow: string };
    };

type CrumbLinkProps = Omit<ComponentPropsWithRef<"a">, "href" | "ref">;

/** Where a crumb leads, as a router link without `aria-current="page"`: the bar or inline crumbs give it its look and words. */
export const crumbLink = (
  crumb: Extract<Crumb, { to: string }>,
  props?: CrumbLinkProps
): ReactElement<Record<string, unknown>> => {
  // A place on the brain's atlas: a region, a folder in it, a note there.
  if ("search" in crumb) {
    return <UnmarkedLink {...props} search={crumb.search} to="/brain" />;
  }
  if (!("params" in crumb)) {
    return <UnmarkedLink {...props} to={crumb.to} />;
  }
  if (crumb.to === "/workflows/$workflow") {
    return (
      <UnmarkedLink
        {...props}
        params={crumb.params}
        to="/workflows/$workflow"
      />
    );
  }
  if (crumb.to === "/brain/$noteId") {
    return (
      <UnmarkedLink {...props} params={crumb.params} to="/brain/$noteId" />
    );
  }
  if (crumb.to === "/brain/sections/$sectionId") {
    return (
      <UnmarkedLink
        {...props}
        params={crumb.params}
        to="/brain/sections/$sectionId"
      />
    );
  }
  return <UnmarkedLink {...props} params={crumb.params} to="/apps/$app" />;
};

/** Marks a wrapped phone crumb inert so only visible steps stay reachable. */
const watchStep = (item: HTMLLIElement | null): (() => void) | undefined => {
  const list = item?.parentElement;
  if (item === null || list === null || list === undefined) {
    return undefined;
  }
  const place = () => {
    item.inert =
      item.getBoundingClientRect().top >= list.getBoundingClientRect().bottom;
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(list);
  for (const child of list.children) {
    observer.observe(child);
  }
  return () => {
    observer.disconnect();
  };
};

/** A phone trail's step: its link in the sidebar's quieter words, or its name in the page's look. */
const PhoneStep = ({ crumb }: { crumb: Crumb }) =>
  "to" in crumb ? (
    crumbLink(crumb, {
      ...stylex.props(styles.phoneLink, focusRingText),
      children: crumb.label,
    })
  ) : (
    <span title={crumb.label} {...stylex.props(styles.phonePageWords)}>
      {crumb.label}
    </span>
  );

/** The page and the step before it on a phone, dropping the step if both do not fit. */
const PhoneTrail = ({
  step,
  page,
  label,
}: {
  step: Crumb | undefined;
  page: string;
  label: string;
}) => (
  <nav
    aria-label={label}
    data-slot="breadcrumb"
    {...stylex.props(styles.phoneTrail)}
  >
    <ol {...stylex.props(styles.phoneCrumbs)}>
      {step === undefined ? null : (
        <li ref={watchStep} {...stylex.props(styles.phoneStep)}>
          <PhoneStep crumb={step} />
          <span aria-hidden="true" {...stylex.props(styles.phoneSlash)}>
            /
          </span>
        </li>
      )}
      <li {...stylex.props(styles.phonePage)}>
        <span
          aria-current="page"
          title={page}
          {...stylex.props(styles.phonePageWords)}
        >
          {page}
        </span>
      </li>
    </ol>
  </nav>
);

/** One step inside the desktop breadcrumb list. */
const DesktopStep = ({ crumb, last }: { crumb: Crumb; last: boolean }) => {
  if (last) {
    return <BreadcrumbPage>{crumb.label}</BreadcrumbPage>;
  }
  if ("to" in crumb) {
    return (
      <BreadcrumbLink asChild>
        {crumbLink(crumb, { children: crumb.label })}
      </BreadcrumbLink>
    );
  }
  return <span {...stylex.props(styles.step)}>{crumb.label}</span>;
};

/** The breadcrumb trail: phone form under 640px, full path otherwise. */
const HeaderTrail = ({
  crumbs,
  label,
  phone,
}: {
  crumbs: readonly Crumb[];
  label: string;
  phone: boolean;
}) => {
  const page = crumbs.at(-1);
  if (phone && page !== undefined) {
    return <PhoneTrail label={label} page={page.label} step={crumbs.at(-2)} />;
  }
  if (crumbs.length === 0) {
    return null;
  }
  return (
    <Breadcrumb aria-label={label}>
      <BreadcrumbList>
        {crumbs.map((crumb, index) => (
          <Fragment key={`${crumb.label}-${String(index)}`}>
            {index > 0 ? <BreadcrumbSeparator>/</BreadcrumbSeparator> : null}
            <BreadcrumbItem>
              <DesktopStep crumb={crumb} last={index === crumbs.length - 1} />
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
};

/**
 * The top bar for full-canvas item views (App viewer/workspace and
 * Workflow editor): the page's crumbs (the last is the page itself), where
 * its subject stands after them (`trailing`), optional centered controls
 * (`center`, placed in the middle track of a 3-column grid across wide
 * bars), optional status before the actions (`status`), and at its end the
 * page's actions.
 */
export const SiteHeader = ({
  crumbs,
  actions,
  trailing,
  center,
  status,
}: {
  crumbs: readonly Crumb[];
  actions?: ReactNode;
  /**
   * Where its subject stands, an item of the row after the crumbs: one
   * that gives way where the bar is narrow takes no room, nor the gap
   * before it, once it has (`display: none`), so the crumbs keep it.
   */
  trailing?: ReactNode;
  /** Controls centered horizontally across the bar (such as preview controls). */
  center?: ReactNode;
  /** Live status: in the end track beside `actions` when `center` is present, otherwise after `trailing`. */
  status?: ReactNode;
}) => {
  useOwnSidebarTrigger();
  const words = useI18n();
  const phone = usePhone();
  const { isMobile, state } = useSidebar();
  const away = isMobile || state === "collapsed";
  const centered = center !== undefined;
  const endStatus = centered ? status : undefined;
  const startStatus = centered ? undefined : status;
  const hasEndContent = actions !== undefined || endStatus !== undefined;
  const hasEnd = centered || hasEndContent;

  return (
    <header
      data-slot="app-shell-header"
      {...stylex.props(
        styles.bar,
        centered && styles.centeredBar,
        centered && away && styles.centeredBarWithTrigger
      )}
    >
      <div
        data-slot="site-header-start"
        {...stylex.props(
          styles.start,
          centered && styles.centeredStart,
          centered && away && styles.centeredStartWithTrigger
        )}
      >
        <span inert={!away} {...stylex.props(styles.trigger)}>
          <SidebarTrigger />
        </span>
        <div {...stylex.props(styles.where)}>
          <HeaderTrail
            crumbs={crumbs}
            label={words.breadcrumb.name}
            phone={phone}
          />
          {trailing}
          {startStatus}
        </div>
      </div>
      {centered ? (
        <div data-slot="site-header-center" {...stylex.props(styles.center)}>
          {center}
        </div>
      ) : null}
      {hasEnd ? (
        <div
          data-slot="site-header-end"
          {...stylex.props(
            styles.end,
            centered && styles.centeredEnd,
            centered && !hasEndContent && styles.emptyCenteredEnd
          )}
        >
          {endStatus === undefined ? null : (
            <div
              {...stylex.props(
                styles.endStatus,
                actions !== undefined && styles.endStatusGap
              )}
            >
              {endStatus}
            </div>
          )}
          {actions === undefined ? null : (
            <div {...stylex.props(styles.actions)}>{actions}</div>
          )}
        </div>
      ) : null}
    </header>
  );
};
