import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { colors, duration, font } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { namingSeedOf, namingShown } from "./chat-starts.ts";

// A new chat's title coming in, on the page Chat's start opened for it
// (chat-page.tsx), as T3 Code and Vercel's chat template name a thread:
// the page names the chat after the start of its first question (its
// seed), and core asks a small model for a better one in the background
// (core's chat-titles.ts), which the person's list brings a moment later.
// Rather than show the seed and then swap it, the bar says the title is
// being thought of, in Damsko's Shimmer, until the chat's name is no
// longer its seed; then the name is drawn in, wiped on from its start as
// ink settling, and handed to the bar's own title, renamed where it
// stands as any. Core's call may fail, or take its whole 20 seconds: past
// `namingWaitMs` the seed is drawn in all the same, and a title that
// comes after replaces it as any rename does. A chat opened any other way
// (reloaded, from the sidebar, started from the dock) shows its name as
// it stands. Under reduced motion the name just appears.

/** How long the bar waits for core's title before it shows the seed. */
const namingWaitMs = 12_000;

/**
 * How long the name is drawn in before the bar takes it: Damsko's ui time
 * (`duration.ui`, 250 ms), and a frame or two to land.
 */
const revealMs = 300;

/**
 * Where a new chat's title stands: still to come, being drawn in, or the
 * bar's own.
 */
export type TitleStage = "naming" | "revealing" | "named";

/** A new chat's title as its page shows it. */
export interface TitleShown {
  stage: TitleStage;
  /**
   * The seed the page opened with, while the person's list has no row of
   * the chat yet: what the chat is called until then.
   */
  seed: string | undefined;
}

/**
 * The stage of chat `chatId`'s title, whose name is `known` once core or
 * the person's list says it: `naming` only on the page Chat's start
 * opened for it (chat-starts.ts `openedStarting`), while its name is
 * still its seed and for no longer than `namingWaitMs`.
 */
export const useTitleStage = (
  chatId: string,
  known: string | undefined
): TitleShown => {
  const [title, setTitle] = useState<TitleShown>(() => {
    const seed = namingSeedOf(chatId);
    return { seed, stage: seed === undefined ? "named" : "naming" };
  });
  const { stage, seed } = title;
  // Named anew (core's title, a rename, a plan's name): drawn in now.
  if (stage === "naming" && known !== undefined && known !== seed) {
    setTitle({ seed, stage: "revealing" });
  }
  useEffect(() => {
    if (stage === "named") {
      // Shown once: opened again, the chat shows its name as it stands.
      namingShown(chatId);
      return () => {
        // The bar's own.
      };
    }
    const timer = setTimeout(
      () => {
        setTitle((now) => ({
          ...now,
          stage: now.stage === "naming" ? "revealing" : "named",
        }));
      },
      stage === "naming" ? namingWaitMs : revealMs
    );
    return () => {
      clearTimeout(timer);
    };
  }, [chatId, stage]);
  return title;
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
  // The bar's title, word for word: as Damsko's breadcrumb draws the page.
  slot: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.sidebarForeground,
  },
  // Wider than the name, its first part ink and its last none: moved from
  // its end to its start, the ink crosses the name with a soft edge.
  reveal: {
    maskImage: "linear-gradient(90deg, black 40%, transparent 60%)",
    maskSize: "250% 100%",
    maskRepeat: "no-repeat",
    animationName: inked,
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
      <span {...stylex.props(styles.slot)}>
        <Shimmer wrap={false}>{t`Naming the chat`}</Shimmer>
      </span>
    );
  }
  return (
    <span aria-current="page" {...stylex.props(styles.slot, styles.reveal)}>
      {name}
    </span>
  );
};
