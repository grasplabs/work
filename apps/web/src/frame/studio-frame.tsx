import {
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { use } from "react";
import type { ReactNode } from "react";

import { ItemShell } from "./item-shell.tsx";
import { ownCard } from "./own-card.stylex.ts";
import { followHeight, TellStudioBarHeight } from "./studio-bar-height.ts";

// Apps and workflows use the same frame and bar. The feature supplies
// the views, actions and stage contents. With reduced motion the bar
// opens immediately and the stage remains visible throughout.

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
  // in as the row opens. Cut above and below alone: its first and last
  // controls stand on its edges, their shadows past them.
  barClip: {
    minHeight: 0,
    overflowX: "visible",
    overflowY: "clip",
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

/** A studio workspace: its bar (`bar`) on the window's ground, then the stage (`children`), the frame's one card. */
export const StudioShell = ({
  bar,
  children,
}: {
  bar: ReactNode;
  children: ReactNode;
}) => {
  const tellHeight = use(TellStudioBarHeight);
  // The bar itself, whole from the first frame, not the row opening round it.
  const followBar = (strip: HTMLDivElement | null) => {
    const stop = followHeight(strip, tellHeight);
    return () => {
      stop?.();
      tellHeight(null);
    };
  };
  return (
    <div data-own-card="" {...stylex.props(styles.page)}>
      <ItemShell
        bar={
          <div {...stylex.props(styles.barRow)}>
            <div {...stylex.props(styles.barClip)}>
              <div data-slot="studio-bar" ref={followBar}>
                {bar}
              </div>
            </div>
          </div>
        }
      >
        <div data-slot="studio-stage" {...stylex.props(styles.stage)}>
          {children}
        </div>
      </ItemShell>
    </div>
  );
};
