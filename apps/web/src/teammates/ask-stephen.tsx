import { stephen } from "@grasp-os/souls/design";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Composer } from "../chat/composer/composer.tsx";
import { unavailableText } from "../chat/composer/models-unavailable.tsx";
import { useBoxDraft } from "../chat/composer/use-ask.ts";
import { reading } from "../chat/reading.stylex.ts";
import { useNewChat } from "../chat/use-new-chat.ts";
import { SoulFigure } from "../souls/soul-figure.tsx";

// Stephen over the box to ask him in, which stands before him: he looks out
// from behind it, not out of a circle, as the others do. What is typed there opens
// a chat with him, and a press on him his own page. The box is in the middle of
// the screen, whatever is under it.

/** The room from the page's tabs to the box: that puts its middle at the screen's, a little higher on a phone. */
const OVER = {
  default: "max(13rem, 50dvh - 6rem)",
  [media.maxSm]: "max(11rem, 41dvh - 6rem)",
};
/** How large he stands in it, his head well under that line. */
const SIDE = {
  default: "max(19.5rem, 75dvh - 14.25rem)",
  [media.maxSm]: "max(16.5rem, 61.5dvh - 12.75rem)",
};
/** As much of the room is his, to press on. */
const HIS = "(var(--side) * 2 / 3)";
/** So much of his square is over the middle of the box. */
const SHOWS = 0.77;

const styles = stylex.create({
  stage: {
    "--over": OVER,
    "--side": SIDE,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    flexGrow: 1,
  },
  behind: {
    position: "relative",
    flexShrink: 0,
    display: "block",
    width: "min(100%, var(--side) * 0.8)",
    height: `calc(${HIS})`,
    marginBlockStart: `calc(var(--over) - ${HIS})`,
    borderRadius: radius.xl,
  },
  // Gone before the box's lower edge, where that is see-through.
  shows: {
    position: "absolute",
    insetInlineStart: "50%",
    insetBlockEnd: "-1.75rem",
    width: "calc(var(--side) * 1.4)",
    height: `calc(var(--side) * ${SHOWS + 0.07})`,
    translate: "-50% 0",
    overflow: "hidden",
    maskImage:
      "linear-gradient(#000 calc(100% - 1.75rem), transparent calc(100% - 0.25rem))",
    pointerEvents: "none",
  },
  figure: {
    position: "absolute",
    insetBlockStart: "calc(var(--side) * 0.07)",
    insetInlineStart: "calc(var(--side) * 0.2)",
    width: "var(--side)",
    height: "var(--side)",
  },
  // The one of a talk, as wide as it is there: on a phone 12px from the sides.
  box: {
    position: "relative",
    flexShrink: 0,
    width: {
      default: "100%",
      [media.maxSm]: `calc(100vw - 2 * ${space["3"]})`,
    },
    maxWidth: `calc(${reading.width} - 4 * ${space["4"]})`,
  },
  whole: { maxWidth: "none" },
  under: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    width: "100%",
    paddingBlockStart: { default: "4rem", [media.maxSm]: "3rem" },
  },
});

/** Stephen and his box, with `children` under it. */
export const AskStephen = ({ children }: { children: ReactNode }) => {
  const { t } = useLingui();
  const { composer, modelsUnavailable, retry } = useNewChat("stephen");
  const draft = useBoxDraft(composer);
  const unavailable = unavailableText(modelsUnavailable);
  return (
    <div {...stylex.props(styles.stage)}>
      <Link
        aria-label={t`Stephen, your Chief of Staff`}
        search={{ with: "stephen" }}
        to="/"
        {...stylex.props(styles.behind, focusRing)}
      >
        <span {...stylex.props(styles.shows)}>
          <span {...stylex.props(styles.figure)}>
            <SoulFigure design={stephen} size="fill" />
          </span>
        </span>
      </Link>
      <div {...stylex.props(styles.box)}>
        <Composer
          onRetry={retry}
          personalUnavailable={modelsUnavailable?.why === "personal"}
          placeholder={t`What can I do for you?`}
          style={styles.whole}
          {...(unavailable === undefined ? {} : { unavailable })}
          {...draft}
        />
      </div>
      <div {...stylex.props(styles.under)}>{children}</div>
    </div>
  );
};
