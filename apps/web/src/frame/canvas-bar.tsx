import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useSidebarAway, WayBack } from "./back-pill.tsx";
import { canvasBar } from "./canvas-bar.stylex.ts";
import type { LinkedCrumb } from "./crumb.tsx";
import { useOwnSidebarTrigger } from "./header-presence.tsx";

// A canvas runs to the top of the page's card, with no bar across it: what
// a bar would hold floats over its corners in two small groups, drawn as
// the canvas's own tools are (workflows/canvas/workflow-canvas.tsx). At its
// start, only where the sidebar doesn't already say it, the sidebar's own
// button and the way back; at its end the page's actions. A page beside the
// canvas (a workflow's Runs and Settings) keeps the two on a plain line
// over it, in the flow, so nothing lies over what it scrolls.

const styles = stylex.create({
  row: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: space["2"],
    boxSizing: "border-box",
    minWidth: 0,
    paddingBlockStart: {
      default: canvasBar.top,
      [media.maxLg]: canvasBar.topNarrow,
    },
    paddingInlineStart: space["4"],
    // Clear of the chat's button, where the frame lays one at the card's end.
    paddingInlineEnd: `calc(${space["4"]} + ${appShellVars.barEndRoom})`,
  },
  // Over the canvas, which keeps every press beside the groups.
  over: {
    position: "absolute",
    zIndex: 10,
    insetBlockStart: 0,
    insetInline: 0,
    pointerEvents: "none",
  },
  group: {
    display: "flex",
    alignItems: "center",
    columnGap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: canvasBar.height,
  },
  // A capsule round its round buttons, its ends concentric with theirs,
  // so a button's hover never stands as a pill in a squarer box.
  floating: {
    padding: space["1"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    outlineWidth: { default: null, [media.forcedColors]: 1 },
    outlineStyle: { default: null, [media.forcedColors]: "solid" },
    outlineColor: { default: null, [media.forcedColors]: "CanvasText" },
    pointerEvents: "auto",
  },
  // The page's name at the group's end, clear of its round corner.
  named: { paddingInlineEnd: space["3"] },
  end: { flexShrink: 0, marginInlineStart: "auto" },
  // The sidebar's button is larger under a finger, for its press alone: the
  // group stays as high as the canvas's own tools.
  trigger: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    width: size.sidebarIconButton,
    height: size.controlSm,
  },
});

/** The start of a canvas's page and its actions, floating over it, or on a line of their own over a page beside it. */
export const CanvasBar = ({
  name,
  title,
  back,
  inSidebar = false,
  floats = true,
  actions,
}: {
  /** The page's heading, for a screen reader. */
  name: string;
  /** The page's name after the way back, where nothing else shows it. */
  title?: string | undefined;
  back: LinkedCrumb;
  /** Whether the sidebar, while in sight, shows the page's own level: its way back and its name. */
  inSidebar?: boolean;
  /** Whether a canvas is under it, rather than a page that scrolls. */
  floats?: boolean;
  actions?: ReactNode;
}) => {
  useOwnSidebarTrigger();
  const away = useSidebarAway();
  const group = [styles.group, floats && styles.floating];
  return (
    // The shell's bar to whatever looks for one (frame/panels/shell.ts).
    <header
      data-slot="app-shell-header"
      {...stylex.props(styles.row, floats && styles.over)}
    >
      <h1 {...stylex.props(visuallyHidden)}>{name}</h1>
      {inSidebar && !away ? null : (
        <div
          data-slot="canvas-bar-start"
          {...stylex.props(group, title !== undefined && styles.named)}
        >
          {away ? (
            <span {...stylex.props(styles.trigger)}>
              <SidebarTrigger />
            </span>
          ) : null}
          <WayBack back={back} title={title} />
        </div>
      )}
      {actions === undefined ? null : (
        <div data-slot="canvas-bar-end" {...stylex.props(group, styles.end)}>
          {actions}
        </div>
      )}
    </header>
  );
};
