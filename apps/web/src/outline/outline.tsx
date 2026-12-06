import { AppShellCard } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Sidebar, SidebarProvider } from "@grasp-os/ui/components/sidebar";
import type { SidebarProviderProps } from "@grasp-os/ui/components/sidebar";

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

/**
 * The app's frame with nothing in it, as Damsko's parts draw it: the
 * sidebar's ground beside the page's card, the card alone on a narrow
 * window. The build draws it into index.html (outline.server.tsx), where
 * it stands until the app has drawn its own; no words, nothing of anyone's.
 *
 * The app's sidebar is Damsko's AppShellSidebar, whose head holds the
 * mark, the search and the fold's button: the outline can't draw it empty,
 * so it draws the Sidebar AppShellSidebar is made of, inset as that one
 * is. That the two stand alike (and fold alike) is checked against the
 * app itself (e2e/outline.e2e.ts).
 */
export const Outline = () => (
  <SidebarProvider {...frameSidebar}>
    <Sidebar variant="inset">{null}</Sidebar>
    <AppShellCard>{null}</AppShellCard>
  </SidebarProvider>
);
