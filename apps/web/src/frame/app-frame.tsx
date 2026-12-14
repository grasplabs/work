import type { Identity } from "@grasp-os/shared/rpc";
import {
  AppShellCard,
  AppShellContent,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { alertVars } from "@grasp-os/ui/components/alert.stylex";
import {
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@grasp-os/ui/components/sidebar";
import { Toaster } from "@grasp-os/ui/components/toast";
import { colors, duration, media, size } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { ChatEdge } from "../chat/chat-edge.tsx";
import type { ChatPanels } from "../chat/chat-panel.tsx";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import {
  useChatEdgeAvailable,
  useChatEdgeMode,
  useChatToggles,
  useShownPresence,
} from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { frameSidebar } from "../outline/outline.tsx";
import { AiKeyBanner } from "./ai-key-banner.tsx";
import { AppSidebar } from "./app-sidebar.tsx";
import {
  HeaderPresenceProvider,
  useHasOwnSidebarTrigger,
} from "./header-presence.tsx";
import { InFrame } from "./in-frame.ts";
import { PageBannerProvider } from "./page-banner.tsx";
import { PageWithPanel } from "./page-panel.tsx";
import {
  ChatPanelsBeside,
  useChatCover,
} from "./panels/chat-panels-beside.tsx";

/**
 * How far in from the card's end its corner buttons stand (the chat's):
 * their icon on the page's edge, their empty rim hanging out past it.
 */
const cornerInsetEnd = `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2)`;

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
  // The chat's button at the card's end, at the page bar's height, its
  // empty rim hanging out past the page's room, as the reference's (over
  // the page's panel too, when it has one).
  chatToggle: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineEnd: cornerInsetEnd,
    zIndex: 25,
  },
  // On a phone the menu's button is #2503's Menu button, a ghost Button:
  // in the chat button's ink, not the sidebar's greys (site-header.tsx).
  menu: {
    display: "flex",
    "--damsko-sidebar-secondary-foreground": {
      default: null,
      [media.maxSm]: colors.foreground,
    },
    // Crossfade with the sidebar's own trigger as it folds.
    transitionProperty: "opacity, visibility",
    transitionDuration: motionVars.sidebarFold,
    transitionTimingFunction: duration.easeDrawer,
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineStart: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    zIndex: 25,
  },
  // The first stop in the card, drawn just below the notices however tall they are.
  belowBanners: {
    insetBlockStart: `calc(100% + (${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
  },
  menuAway: { opacity: 0, visibility: "hidden" },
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
});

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
        styles.menu,
        !force && styles.belowBanners,
        away && styles.menuAway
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
  const edgeMode = useChatEdgeMode();
  const edge = useChatEdgeAvailable();
  const corner = toggles && !chatOver && !edgeMode;
  const chatBeside =
    corner &&
    (placements.includes("floating") || placements.includes("docked"));
  const [bannerSlot, setBannerSlot] = useState<HTMLDivElement | null>(null);
  const card = (
    <AppShellCard
      banner={
        <div {...stylex.props(styles.banners, styles.bannerStack)}>
          {phone ? null : (
            <FloatingSidebarTrigger covered={covered} force={false} />
          )}
          <AiKeyBanner core={core} identity={identity} />
          <div ref={setBannerSlot} {...stylex.props(styles.banners)} />
        </div>
      }
      covered={covered}
      overlay={
        <>
          {/* On a phone the open chat covers the page and makes the banner stack inert. */}
          {phone ? <FloatingSidebarTrigger force /> : null}
          {corner ? <ChatToggle style={styles.chatToggle} /> : null}
        </>
      }
      style={[panels !== undefined && styles.card, covered && styles.spans]}
    >
      <PageBannerProvider slot={bannerSlot}>
        <PageWithPanel chatButtonRoom={chatBeside} chatToggle={corner}>
          <AppShellContent>
            <InFrame value>{children}</InFrame>
          </AppShellContent>
        </PageWithPanel>
      </PageBannerProvider>
    </AppShellCard>
  );
  return (
    // Damsko's Toaster (below) is the app's one place for toasts: a page
    // mounts none of its own and calls Damsko's `toast`.
    <HeaderPresenceProvider>
      <SidebarProvider {...frameSidebar}>
        <AppSidebar core={core} identity={identity} />
        {panels === undefined ? (
          card
        ) : (
          <ChatPanelsBeside card={card} cover={cover} panels={panels} />
        )}
        {edge ? <ChatEdge /> : null}
      </SidebarProvider>
      <Toaster />
    </HeaderPresenceProvider>
  );
};
