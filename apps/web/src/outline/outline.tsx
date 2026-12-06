import { AppShellCard } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Sidebar, SidebarProvider } from "@grasp-os/ui/components/sidebar";

/**
 * Where the person's sidebar choices are kept in this browser: whether it
 * is folded, and which of its groups (SidebarCollapsible) are. The app's
 * frame keeps them (frame/app-frame.tsx), and the outline shows the fold
 * before the page's code runs (index.html's head, `sidebarStateScript`).
 */
export const sidebarKey = "grasp.sidebar";

/**
 * The app's frame with nothing in it, as Damsko's parts draw it: the
 * sidebar's ground beside the page's card, the card alone on a narrow
 * window. The build draws it into index.html (outline.server.tsx), where
 * it stands until the app has drawn its own; no words, nothing of anyone's.
 */
export const Outline = () => (
  <SidebarProvider storageKey={sidebarKey}>
    <Sidebar variant="inset">{null}</Sidebar>
    <AppShellCard>{null}</AppShellCard>
  </SidebarProvider>
);
