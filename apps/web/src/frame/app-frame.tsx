import type { Identity } from "@grasp-os/shared/rpc";
import {
  AppShellCard,
  AppShellContent,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { alertVars } from "@grasp-os/ui/components/alert.stylex";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@grasp-os/ui/components/sidebar";
import { Toaster } from "@grasp-os/ui/components/toast";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { ChatEdge } from "../chat/chat-edge.tsx";
import type { ChatPanels } from "../chat/chat-panel.tsx";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import {
  useChatEdge,
  useChatToggles,
  useShownPresence,
} from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core/core-connection.ts";
import { useNarrow } from "../hooks/use-narrow.ts";
import { frameSidebar } from "../outline/outline.tsx";
import { AiKeyBanner } from "./ai-key-banner.tsx";
import { AppSidebar } from "./app-sidebar.tsx";
import { frameVars } from "./frame-vars.stylex.ts";
import {
  HeaderPresenceProvider,
  useHasOwnSidebarTrigger,
} from "./header-presence.tsx";
import { InFrame } from "./in-frame.ts";
import { overNight, ownCard } from "./own-card.stylex.ts";
import { PageBannerProvider } from "./page-banner.tsx";
import { PageWithPanel } from "./page-panel.tsx";
import {
  ChatPanelsBeside,
  useChatCover,
} from "./panels/chat-panels-beside.tsx";
import {
  sidebarTriggerAway,
  sidebarTriggerCorner,
  sidebarTriggerFade,
  sidebarTriggerPlace,
} from "./sidebar-trigger-place.ts";
import { followHeight, TellStudioBarHeight } from "./studio-bar-height.ts";
import { goesUnderButtons } from "./under-buttons.ts";

/**
 * How far in from the card's end its corner buttons stand (the chat's):
 * their icon on the page's edge, their empty rim hanging out past it.
 */
const cornerInsetEnd = `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2)`;

/** A page in the card that draws the card itself (own-card.stylex.ts). */
const OWN_CARD = ":has([data-own-card])";
/** A page in the card that is dark in both themes where the frame's start button lies over it. */
const NIGHT =
  ':has([data-night]):not(:has([data-slot="app-shell-page-in-card"]))';
/** Where the chat's button at the card's end also lies over that night, not over a side panel. */
const NIGHT_END =
  ':has([data-night]):not(:has([data-slot="app-shell-page-panel"], [data-slot="app-shell-page-in-card"]))';

/** The card's margin less its edge, which a page drawing the card itself lies over. */
const ownCardMargin = `calc(${size.sidebarCardGap} - ${size.hairline})`;

const styles = stylex.create({
  // Edge-to-edge top banner stack across the card's top edge, with square
  // inner corners, each close button (an icon-xs Button, as the chat's)
  // on the line of the chat's button under it.
  banners: {
    [alertVars.bannerCorner]: "0px",
    [alertVars.bannerInsetEnd]: cornerInsetEnd,
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
  },
  bannerStack: { position: "relative" },
  // Round the whole shell, a box of no layout: where a studio's stage starts,
  // under the card's margin, the notices and the studio's bar.
  shell: (notices: string, studioBar: string) => ({
    [frameVars.stageTop]: `calc(${size.sidebarCardGap} + ${notices} + ${studioBar})`,
    display: "contents",
  }),
  // Beside a studio what reaches along the page's end starts at its stage.
  besideStudio: {
    [frameVars.edgeTop]: frameVars.stageTop,
    [frameVars.touchEdgeTop]: `calc(${frameVars.stageTop} + ${space["4"]})`,
    [frameVars.mistTop]: size.hairline,
  },
  // Clip the banners independently of pages that clip themselves. The
  // sidebar trigger stands outside this box so it can sit below them.
  bannerEdges: {
    overflow: "clip",
    borderStartStartRadius: {
      default: null,
      [media.lg]: `calc(${radius.md} - ${size.hairline})`,
    },
    borderStartEndRadius: {
      default: null,
      [media.lg]: `calc(${radius.md} - ${size.hairline})`,
    },
    cornerShape: radius.shape,
  },
  // The chat's button at the card's end, at the page bar's height, its
  // empty rim hanging out past the page's room, as the reference's (over
  // the page's panel too, when it has one).
  chatToggle: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineEnd: cornerInsetEnd,
    zIndex: 25,
    [ghostVars.ink]: overNight.endInk,
    [ghostVars.hover]: overNight.endHover,
    [ghostVars.active]: overNight.endActive,
  },
  // The round it stands on there, as the page's own buttons do.
  chatDisc: {
    display: overNight.endDisc,
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${space["10"]}) / 2)`,
    insetInlineEnd: `calc(${cornerInsetEnd} - (${space["10"]} - ${size.sidebarIconButton}) / 2)`,
    zIndex: 24,
    width: space["10"],
    height: space["10"],
    borderRadius: radius.full,
    backgroundColor: "rgb(255 255 255 / 14%)",
    pointerEvents: "none",
  },
  // On a phone the menu's button is #2503's Menu button, a ghost Button:
  // in the chat button's ink, not the sidebar's greys (site-header.tsx).
  menu: {
    "--damsko-sidebar-secondary-foreground": {
      default: overNight.startQuietInk,
      [media.maxSm]: overNight.startInk,
    },
    "--damsko-foreground": overNight.startInk,
    "--damsko-sidebar-hover": overNight.startHover,
    zIndex: 25,
  },
  // The first stop in the card, drawn just below the notices however tall they are.
  belowBanners: {
    insetBlockStart: `calc(100% + (${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
  },
  // Beside the chat's panels the card keeps no room at its end: the gutter
  // between the two is the panels' handle, as wide as the card's margin
  // (#2503's shell, frame/panels/panels.tsx), which is the card's end
  // margin when no panel stands there.
  card: { marginInlineEnd: 0 },
  // Under the chat lying over it (full screen, or for want of room), the
  // card spans the room beside the sidebar, its margins in, edge to edge on
  // a phone: the ground the chat stands on (#2503's `cardCovered`).
  spans: {
    position: "absolute",
    inset: { default: size.sidebarCardGap, [media.maxSm]: 0 },
    margin: 0,
  },
  // Round the card, what it is in the theme (own-card.stylex.ts), for a
  // page that draws the card itself.
  ownCardIs: {
    display: "contents",
    [ownCard.ground]: colors.sidebarCard,
    [ownCard.edge]: colors.sidebarCardBorder,
  },
  // Round the card, how what the frame lays over the page looks there
  // (own-card.stylex.ts).
  night: {
    [overNight.startInk]: { default: colors.foreground, [NIGHT]: "#fff" },
    [overNight.startQuietInk]: {
      default: colors.sidebarSecondaryForeground,
      [NIGHT]: "#fff",
    },
    [overNight.startHover]: {
      default: colors.sidebarHover,
      [NIGHT]: "rgb(255 255 255 / 14%)",
    },
  },
  nightEnd: {
    [overNight.endInk]: { default: colors.foreground, [NIGHT_END]: "#fff" },
    [overNight.endHover]: {
      default: colors.accent,
      [NIGHT_END]: "transparent",
    },
    [overNight.endActive]: {
      default: colors.accentActive,
      [NIGHT_END]: "transparent",
    },
    [overNight.endDisc]: { default: "none", [NIGHT_END]: "block" },
  },
  // Lent to a page that draws the card itself (`data-own-card`): its own
  // ground and edge go, so the page stands on the window's ground. Only
  // where the card is one, beside the sidebar: under lg the page is the
  // window's whole width, on the card's ground, as ever.
  ownCardLent: {
    display: "contents",
    "--damsko-sidebar-card": {
      default: null,
      [media.lg]: { default: null, [OWN_CARD]: "transparent" },
    },
    "--damsko-sidebar-card-border": {
      default: null,
      [media.lg]: { default: null, [OWN_CARD]: "transparent" },
    },
  },
  // Lent, the card stands out by its unseen edge on every side, so the
  // edge the page draws inside it falls where the card's own would be, to
  // the pixel. Beside the chat's panels its end meets their handle as ever
  // (`card`).
  ownCardRoom: {
    marginBlock: {
      default: null,
      [media.lg]: { default: null, [OWN_CARD]: ownCardMargin },
    },
    marginInline: {
      default: null,
      [media.lg]: { default: null, [OWN_CARD]: ownCardMargin },
    },
  },
});

/**
 * The page's scroller. On a phone a page with no bar of its own runs under
 * the frame's two buttons, which have nothing painted behind them.
 */
const PageScroller = ({ children }: { children: ReactNode }) => {
  const phone = useNarrow();
  const ownBar = useHasOwnSidebarTrigger();
  return (
    <AppShellContent ref={phone && !ownBar ? goesUnderButtons : null}>
      {children}
    </AppShellContent>
  );
};

/** Floating sidebar toggle for pages without a bar (when collapsed or mobile). */
export const FloatingSidebarTrigger = ({
  force,
  covered = false,
}: {
  force: boolean;
  covered?: boolean;
}) => {
  const { state, isMobile } = useSidebar();
  const hasOwnTrigger = useHasOwnSidebarTrigger();
  if (!force && (covered || hasOwnTrigger)) {
    return null;
  }
  const away = !force && !isMobile && state === "expanded";
  return (
    <span
      inert={away}
      {...stylex.props(
        sidebarTriggerPlace,
        sidebarTriggerCorner,
        sidebarTriggerFade,
        styles.menu,
        !force && styles.belowBanners,
        away && sidebarTriggerAway
      )}
    >
      <SidebarTrigger />
    </span>
  );
};

/**
 * The signed-in product's frame, composed from Damsko's AppShell parts:
 * the sidebar (AppShellSidebar, in app-sidebar.tsx) beside the page, or a
 * sheet from the start on a narrow window, folded as the person left it
 * (`storageKey`); the page's card (AppShellCard, the main landmark) with
 * the AI providers' banner across its top, the page under it (with its own
 * item bar on canvas pages, or floating corner controls on calm pages) and,
 * when the page has one, its side panel (page-panel.tsx); beside or over
 * the card, its panels (`panels`), Grasp's chat, which the button at the
 * card's end opens and closes.
 * The shell's pages are in it, with all of them, and a page outside the
 * shell for someone signed in, such as a decision opened from a link, with
 * none of them.
 */
export const AppFrame = ({
  core,
  identity,
  panels,
  children,
}: {
  core: CoreConnection;
  identity: Identity;
  /** Beside the page, floating over it, or over it full screen: Grasp's chat. */
  panels?: ChatPanels;
  children: ReactNode;
}) => {
  const cover = useChatCover(panels);
  const { covered, phone } = cover.place;
  // Full screen the chat's own head stands where its button does, with
  // its Close and Leave full screen: the button would lie over them. On a
  // phone the chat starts under the corner's row, which keeps the button.
  const chatOver = panels?.covered === true && !phone;
  // Room at the page bar's end for the chat's corner button wherever it is
  // shown (mobile, touch, or narrow windows): on desktop the right-edge opener
  // replaces it so header actions align flush to the card's end.
  const { placements } = useShownPresence();
  const toggles = useChatToggles();
  const { mode: edgeMode, available: edge } = useChatEdge();
  const corner = toggles && !chatOver && !edgeMode;
  const chatBeside =
    corner &&
    (placements.includes("floating") || placements.includes("docked"));
  const [bannerSlot, setBannerSlot] = useState<HTMLDivElement | null>(null);
  const [noticesHeight, setNoticesHeight] = useState(0);
  // The studio's bar as it stands, while the page is one (studio-frame.tsx).
  const [studioBarHeight, setStudioBarHeight] = useState<number | null>(null);
  const studioBar =
    studioBarHeight === null ? size.appShellBar : `${studioBarHeight}px`;
  const card = (
    <AppShellCard
      banner={
        <div
          ref={(stack) => followHeight(stack, setNoticesHeight)}
          {...stylex.props(styles.banners, styles.bannerStack)}
        >
          {phone ? null : (
            <FloatingSidebarTrigger covered={covered} force={false} />
          )}
          <div {...stylex.props(styles.banners, styles.bannerEdges)}>
            <AiKeyBanner core={core} identity={identity} />
            <div ref={setBannerSlot} {...stylex.props(styles.banners)} />
          </div>
        </div>
      }
      covered={covered}
      overlay={
        <>
          {/* On a phone the open chat covers the page and makes the banner stack inert. */}
          {phone ? <FloatingSidebarTrigger force /> : null}
          {corner ? (
            <>
              <span {...stylex.props(styles.chatDisc)} />
              <ChatToggle style={styles.chatToggle} />
            </>
          ) : null}
        </>
      }
      style={[
        !covered && styles.ownCardRoom,
        panels !== undefined && styles.card,
        covered && styles.spans,
      ]}
    >
      <PageBannerProvider slot={bannerSlot}>
        <PageWithPanel chatButtonRoom={chatBeside} chatToggle={corner}>
          <PageScroller>
            <TellStudioBarHeight value={setStudioBarHeight}>
              <InFrame value>{children}</InFrame>
            </TellStudioBarHeight>
          </PageScroller>
        </PageWithPanel>
      </PageBannerProvider>
    </AppShellCard>
  );
  // The card, lent to a page that draws it itself (own-card.stylex.ts):
  // boxes of no layout, so the card stands in its row as ever.
  const lent = (
    <div
      {...stylex.props(
        styles.ownCardIs,
        !covered && [styles.night, styles.nightEnd]
      )}
    >
      <div {...stylex.props(styles.ownCardLent)}>{card}</div>
    </div>
  );
  return (
    // Damsko's Toaster (below) is the app's one place for toasts: a page
    // mounts none of its own and calls Damsko's `toast`.
    <HeaderPresenceProvider>
      <div
        {...stylex.props(
          styles.shell(`${noticesHeight}px`, studioBar),
          studioBarHeight !== null && styles.besideStudio
        )}
      >
        <SidebarProvider {...frameSidebar}>
          <AppSidebar core={core} identity={identity} />
          {panels === undefined ? (
            lent
          ) : (
            <ChatPanelsBeside card={lent} cover={cover} panels={panels} />
          )}
          {edge ? <ChatEdge /> : null}
        </SidebarProvider>
      </div>
      <Toaster />
    </HeaderPresenceProvider>
  );
};
