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
import {
  colors,
  duration,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { ChatPanels } from "../chat/chat-panel.tsx";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import { useChatToggles, useShownPresence } from "../chat/global-chat.tsx";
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
  // The dock fades out under a panel gone full screen, as the card's page
  // does, and back a beat after the panel starts to leave.
  covered: { opacity: 0, transitionDelay: "0s" },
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
  // Over the page, centred at the card's foot, clear of its edges: what
  // stays at hand on every page. Not in the card's own box, which is the
  // main landmark (SidebarInset), so it is no part of the page's content:
  // over it, on the card's edges as the card publishes them. Placed on the
  // document, not the window, so it moves with the card where the document
  // scrolls (a phone's page scrolled to its end), as #2503's dock, which
  // stands in its card. Presses go through where it has nothing.
  dock: {
    position: "absolute",
    insetInlineStart: `calc(var(--app-shell-main-left, 0px) + ${space["4"]})`,
    insetInlineEnd: `calc(var(--app-shell-main-right, 0px) + ${space["4"]})`,
    insetBlockEnd: `calc(var(--app-shell-main-bottom, 0px) + ${space["4"]})`,
    zIndex: 30,
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
    transitionProperty: "opacity",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
    // On a phone it stands in the card, which is the window, and nothing
    // of it (its shadow, its light) reaches past the card's foot, as
    // #2503's dock in its card: cut at the card's foot, `space4` under it.
    clipPath: {
      default: null,
      [media.maxSm]: `inset(-100vh -100vw calc(-1 * ${space["4"]}) -100vw)`,
    },
  },
  // The window's room on the document, the dock's own: what the dock holds
  // (its light, a bar sunk away under the foot) is cut at it, so it never
  // makes the document taller, as #2503's dock in its card never does.
  dockLayer: {
    position: "absolute",
    inset: 0,
    zIndex: 30,
    overflow: "clip",
    pointerEvents: "none",
  },
  // What it holds takes presses again: inherited, through a wrapper that
  // draws no box of its own.
  docked: { display: "contents", pointerEvents: "auto" },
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

/**
 * Says where the page's column stands in the window, as the sidebar folds,
 * a panel opens beside it and the window resizes: its start, end and foot,
 * for the dock, which so stands in the middle of the page and not of its
 * panel. Said on the dock's layer, the one place that reads them, and only
 * while there is a dock: on the document's root, each change restyled the
 * whole page, every frame of the sidebar's fold.
 */
const usePublishedPage = (docked: boolean) => {
  const page = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = page.current;
    const target = layer.current;
    if (!docked || element === null || target === null) {
      return () => {
        // Nothing was watched.
      };
    }
    const root = document.documentElement;
    const publish = () => {
      // Every read before any write: a write between them would make the
      // next read lay the page out again.
      const box = element.getBoundingClientRect();
      const right = root.clientWidth - box.right;
      // On the document, as the dock is placed: the same wherever the
      // document stands scrolled when it is measured.
      const bottom = root.clientHeight - (box.bottom + window.scrollY);
      target.style.setProperty("--app-shell-main-left", `${box.left}px`);
      target.style.setProperty("--app-shell-main-right", `${right}px`);
      target.style.setProperty("--app-shell-main-bottom", `${bottom}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, [docked]);
  return { page, layer };
};

/**
 * How tall the dock's bar is while `on`, followed as it changes (a box
 * that grows with what is typed); null while off or not yet measured.
 */
const useDockHeight = (on: boolean): number | null => {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const held = on
      ? document.querySelector<HTMLElement>(
          "[data-slot=app-shell-dock] > * > *"
        )
      : null;
    if (held === null) {
      return () => {
        // Nothing was watched.
      };
    }
    const observer = new ResizeObserver(() => {
      setHeight(Math.ceil(held.getBoundingClientRect().height));
    });
    observer.observe(held);
    return () => {
      observer.disconnect();
    };
  }, [on]);
  return on ? height : null;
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
  dock,
  dockRoom = false,
  panels,

  children,
}: {
  core: CoreConnection;
  identity: Identity;
  /** Over the page, centred at its foot: the chat's idle bar. */
  dock?: ReactNode;
  /** The page fills the card and the dock stands over its foot: the page keeps room for it. */
  dockRoom?: boolean;
  /** Beside the page, floating over it, or over it full screen: Grasp's chat. */
  panels?: ChatPanels;
  children: ReactNode;
}) => {
  const { page, layer } = usePublishedPage(dock !== undefined);
  const dockHeight = useDockHeight(dockRoom);
  const cover = useChatCover(panels);
  const { covered, phone } = cover.place;
  // Room at the page bar's end for the chat's button wherever the chat
  // stands beside the page, as #2503's bar keeps it (app-shell's
  // `data-shell-panels`): only while the button is there.
  const { placements } = useShownPresence();
  const toggles = useChatToggles();
  const chatBeside =
    toggles &&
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
          <ChatToggle style={styles.chatToggle} />
        </>
      }
      style={[panels !== undefined && styles.card, covered && styles.spans]}
    >
      <PageBannerProvider slot={bannerSlot}>
        <PageWithPanel chatButtonRoom={chatBeside} dockHeight={dockHeight}>
          <AppShellContent ref={page}>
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
        {dock === undefined ? null : (
          <div ref={layer} {...stylex.props(styles.dockLayer)}>
            <div
              data-slot="app-shell-dock"
              inert={panels?.covered === true}
              {...stylex.props(
                styles.dock,
                panels?.covered === true && styles.covered
              )}
            >
              <div {...stylex.props(styles.docked)}>{dock}</div>
            </div>
          </div>
        )}
      </SidebarProvider>
      <Toaster />
    </HeaderPresenceProvider>
  );
};
