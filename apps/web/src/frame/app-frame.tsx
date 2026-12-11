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
import { colors, media, size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import type { ChatPanels } from "../chat/chat-panel.tsx";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import { useChatToggles, useShownPresence } from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { frameSidebar } from "../outline/outline.tsx";
import { AiKeyBanner } from "./ai-key-banner.tsx";
import { AppSidebar } from "./app-sidebar.tsx";
import { TopClearanceProvider } from "./calm-page.tsx";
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

const styles = stylex.create({
  // Edge-to-edge top banner stack across the card's top edge, with square inner corners.
  banners: {
    [alertVars.bannerCorner]: "0px",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
  },
  // The chat's button at the card's end, at the page bar's height, its
  // empty rim hanging out past the page's room, as the reference's (over
  // the page's panel too, when it has one).
  chatToggle: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineEnd: `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2)`,
    zIndex: 25,
  },
  // On a phone the menu's button is #2503's Menu button, a ghost Button:
  // in the chat button's ink, not the sidebar's greys (site-header.tsx).
  menuInk: {
    display: "contents",
    "--damsko-sidebar-secondary-foreground": {
      default: null,
      [media.maxSm]: colors.foreground,
    },
  },
  // The menu's button at the card's start: on a phone, or on desktop when
  // the sidebar is folded away and the page has no top bar of its own.
  menu: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineStart: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    zIndex: 25,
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
  if (
    (covered && !force) ||
    (!force && (hasOwnTrigger || (!isMobile && state !== "collapsed")))
  ) {
    return null;
  }
  return (
    <span {...stylex.props(styles.menuInk)}>
      <SidebarTrigger style={styles.menu} />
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
 * when the page has one, its side panel
 * (page-panel.tsx), and over its foot what stays at hand on every page
 * (`dock`); beside or over the card, its panels (`panels`), Grasp's chat.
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
  // phone the chat starts under the bar's row, which keeps the button.
  const chatOver = panels?.covered === true && !phone;
  // Room at the page bar's end for the chat's button wherever the chat
  // stands beside the page, as #2503's bar keeps it (app-shell's
  // `data-shell-panels`): only while the button is there, never for a
  // chat kept open about the page's subject, which has none.
  const { placements } = useShownPresence();
  const toggles = useChatToggles();
  const chatBeside =
    toggles &&
    (placements.includes("floating") || placements.includes("docked"));
  const [bannerSlot, setBannerSlot] = useState<HTMLDivElement | null>(null);
  const card = (
    <AppShellCard
      banner={
        <div {...stylex.props(styles.banners)}>
          <AiKeyBanner core={core} identity={identity} />
          <div ref={setBannerSlot} {...stylex.props(styles.banners)} />
        </div>
      }
      covered={covered}
      overlay={
        <>
          <FloatingSidebarTrigger covered={covered} force={phone} />
          {chatOver ? null : <ChatToggle style={styles.chatToggle} />}
        </>
      }
      style={[panels !== undefined && styles.card, covered && styles.spans]}
    >
      <PageBannerProvider slot={bannerSlot}>
        <TopClearanceProvider chatCorner={toggles}>
          <PageWithPanel chatButtonRoom={chatBeside}>
            <AppShellContent>
              <InFrame value>{children}</InFrame>
            </AppShellContent>
          </PageWithPanel>
        </TopClearanceProvider>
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
      </SidebarProvider>
      <Toaster />
    </HeaderPresenceProvider>
  );
};
