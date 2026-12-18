import { Button } from "@grasp-os/ui/components/button";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InfoIcon, TriangleAlertIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { OfferedFix } from "./fix-button.tsx";

// What an App's frame is doing, said in a bar beside it. It says what is
// true now: a spinner turns only while something is at work (the draft's
// newest change being built, or the App's chat on a fix asked of it), and a
// problem nobody is known to work on stands still, with the way to have it
// fixed.

/**
 * A narrow workspace bar, where the preview's controls give way too
 * (preview-controls.tsx); never a frame's own bar, which is no container.
 */
const NARROW_BAR = "@container bar (width < 42rem)";

const styles = stylex.create({
  // The room the bar has free and no more: none of its own to start
  // from (`flexBasis`), so it takes nothing from what stands beside it
  // as it comes and goes; up against the bar's end, its words cut short
  // where the room runs out.
  status: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    alignItems: "center",
    justifyContent: "safe flex-end",
    gap: space[2],
    minWidth: 0,
  },
  // Its mark's own room, which the name gives up before the two overlap.
  marked: { minWidth: size.iconSm },
  mark: { display: "flex", flexShrink: 0, [iconVars.size]: size.iconSm },
  // A status to act on gives way with its words, down to its mark.
  act: { flexShrink: 1, minWidth: size.controlXs },
  // Where the workspace's bar is narrow (item-shell.tsx), the status's
  // words give way to its mark, said to a screen reader still.
  words: {
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    position: { default: "static", [NARROW_BAR]: "absolute" },
    width: { default: "auto", [NARROW_BAR]: size.hairline },
    height: { default: "auto", [NARROW_BAR]: size.hairline },
    clipPath: { default: "none", [NARROW_BAR]: "inset(50%)" },
  },
});

/**
 * What there is to say of a frame besides the page it shows: its App ran
 * into a `problem`; its preview shows the last version that works, the
 * newest doesn't (`fallback`), or an earlier one while the newest is being
 * built (`behind`); a new version waits for its unsaved edits (`updated`);
 * or its preview started afresh by itself, having taken what one frame
 * takes (`started-again`).
 */
export type FrameStatus =
  | "problem"
  | "fallback"
  | "behind"
  | "updated"
  | "started-again";

/**
 * The App's own chat, for who builds the App: whether its agent is on a
 * fix asked of it now (`repairing`), never merely answering, or waits for
 * the person (`waiting`), each only as core says it now, and Fix with
 * Grasp, which asks it.
 */
export interface FrameRepair extends OfferedFix {
  /** Whether the frame shows the live App, not the draft. */
  live: boolean;
  repairing: boolean;
  waiting: boolean;
  onOpenChat: () => void;
}

/** A status as it stands: its words, its mark, and what a click of it does. */
interface Said {
  words: string;
  /** The mark: `null` for a spinner, as something is at work. */
  icon: IconData | null;
  handleAct?: () => void;
  unavailable?: string | undefined;
}

const useSaid = (
  status: FrameStatus | undefined,
  repair: FrameRepair | undefined
): Said | undefined => {
  const { t } = useLingui();
  const wrong = status === "problem" || status === "fallback";
  if (status === "behind") {
    // The page shown is the last that built: the newest comes in place.
    return { words: t`Your changes are coming…`, icon: null };
  }
  if (repair?.repairing === true && wrong) {
    return {
      words: t`Fixing a problem…`,
      icon: null,
      handleAct: repair.onOpenChat,
    };
  }
  if (repair?.waiting === true) {
    return {
      words: t`Waiting for you`,
      icon: InfoIcon,
      handleAct: repair.onOpenChat,
    };
  }
  if (wrong && repair !== undefined) {
    const problem = repair.live
      ? t`App has a problem · Fix`
      : t`Draft has a problem · Fix`;
    return {
      words:
        status === "fallback" ? t`Showing last working version · Fix` : problem,
      icon: TriangleAlertIcon,
      handleAct: repair.onFix,
      unavailable: repair.unavailable,
    };
  }
  if (wrong) {
    return {
      words:
        status === "fallback"
          ? t`Showing last working version`
          : t`Draft has a problem`,
      icon: TriangleAlertIcon,
    };
  }
  if (status === "updated") {
    // Only a page holding unsaved edits shows this: one with nothing
    // to lose switches at once.
    return {
      words: t`A new version is ready: it opens once your changes are saved.`,
      icon: InfoIcon,
    };
  }
  if (status === "started-again") {
    // Why the preview reloaded by itself, until the next change comes.
    return {
      words: t`The preview started again to stay fast after many changes.`,
      icon: InfoIcon,
    };
  }
  return undefined;
};

/**
 * What a frame is doing (`status`), in a bar beside the page, never over
 * it: a mark and a few words, and, with the App's chat (`repair`), what
 * that does about it, which a click leads to. Always there, empty while
 * there is nothing to say, so a screen reader hears each change; it takes
 * only room the bar has free, so nothing moves as it comes and goes.
 */
export const FrameStatusLine = ({
  status,
  repair,
}: {
  status: FrameStatus | undefined;
  repair?: FrameRepair | undefined;
}) => {
  const said = useSaid(status, repair);
  const mark =
    said === undefined ? null : (
      <span {...stylex.props(styles.mark)}>
        {said.icon === null ? <Spinner /> : <Icon icon={said.icon} />}
      </span>
    );
  const words =
    said === undefined ? null : (
      <span {...stylex.props(styles.words)}>
        <Text as="span" size="xs" color="muted">
          {said.words}
        </Text>
      </span>
    );
  return (
    <output
      {...stylex.props(styles.status, said !== undefined && styles.marked)}
    >
      {said?.handleAct === undefined ? (
        <>
          {mark}
          {words}
        </>
      ) : (
        <Button
          disabled={said.unavailable !== undefined}
          focusableWhenDisabled={said.unavailable !== undefined}
          onClick={said.handleAct}
          size="xs"
          style={styles.act}
          tooltip={said.unavailable}
          variant="ghost"
        >
          {mark}
          {words}
        </Button>
      )}
    </output>
  );
};
