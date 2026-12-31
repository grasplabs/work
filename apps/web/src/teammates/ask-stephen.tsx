import { stephen } from "@grasp-os/souls/design";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { Composer } from "../chat/composer/composer.tsx";
import { unavailableText } from "../chat/composer/models-unavailable.tsx";
import { useBoxDraft } from "../chat/composer/use-ask.ts";
import { reading } from "../chat/reading.stylex.ts";
import { useNewChat } from "../chat/use-new-chat.ts";
import { SoulFigure } from "../souls/soul-figure.tsx";
import { look } from "./look-styles.ts";
import { RoundHead } from "./ready-line.tsx";
import type { useReady } from "./ready.ts";

// Stephen over the box to ask him in, which stands before him: he looks out
// from behind it, not out of a circle, as the others do. What is typed there opens
// a chat with him, and a press on him his own page. The box is in the middle of
// the screen, whatever is under it. While somebody is in it, that is a few
// ready-made Souls, for who came for something one of them does already.

/** So many of them. */
const FEW = 4;

/** The room from the page's own line to the box: that puts its middle at the screen's, a little higher on a phone. */
const OVER = {
  default: "max(13rem, 50dvh - 9.5rem)",
  [media.maxSm]: "max(11rem, 41dvh - 8.5rem)",
};
/** How large he stands in it: his head just under that line, and with more room round him on a phone. */
const SIDE = {
  default: "calc(var(--over) * 1.5)",
  [media.maxSm]: "calc(var(--over) * 1.5)",
};
/** So much of his square is over the middle of the box. */
const SHOWS = 0.77;

const fades = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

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
    height: "var(--over)",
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
  ready: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "45rem",
    marginBlockStart: "-1.75rem",
    marginInline: "auto",
    animationName: { default: fades, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  lead: {
    margin: 0,
    paddingBlockEnd: space["1"],
    paddingInline: { default: space["5"], [media.maxSm]: space["3"] },
  },
  one: {
    display: "flex",
    alignItems: "center",
    gap: { default: space["4"], [media.maxSm]: space["3"] },
    minHeight: { default: "4rem", [media.maxSm]: "3.25rem" },
    paddingInline: { default: space["5"], [media.maxSm]: space["3"] },
    borderRadius: radius.full,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    color: colors.foreground,
    fontSize: { default: "1rem", [media.maxSm]: font.textSm },
    lineHeight: 1.35,
    textDecorationLine: "none",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
  },
  who: {
    flexShrink: 0,
    marginInlineStart: "auto",
    color: colors.mutedForeground,
  },
});

export const AskStephen = ({
  ready,
  children,
}: {
  /** The ready-made Souls they can still take. */
  ready: ReturnType<typeof useReady>;
  /** What stands under the box. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const { composer, modelsUnavailable, retry } = useNewChat("stephen");
  const draft = useBoxDraft(composer);
  const unavailable = unavailableText(modelsUnavailable);
  /** Somebody is in the box, or in what stands under it for that. */
  const [asking, setAsking] = useState(false);
  const offers = asking ? ready.slice(0, FEW) : [];
  return (
    <div
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) {
          setAsking(false);
        }
      }}
      {...stylex.props(styles.stage)}
    >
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
      <div
        onFocus={() => {
          setAsking(true);
        }}
        {...stylex.props(styles.box)}
      >
        <Composer
          onRetry={retry}
          personalUnavailable={modelsUnavailable?.why === "personal"}
          placeholder={t`What can I do for you?`}
          style={styles.whole}
          {...(unavailable === undefined ? {} : { unavailable })}
          {...draft}
        />
      </div>
      <div {...stylex.props(styles.under)}>
        {offers.length === 0 ? (
          children
        ) : (
          <div
            // A press here leaves them in the box until it has led somewhere:
            // else this would be gone from under it.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            role="presentation"
            {...stylex.props(styles.ready)}
          >
            <p {...stylex.props(look.small, look.muted, styles.lead)}>
              {t`Or take one that is ready to start`}
            </p>
            <ul
              // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
              role="list"
              {...stylex.props(look.list)}
            >
              {offers.map(({ id, name, about, look: looks }) => (
                <li key={id}>
                  <Link
                    search={{ view: "new", ready: id }}
                    to="/teammates"
                    {...stylex.props(styles.one, focusRing)}
                  >
                    <RoundHead look={looks} />
                    <span>{about}</span>
                    <span {...stylex.props(look.small, styles.who)}>
                      {name}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
