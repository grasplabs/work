import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, PencilIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { canvasBar } from "../frame/canvas-bar.stylex.ts";
import { ItemShell } from "../frame/item-shell.tsx";

// An App's workspace as a studio (app-workspace.tsx): while its builder
// edits it, the bar stands on the studio's own soft surface, with no line
// under it, and the App sits a little in from the surface's edges on a
// stage of its own, its corners round and a hairline round it. "View app"
// folds the bar away and lets the stage take the whole card, edge to edge,
// the App alone as its people use it, with "Edit app" floating over its
// corner to bring the studio back.
//
// One tree throughout: the bar folds and the stage grows in place, so the
// App's frame inside never starts again. Between the two the bar's row
// opens from nothing to its height as the stage settles in from the edges
// and rounds, in the time of a panel opening (`motionVars.open`), and
// folds faster than it came (`motionVars.leave`). Under reduced motion
// both are instant (`motionVars` is 0s there): nothing slides or grows.
// On a phone the stage keeps the whole width either way: a frame there
// would only take the App's room.

/** The App lifted in from where the bar was, the time of a popup opening. */
const arrive = stylex.keyframes({
  from: {
    opacity: 0,
    transform: `translateY(calc(-1 * ${space[1]}))`,
  },
});

const styles = stylex.create({
  // The studio's surface, under the bar and round the stage.
  surface: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: colors.muted,
  },
  // The bar's row: its whole height while editing, nothing while the App
  // is used (`folded`). The row's height eases, never the bar's own: what
  // the bar lays out stays as it is.
  barRow: {
    display: "grid",
    flexShrink: 0,
    gridTemplateRows: "1fr",
    transitionProperty: "grid-template-rows",
    transitionDuration: motionVars.open,
    transitionTimingFunction: duration.easeDrawer,
  },
  barRowFolded: {
    gridTemplateRows: "0fr",
    transitionDuration: motionVars.leave,
  },
  // What the row shows of the bar while it opens or folds.
  barClip: {
    minHeight: 0,
    overflow: "clip",
  },
  // Round the stage: the surface a little in from the card's edges, the
  // bar over it giving the room above.
  studio: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    boxSizing: "border-box",
    minHeight: 0,
    minWidth: 0,
    paddingInline: { default: space[2], [media.maxSm]: 0 },
    paddingBlockEnd: { default: space[2], [media.maxSm]: 0 },
    transitionProperty: "padding",
    transitionDuration: motionVars.open,
    transitionTimingFunction: duration.easeDrawer,
  },
  studioUsed: {
    paddingInline: 0,
    paddingBlockEnd: 0,
    transitionDuration: motionVars.leave,
  },
  // The stage: what the workspace shows, on the App's own ground, round
  // and with a hairline (a ring, never a border, so nothing in it moves as
  // it comes and goes) that reads the same in light and dark.
  stage: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    borderRadius: { default: radius.xl, [media.maxSm]: 0 },
    cornerShape: radius.shape,
    backgroundColor: colors.background,
    boxShadow: {
      default: `0 0 0 ${size.hairline} ${colors.border}`,
      [media.maxSm]: "none",
    },
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    transitionProperty: "border-radius, box-shadow",
    transitionDuration: motionVars.open,
    transitionTimingFunction: duration.easeDrawer,
  },
  stageUsed: {
    borderRadius: 0,
    boxShadow: `0 0 0 0 ${colors.border}`,
    outline: "none",
    transitionDuration: motionVars.leave,
  },
  // "Edit app", floating over the App's corner where the bar's actions
  // stood, as a canvas's own tools float (frame/canvas-bar.tsx).
  over: {
    position: "absolute",
    zIndex: 10,
    insetBlockStart: {
      default: canvasBar.top,
      [media.maxLg]: canvasBar.topNarrow,
    },
    // Clear of the chat's button, where the frame lays one at the card's end.
    insetInlineEnd: `calc(${space[4]} + ${appShellVars.barEndRoom})`,
    display: "flex",
    alignItems: "center",
    padding: space[1],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    outlineWidth: { default: null, [media.forcedColors]: 1 },
    outlineStyle: { default: null, [media.forcedColors]: "solid" },
    outlineColor: { default: null, [media.forcedColors]: "CanvasText" },
    animationName: arrive,
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
});

/** Whether the studio is out (editing) or folded away, and the ways between the two. */
export interface StudioMode {
  /** Whether the bar and the stage's frame show: the App is being edited. */
  editing: boolean;
  /** Folds the studio away, the App alone; none where it can't be. */
  handleView: (() => void) | undefined;
  /** Brings the studio back. */
  handleEdit: () => void;
  /** "View app", which keyboard focus comes back to as the studio does. */
  viewButton: RefObject<HTMLButtonElement | null>;
}

/**
 * Whether the studio is out: always, but where the App alone may show
 * (`offered`: the builders' preview, nothing else on the stage), after
 * "View app" until "Edit app". Coming back, keyboard focus goes to "View
 * app", where the person left from, as the button they pressed is gone.
 */
export const useStudioMode = (offered: boolean): StudioMode => {
  const [viewing, setViewing] = useState(false);
  // Another view, or a state that has to say what it is, takes the
  // studio back out: nothing may hide its bar.
  if (viewing && !offered) {
    setViewing(false);
  }
  const editing = !viewing;
  const viewButton = useRef<HTMLButtonElement>(null);
  const left = useRef(false);
  useEffect(() => {
    if (!editing) {
      left.current = true;
      return;
    }
    if (left.current) {
      left.current = false;
      viewButton.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  return {
    editing,
    handleView: offered
      ? () => {
          setViewing(true);
        }
      : undefined,
    handleEdit: () => {
      setViewing(false);
    },
    viewButton,
  };
};

/**
 * "Edit app" over the App while the studio is folded away, with the page's
 * heading for a screen reader (the folded bar's is out of reach). Keyboard
 * focus comes to it as it shows, as "View app", which was pressed, is gone.
 */
const EditApp = ({ name, onEdit }: { name: string; onEdit: () => void }) => {
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    button.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div {...stylex.props(styles.over)}>
      <h1 {...stylex.props(visuallyHidden)}>{name}</h1>
      <Button onClick={onEdit} ref={button} size="sm" variant="ghost">
        <Icon icon={PencilIcon} />
        {t`Edit app`}
      </Button>
    </div>
  );
};

/**
 * The App's workspace as a studio: its bar (`bar`) on the studio's
 * surface, then the stage (`children`), framed while `editing`, the whole
 * card otherwise, with "Edit app" (`onEdit`) over it.
 */
export const StudioShell = ({
  bar,
  name,
  editing = true,
  onEdit,
  children,
}: {
  bar: ReactNode;
  /** The App's name, the page's heading while the bar is folded. */
  name: string;
  editing?: boolean;
  onEdit?: () => void;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.surface)}>
    <ItemShell
      bar={
        <div
          data-slot="studio-bar"
          inert={!editing}
          {...stylex.props(styles.barRow, !editing && styles.barRowFolded)}
        >
          <div {...stylex.props(styles.barClip)}>{bar}</div>
        </div>
      }
    >
      <div {...stylex.props(styles.studio, !editing && styles.studioUsed)}>
        <div
          data-slot="studio-stage"
          data-editing={editing || undefined}
          {...stylex.props(styles.stage, !editing && styles.stageUsed)}
        >
          {children}
        </div>
      </div>
      {editing || onEdit === undefined ? null : (
        <EditApp name={name} onEdit={onEdit} />
      )}
    </ItemShell>
  </div>
);
