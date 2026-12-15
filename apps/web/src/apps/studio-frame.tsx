import {
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { ItemShell } from "../frame/item-shell.tsx";
import { ownCard } from "../frame/own-card.stylex.ts";

// An App's workspace as a studio (app-workspace.tsx), on the window's
// ground as Bolt's is: the page draws the frame's card itself
// (frame/own-card.stylex.ts), so its bar stands on the ground beside the
// sidebar, with no card or line round it, and the card is the stage under
// it, the App on it: one card, exactly where every other page's stands,
// its corners, edge and ground. The App as its people use it is the bar's
// Preview (studio-views.tsx): the studio never folds away.
//
// An App opened from another page arrives with its card where that page's
// was, the whole height, with no fade between them (navigation.ts), and the
// card's top glides down as the bar's row opens from nothing to its height
// over it, in the time of a panel opening (`motionVars.open`); the card
// itself never fades, only the bar's strip comes in, from a little above
// where it stands. Under reduced motion it is instant (`motionVars` is 0s
// there): nothing slides or grows. Under lg, where the frame's page is the
// window's whole width, so is the stage, as every page's is.

/** The bar's row opening from nothing as the studio comes. */
const unfold = stylex.keyframes({ from: { gridTemplateRows: "0fr" } });

/** The bar's strip coming in from a little above where it stands. */
const emerge = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(calc(-1.5 * ${space[1]}))` },
});

const styles = stylex.create({
  // The page, marked as one that draws the frame's card itself.
  page: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // The bar's row, opening from nothing as the studio comes. The row's
  // height eases, never the bar's own: what the bar lays out stays as it is.
  barRow: {
    display: "grid",
    flexShrink: 0,
    gridTemplateRows: "1fr",
    animationName: unfold,
    animationDuration: motionVars.open,
    animationTimingFunction: duration.easeDrawer,
  },
  // What the row shows of the bar while it opens: the strip, which comes
  // in as the row opens.
  barClip: {
    minHeight: 0,
    overflow: "clip",
    animationName: emerge,
    animationDuration: motionVars.open,
    animationTimingFunction: duration.easeDrawer,
  },
  // The stage: the frame's card, as the frame draws it (app-frame.tsx,
  // own-card.stylex.ts), with what the workspace shows on it. Its edge is
  // a border, inside its box, so nothing on it ever covers the line. In
  // forced colours the card's own edge stays (the system draws it), round
  // the bar and the stage, as on any page, so the stage draws none.
  stage: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    boxSizing: "border-box",
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    backgroundColor: ownCard.ground,
    borderWidth: {
      default: 0,
      [media.lg]: { default: size.hairline, [media.forcedColors]: 0 },
    },
    borderStyle: "solid",
    borderColor: ownCard.edge,
    borderRadius: { default: 0, [media.lg]: radius.md },
    cornerShape: radius.shape,
  },
});

/** The App's workspace as a studio: its bar (`bar`) on the window's ground, then the stage (`children`), the frame's one card. */
export const StudioShell = ({
  bar,
  children,
}: {
  bar: ReactNode;
  children: ReactNode;
}) => (
  <div data-own-card="" {...stylex.props(styles.page)}>
    <ItemShell
      bar={
        <div {...stylex.props(styles.barRow)}>
          <div {...stylex.props(styles.barClip)}>{bar}</div>
        </div>
      }
    >
      <div {...stylex.props(styles.stage)}>{children}</div>
    </ItemShell>
  </div>
);
