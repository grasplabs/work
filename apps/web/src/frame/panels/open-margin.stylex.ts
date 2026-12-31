// The docked panels' open margin (panels.tsx `docked`): no card of their own beside the page, their
// words on the window's ground, the gutter's engraved seam their only edge.
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * Layout values the panels share with the chat's foot (chat-body.tsx `footer`,
 * over-log.tsx `groundToBox`):
 * - `room`: how far the box stands in from the sides and foot (the page's room
 *   everywhere, `space-4` on a phone, and docked the open margin past the seam).
 * - `ground`: the surface behind the thread, defaulting to the page card's
 *   ground (`colors.sidebarCard`) and overridden when docked (`colors.sidebar`)
 *   or floating (`colors.popover`).
 */
export const panelFoot = stylex.defineVars({
  room: {
    default: "var(--damsko-app-shell-page-inline)",
    "@media (width < 40rem)": "var(--damsko-space-4)",
  },
  ground: colors.sidebarCard,
});

/** The gutter that resizes the panels: its seam and grip light up while it is hovered, held or focused. */
export const gutterMarker = stylex.defineMarker();
