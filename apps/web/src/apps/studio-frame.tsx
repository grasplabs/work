import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, PencilIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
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
import { ownCard } from "../frame/own-card.stylex.ts";

// An App's workspace as a studio (app-workspace.tsx), on the window's
// ground as Bolt's is: the page draws the frame's card itself
// (frame/own-card.stylex.ts), so its bar stands on the ground beside the
// sidebar, with no card or line round it, and the card is the stage under
// it, the App on it: one card, exactly where every other page's stands,
// its corners, edge and ground. "View app" folds the bar away and the card
// rises to the card's whole height, the App alone as its people use it,
// with "Edit app" floating over its corner to bring the bar back.
//
// One tree throughout: the bar's row folds in place, so the App's frame on
// the card never starts again. Between the two the row opens from nothing
// to its height as the card's top glides down, in the time of a panel
// opening (`motionVars.open`), and folds faster than it came
// (`motionVars.leave`); the card itself never fades, only the bar's
// strip comes in, from a little above where it stands. An App opened from
// another page arrives the same way: its card stands where that page's
// was, the whole height, with no fade between them (navigation.ts), and
// glides down as the bar opens over it. Under reduced motion all of it is
// instant (`motionVars` is 0s there): nothing slides or grows. Under lg,
// where the frame's page is the window's whole width, so is the stage, as
// every page's is.

/** "Edit app" lifted in from where the bar was, the time of a popup opening. */
const arrive = stylex.keyframes({
  from: {
    opacity: 0,
    transform: `translateY(calc(-1 * ${space[1]}))`,
  },
});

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
    animationName: unfold,
    animationDuration: motionVars.open,
    animationTimingFunction: duration.easeDrawer,
  },
  barRowFolded: {
    gridTemplateRows: "0fr",
    transitionDuration: motionVars.leave,
  },
  // What the row shows of the bar while it opens or folds: the strip,
  // which comes in as the row opens and goes as it folds.
  barClip: {
    minHeight: 0,
    overflow: "clip",
    transitionProperty: "opacity, transform",
    transitionDuration: motionVars.open,
    transitionTimingFunction: duration.easeDrawer,
    animationName: emerge,
    animationDuration: motionVars.open,
    animationTimingFunction: duration.easeDrawer,
  },
  barClipFolded: {
    opacity: 0,
    transform: `translateY(calc(-1.5 * ${space[1]}))`,
    transitionDuration: motionVars.leave,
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
  // "Edit app", floating over the App's corner where the bar's actions
  // stood: the one pill itself, lifted, with no tray round it, so its
  // hover fills the very shape that floats.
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
    borderRadius: radius.full,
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
      <Button onClick={onEdit} ref={button} size="sm" variant="outline">
        <Icon icon={PencilIcon} />
        {t`Edit app`}
      </Button>
    </div>
  );
};

/**
 * The App's workspace as a studio: its bar (`bar`) on the window's ground
 * while `editing`, then the stage (`children`), the frame's one card,
 * which takes the card's whole height otherwise, with "Edit app"
 * (`onEdit`) over it.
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
  <div data-own-card="" {...stylex.props(styles.page)}>
    <ItemShell
      bar={
        <div
          data-slot="studio-bar"
          inert={!editing}
          {...stylex.props(styles.barRow, !editing && styles.barRowFolded)}
        >
          <div
            {...stylex.props(styles.barClip, !editing && styles.barClipFolded)}
          >
            {bar}
          </div>
        </div>
      }
    >
      <div
        data-slot="studio-stage"
        data-editing={editing || undefined}
        {...stylex.props(styles.stage)}
      >
        {children}
      </div>
      {editing || onEdit === undefined ? null : (
        <EditApp name={name} onEdit={onEdit} />
      )}
    </ItemShell>
  </div>
);
