import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { openedTitleOf, openedTitleShown } from "./chat-starts.ts";

// A new chat's title coming in, on the page Chat's start opened for it
// (chat-page.tsx), as T3 Code and Vercel's chat template name a thread:
// the page names the chat after the start of its first question (its
// seed), and core asks a small model for a better one in the background
// (core's chat-titles.ts), which the person's list brings a moment later.
// Rather than show the seed and then swap it, the head says the title is
// being thought of, in Damsko's Shimmer, until the chat's name is no
// longer its seed; then the name is drawn in, wiped on from its start as
// ink settling, and handed to the head's own title, renamed where it
// stands as any. Core's call may fail, or take its whole 20 seconds: past
// `namingWaitMs` the seed is drawn in all the same, and a title that
// comes after replaces it as any rename does. A chat opened any other way
// (reloaded, from the sidebar, started from the panel) shows its name as
// it stands. Under reduced motion the name just appears.

// Cap the loading indicator if naming fails. Only an actual title from
// core or a rename can replace the seed, even after this wait ends.
const namingWaitMs = 12_000;

/**
 * Where a new chat's title stands: still to come, being drawn in, or the
 * head's own.
 */
export type TitleStage = "naming" | "revealing" | "named";

/** A new chat's title as its page shows it. */
interface TitleState {
  stage: TitleStage;
  /** The seed the page opened with: a stand-in, never a name of its own. */
  seed: string | undefined;
}

/** A new chat's title as its page shows it, and the way to end its wait. */
export interface TitleShown {
  stage: TitleStage;
  /**
   * The chat's name: the newest of `names` that isn't its seed, else the
   * seed, while nothing has named it yet.
   */
  name: string | undefined;
  /** Ends the wait at once (Rename chosen): the head's own title now. */
  finish: () => void;
}

/**
 * The stage of chat `chatId`'s title, whose names are `names`, newest
 * first (a rename, core's read, the person's list): `naming` only on the
 * page Chat's start opened for it (chat-starts.ts `openedStarting`), where
 * core names the chat, while no name but its seed has come and for no
 * longer than `namingWaitMs`. A read can still say the seed after the
 * list has core's own name, so a name other than the seed wins wherever
 * it comes from, before the wait ends or after.
 */
export const useTitleStage = (
  chatId: string,
  names: readonly (string | undefined)[]
): TitleShown => {
  const [title, setTitle] = useState<TitleState>(() => {
    const opened = openedTitleOf(chatId);
    return {
      seed: opened?.seed,
      stage: opened?.coming === true ? "naming" : "named",
    };
  });
  const { stage, seed } = title;
  const fresh = names.find((name) => name !== undefined && name !== seed);
  // Named anew (core's title, a rename, a plan's name): drawn in now.
  if (stage === "naming" && fresh !== undefined) {
    setTitle({ seed, stage: "revealing" });
  }
  // Shown once, from the moment the page stands: opened again, even
  // before its name came, the chat shows its name as it stands.
  useEffect(() => {
    openedTitleShown(chatId);
  }, [chatId]);
  useEffect(() => {
    if (stage === "named") {
      return () => {
        // The head's own.
      };
    }
    const timer = setTimeout(
      () => {
        setTitle((now) => ({
          ...now,
          stage: now.stage === "naming" ? "revealing" : "named",
        }));
      },
      stage === "naming" ? namingWaitMs : durations.ui
    );
    return () => {
      clearTimeout(timer);
    };
  }, [stage]);
  return {
    stage,
    name: fresh ?? names.find((name) => name !== undefined) ?? seed,
    finish: () => {
      setTitle((now) =>
        now.stage === "named" ? now : { ...now, stage: "named" }
      );
    },
  };
};

// The name wiped on from its start: a soft edge crosses it as the ink
// comes sharp, as long as a panel opening.
const inked = stylex.keyframes({
  "0%": {
    maskPosition: "100% 0",
    filter: "blur(4px)",
    opacity: 0.4,
  },
  "100%": {
    maskPosition: "0 0",
    filter: "blur(0)",
    opacity: 1,
  },
});

const styles = stylex.create({
  // The head's title, word for word: one line, cut at its end.
  slot: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Wider than the name, its first part ink and its last none: moved from
  // its end to its start, the ink crosses the name with a soft edge (at
  // once under reduced motion, `motionVars.ui`).
  reveal: {
    maskImage: "linear-gradient(90deg, black 40%, transparent 60%)",
    maskSize: "250% 100%",
    maskRepeat: "no-repeat",
    animationName: { default: inked, [media.reducedMotion]: "none" },
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
});

/**
 * Where a new chat's title stands while it comes (`stage`): the Shimmer
 * while it is thought of, then `name` drawn in.
 */
export const ChatTitleComing = ({
  stage,
  name,
}: {
  stage: Exclude<TitleStage, "named">;
  name: string;
}) => {
  const { t } = useLingui();
  if (stage === "naming") {
    return (
      <>
        <span {...stylex.props(visuallyHidden)}>{name}</span>
        <span aria-hidden="true" {...stylex.props(styles.slot)}>
          <Shimmer wrap={false}>{t`Naming the chat`}</Shimmer>
        </span>
      </>
    );
  }
  return <span {...stylex.props(styles.slot, styles.reveal)}>{name}</span>;
};
