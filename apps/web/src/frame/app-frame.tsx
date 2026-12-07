import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  AppShellCard,
  AppShellContent,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import {
  SidebarProvider,
  SidebarTrigger,
} from "@grasp-os/ui/components/sidebar";
import { Toaster } from "@grasp-os/ui/components/toast";
import {
  colors,
  duration,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { ChatPanels } from "../chat/chat-panel.tsx";
import { ChatToggle } from "../chat/chat-toggle.tsx";
import { useChatToggles, useShownPresence } from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core-connection.ts";
import type { Loaded } from "../load-from-core.tsx";
import { AiKeyBanner, providersOf } from "./ai-key-banner.tsx";
import { AppSidebar } from "./app-sidebar.tsx";
import { InFrame } from "./in-frame.ts";
import { PageWithPanel } from "./page-panel.tsx";
import {
  ChatPanelsBeside,
  useChatCover,
} from "./panels/chat-panels-beside.tsx";
import { Folded, useCovered, useGlide } from "./sidebar-glide.ts";

/**
 * Where the person's sidebar choices are kept in this browser: whether it
 * is folded, and which of its groups (SidebarCollapsible) are.
 */
export const sidebarKey = "grasp.sidebar";

const styles = stylex.create({
  // The dock fades out under a panel gone full screen, as the card's page
  // does, and back a beat after the panel starts to leave.
  covered: { opacity: 0, transitionDelay: "0s" },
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
  // The menu's button at the row's start on a phone, where the page's bar
  // has its trigger (site-header.tsx), while the chat covers the page.
  menu: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineStart: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    zIndex: 25,
  },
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
  // The sidebar's glide (sidebar-glide.ts): what stands beside the sidebar
  // (the card, or the room of the card and the chat) lies over the sidebar,
  // which stays still under it.
  over: { position: "relative", zIndex: 2 },
  // Folded: the card's start where the folded sidebar leaves it, over the
  // sidebar's room.
  glided: {
    marginInlineStart: {
      default: null,
      [media.lg]: `calc(${size.sidebarCardGap} - ${size.sidebarWidth})`,
    },
  },
  // The same for the card and the chat's room, whose card keeps its margin.
  roomGlided: {
    marginInlineStart: {
      default: null,
      [media.lg]: `calc(-1 * ${size.sidebarWidth})`,
    },
  },
});

/**
 * Says where the page's column stands in the window, on the document, as
 * the sidebar folds, a panel opens beside it and the window resizes: its
 * start, end and foot, for the dock, which so stands in the middle of the
 * page and not of its panel.
 */
const usePublishedPage = () => {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = page.current;
    if (element === null) {
      return () => {
        // Nothing was watched.
      };
    }
    const root = document.documentElement;
    const publish = () => {
      const box = element.getBoundingClientRect();
      root.style.setProperty("--app-shell-main-left", `${box.left}px`);
      root.style.setProperty(
        "--app-shell-main-right",
        `${root.clientWidth - box.right}px`
      );
      // On the document, as the dock is placed: the same wherever the
      // document stands scrolled when it is measured.
      root.style.setProperty(
        "--app-shell-main-bottom",
        `${root.clientHeight - (box.bottom + window.scrollY)}px`
      );
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    observer.observe(root);
    return () => {
      observer.disconnect();
      for (const edge of ["left", "right", "bottom"]) {
        root.style.removeProperty(`--app-shell-main-${edge}`);
      }
    };
  }, []);
  return page;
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

/**
 * Folded, the sidebar is open under the card and out of reach
 * (sidebar-glide.ts), and this says "folded" where Damsko's page bar looks
 * (its fold button shows when a folded sidebar stands in the frame).
 */
const Covered = ({ folded }: { folded: boolean }) => {
  useCovered(folded);
  return folded ? (
    <span data-slot="sidebar" data-state="collapsed" hidden />
  ) : null;
};

/**
 * The signed-in product's frame, composed from Damsko's AppShell parts:
 * the sidebar (AppShellSidebar, in app-sidebar.tsx) beside the page, or a
 * sheet from the start on a narrow window, folded as the person left it
 * (`storageKey`), the card gliding over it to fold it (sidebar-glide.ts);
 * the page's card (AppShellCard, the main landmark) with
 * the AI providers' banner across its top, the page under it with its own
 * bar (SiteHeader) and, when the page has one, its side panel
 * (page-panel.tsx), and over its foot what stays at hand on every page
 * (`dock`); beside or over the card, its panels (`panels`), Grasp's chat.
 * The shell's pages are in it, with all of them, and a page outside the
 * shell for someone signed in, such as a decision opened from a link, with
 * none of them.
 */
export const AppFrame = ({
  core,
  identity,
  providersRead,
  dock,
  dockRoom = false,
  panels,

  children,
}: {
  core: CoreConnection;
  identity: Identity;
  /**
   * The AI providers' listing, the banner's first read, as the shell
   * started it on being entered (the banner's `entered`).
   */
  providersRead?: Promise<Loaded<AiProvidersListing>>;
  /** Over the page, centred at its foot: the chat's idle bar. */
  dock?: ReactNode;
  /** The page fills the card and the dock stands over its foot: the page keeps room for it. */
  dockRoom?: boolean;
  /** Beside the page, floating over it, or over it full screen: Grasp's chat. */
  panels?: ChatPanels;
  children: ReactNode;
}) => {
  const page = usePublishedPage();
  const { folded, toggle: handleFold } = useGlide(sidebarKey);
  const dockHeight = useDockHeight(dockRoom);
  const cover = useChatCover(panels);
  const { covered, phone } = cover.place;
  // Room at the page bar's end for the chat's button wherever the chat
  // stands beside the page, as #2503's bar keeps it (app-shell's
  // `data-shell-panels`): only while the button is there, never for a
  // chat kept open about the page's subject, which has none.
  const { placements } = useShownPresence();
  const toggles = useChatToggles();
  const chatBeside =
    toggles &&
    (placements.includes("floating") || placements.includes("docked"));
  const card = (
    <AppShellCard
      banner={
        <AiKeyBanner
          entered={providersRead}
          identity={identity}
          providers={providersOf(core)}
        />
      }
      covered={covered}
      overlay={
        <>
          <ChatToggle style={styles.chatToggle} />
          {/* On a phone the chat lies over the page under the bar's row,
              which keeps the menu's button, as #2503's shell does. */}
          {phone ? (
            <span {...stylex.props(styles.menuInk)}>
              <SidebarTrigger style={styles.menu} />
            </span>
          ) : null}
        </>
      }
      style={[
        panels !== undefined && styles.card,
        covered && styles.spans,
        panels === undefined && styles.over,
        panels === undefined && folded && styles.glided,
      ]}
    >
      <PageWithPanel chatButtonRoom={chatBeside} dockHeight={dockHeight}>
        <AppShellContent ref={page}>
          <InFrame value>{children}</InFrame>
        </AppShellContent>
      </PageWithPanel>
    </AppShellCard>
  );
  return (
    // Damsko's Toaster (below) is the app's one place for toasts: a page
    // mounts none of its own and calls Damsko's `toast`.
    <>
      {/* The sidebar itself stays open and still; its toggle glides the
          card over it (sidebar-glide.ts). The key still keeps its groups. */}
      <SidebarProvider onOpenChange={handleFold} open storageKey={sidebarKey}>
        <Folded value={folded}>
          <AppSidebar core={core} identity={identity} />
          <Covered folded={folded} />
          {panels === undefined ? (
            card
          ) : (
            <ChatPanelsBeside
              card={card}
              cover={cover}
              panels={panels}
              style={[styles.over, folded && styles.roomGlided]}
            />
          )}
          {dock === undefined ? null : (
            <div {...stylex.props(styles.dockLayer)}>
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
        </Folded>
      </SidebarProvider>
      <Toaster />
    </>
  );
};
