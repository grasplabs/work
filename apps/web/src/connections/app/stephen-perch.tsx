import { Button } from "@grasp-os/ui/components/button";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { StarterTip } from "../../chat/starter-tip.tsx";
import { wordsOf } from "../../voice/timing.ts";
import { perform } from "./stephen-performance.ts";

const highlighted = `color-mix(in oklch, ${colors.pine} 9%, ${colors.muted})`;

const styles = stylex.create({
  perch: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    boxSizing: "border-box",
    height: "44px",
    marginBlockStart: "22px",
    marginInlineEnd: "28px",
    paddingBlockStart: "6px",
    paddingBlockEnd: 0,
    paddingInlineStart: 0,
    paddingInlineEnd: "53px",
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    fontFamily: font.sans,
  },
  interactive: { cursor: "pointer" },
  canvas: {
    position: "absolute",
    insetInlineEnd: 0,
    insetBlockEnd: 0,
    width: "112px",
    height: "68px",
  },
  speech: {
    position: "relative",
    minWidth: 0,
    paddingInline: space["3"],
    paddingBlock: space["1"],
    // The bubble and its overlapping tail share one color through the transition.
    backgroundColor: "currentColor",
    color: {
      default: colors.muted,
      [stylex.when.ancestor(":hover")]: highlighted,
      [stylex.when.ancestor(":focus-visible")]: highlighted,
    },
    transitionProperty: "color, opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    borderRadius: radius.xl,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  tail: {
    position: "absolute",
    insetInlineEnd: "-4px",
    insetBlockEnd: 0,
  },
  line: {
    color: colors.bodyForeground,
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  word: {
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  waiting: { opacity: 0 },
});

// Don't acquire the shared renderer when the illustration would be hidden.
const hidePerch = "(width < 40rem), (height < 32rem), (forced-colors: active)";
const watchPerch = (changed: () => void) => {
  const query = window.matchMedia(hidePerch);
  query.addEventListener("change", changed);
  return () => {
    query.removeEventListener("change", changed);
  };
};

interface PerchProps {
  command: string;
  connector: string;
  reason: string | undefined;
  onTry: (() => void) | undefined;
}

const Perch = ({ command, connector, reason, onTry }: PerchProps) => {
  const { t } = useLingui();
  const interactive = onTry !== undefined;
  const prompt = interactive
    ? t`Hey! Want to try ${command}? Click me.`
    : t`Connect ${connector} to use this skill.`;
  const words = wordsOf(prompt);
  const [spoken, setSpoken] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  useLayoutEffect(() => {
    if (!canvas.current) {
      return nothing;
    }
    return perform(
      canvas.current,
      interactive ? button.current : null,
      still,
      words.length,
      setSpoken
    );
  }, [interactive, still, words.length]);
  const content = (
    <>
      <span
        aria-hidden={interactive}
        {...stylex.props(
          styles.speech,
          !still && spoken === 0 && styles.waiting
        )}
      >
        <span {...stylex.props(styles.line)}>
          {words.map(({ word, start }, index) => (
            <span
              key={start}
              {...stylex.props(
                styles.word,
                !still && index >= spoken && styles.waiting
              )}
            >
              {word}
            </span>
          ))}
        </span>
        <svg
          aria-hidden="true"
          width="12"
          height="14"
          viewBox="0 0 12 14"
          fill="currentColor"
          {...stylex.props(styles.tail)}
        >
          <path d="M0 0H8C8 6.4 8.3 10.1 11.6 13.2C11.9 13.5 11.7 14 11.2 14C6.5 13.9 2.4 12.2 0 9Z" />
        </svg>
      </span>
      <canvas
        aria-hidden="true"
        ref={canvas}
        width={224}
        height={136}
        {...stylex.props(styles.canvas)}
      />
    </>
  );
  return interactive ? (
    <StarterTip reason={reason}>
      <button
        ref={button}
        type="button"
        aria-label={prompt}
        onClick={onTry}
        {...stylex.props(
          stylex.defaultMarker(),
          styles.perch,
          styles.interactive,
          focusRing
        )}
      >
        {content}
      </button>
    </StarterTip>
  ) : (
    <span {...stylex.props(styles.perch)}>{content}</span>
  );
};

export const StephenPerch = (props: PerchProps) => {
  const hidden = useSyncExternalStore(
    watchPerch,
    () => window.matchMedia(hidePerch).matches,
    () => true
  );
  if (!hidden) {
    return <Perch {...props} />;
  }
  return props.onTry === undefined ? null : (
    <Button
      size="sm"
      variant="ghost"
      onClick={props.onTry}
      disabled={props.reason !== undefined}
      focusableWhenDisabled
      tooltip={props.reason}
    >
      <Trans>Try in chat</Trans>
    </Button>
  );
};
