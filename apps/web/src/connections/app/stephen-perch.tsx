import { Button } from "@grasp-os/ui/components/button";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { wordsOf } from "../../voice/timing.ts";
import { perform } from "./stephen-performance.ts";

// An opaque fill lets the tail cover the hairline where it joins the bubble.
const highlighted = `color-mix(in oklch, ${colors.pine} 9%, ${colors.muted})`;

const styles = stylex.create({
  perch: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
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
    cursor: "pointer",
    fontFamily: font.sans,
  },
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
    backgroundColor: {
      default: colors.muted,
      [stylex.when.ancestor(":hover")]: highlighted,
      [stylex.when.ancestor(":focus-visible")]: highlighted,
    },
    transitionProperty: "background-color, opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    borderRadius: radius.xl,
    border: `${size.hairline} solid ${colors.border}`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
    // The two outer sides of the diamond continue the cloud's outline.
    "::after": {
      content: '""',
      position: "absolute",
      insetInlineEnd: "-5px",
      insetBlockStart: "50%",
      width: "8px",
      height: "8px",
      backgroundColor: "inherit",
      borderBlockStart: `${size.hairline} solid ${colors.border}`,
      borderInlineEnd: `${size.hairline} solid ${colors.border}`,
      transform: "translateY(-50%) rotate(45deg)",
    },
  },
  line: {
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
  onTry: () => void;
}

const Perch = ({ command, onTry }: PerchProps) => {
  const { t } = useLingui();
  const prompt = t`Hey! Want to try ${command}? Click me.`;
  const words = wordsOf(prompt);
  const [spoken, setSpoken] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  useLayoutEffect(() => {
    if (!canvas.current || !button.current) {
      return nothing;
    }
    return perform(
      canvas.current,
      button.current,
      still,
      words.length,
      setSpoken
    );
  }, [still, words.length]);
  return (
    <button
      ref={button}
      type="button"
      aria-label={prompt}
      onClick={onTry}
      {...stylex.props(stylex.defaultMarker(), styles.perch, focusRing)}
    >
      <span
        aria-hidden="true"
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
      </span>
      <canvas
        aria-hidden="true"
        ref={canvas}
        width={224}
        height={136}
        {...stylex.props(styles.canvas)}
      />
    </button>
  );
};

export const StephenPerch = (props: PerchProps) => {
  const hidden = useSyncExternalStore(
    watchPerch,
    () => window.matchMedia(hidePerch).matches,
    () => true
  );
  return hidden ? (
    <Button size="sm" variant="ghost" onClick={props.onTry}>
      <Trans>Try in chat</Trans>
    </Button>
  ) : (
    <Perch {...props} />
  );
};
