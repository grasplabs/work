import {
  AppShellCard,
  AppShellSidebar,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import type { SidebarProviderProps } from "@grasp-os/ui/components/sidebar";
import { Icon } from "@grasp-os/ui/lib/icons";
import { radius } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { GraspMark } from "../frame/grasp-mark.ts";

/**
 * Where the person's sidebar choices are kept in this browser: whether it
 * is folded, and which of its groups (SidebarCollapsible) are. The outline
 * shows the fold before the page's code runs (outline.server.tsx).
 */
export const sidebarKey = "grasp.sidebar";

/**
 * How the app's frame holds its sidebar: the one definition the app's
 * frame (frame/app-frame.tsx) and the outline both give Damsko's
 * SidebarProvider, so they fold alike.
 */
export const frameSidebar = {
  storageKey: sidebarKey,
} as const satisfies Partial<SidebarProviderProps>;

/** How the frame's parts look where the outline draws them too. */
export const outlineStyles = stylex.create({
  // Grasp's mark at the sidebar's head: the app's link home
  // (frame/app-sidebar.tsx `HomeMark`), a picture of it here.
  homeMark: {
    display: "flex",
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    color: "inherit",
  },
});

/** The search's button, drawn as the app's: the outline opens nothing. */
const drawnOnly = (): void => {
  // A picture until the app has drawn its own.
};

/**
 * The app's frame with nothing of anyone's in it, as Damsko's parts draw
 * it: the sidebar beside the page's card, the card alone on a narrow
 * window. Of the sidebar, its head, the same for everyone: Grasp's mark,
 * the search and the fold, as AppShellSidebar draws them in the app; its
 * rows and the person, which differ by person, are the app's to draw. The
 * build draws it into index.html (outline.server.tsx), where it stands
 * until the app has drawn its own. That the two stand alike (and fold
 * alike) is checked against the app itself (e2e/outline.e2e.ts).
 */
export const Outline = () => (
  <SidebarProvider {...frameSidebar}>
    <AppShellSidebar
      mark={
        <span {...stylex.props(outlineStyles.homeMark)}>
          <Icon icon={GraspMark} label="Grasp" />
        </span>
      }
      onSearchOpenChange={drawnOnly}
    >
      {null}
    </AppShellSidebar>
    <AppShellCard>{null}</AppShellCard>
  </SidebarProvider>
);
