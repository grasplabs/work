import { Button } from "@grasp-os/ui/components/button";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import {
  clamp,
  ease,
  mix,
  orbMotion,
  orbParts,
  pose,
  rgbOf,
} from "../../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../../agents/orb/palette.ts";
import { createOrbStamp } from "../../agents/orb/stage.ts";
import type { OrbStamp } from "../../agents/orb/stage.ts";

const speak = stylex.keyframes({
  "0%, 65%": { opacity: 0 },
  "100%": { opacity: 1 },
});

const styles = stylex.create({
  perch: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    height: "44px",
    marginBlockStart: "22px",
    marginInlineEnd: "28px",
    paddingBlock: 0,
    paddingInlineStart: 0,
    paddingInlineEnd: "56px",
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    cursor: "pointer",
    fontFamily: font.sans,
  },
  canvas: {
    position: "absolute",
    insetInlineEnd: "-52px",
    insetBlockEnd: 0,
    width: "108px",
    height: "96px",
    pointerEvents: "none",
  },
  speech: {
    animationName: { default: speak, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    paddingInline: space["3"],
    paddingBlock: space["1"],
    backgroundColor: { default: colors.muted, ":hover": colors.accent },
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    borderRadius: radius.xl,
    border: `${size.hairline} solid ${colors.border}`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
  },
});

const resting = orbMotion(0).step(0, true).frame;
const evergreen = rgbOf(orbColours[stephensPalette]);

// The canvas ends on the border, 52px past the button. A landing at x=34
// puts the sphere in the centre of its 44px target.
const paint = (
  ctx: CanvasRenderingContext2D,
  stamp: OrbStamp,
  progress: number,
  blink: number
) => {
  const hop = clamp(progress / 0.65);
  const arc = 4 * hop * (1 - hop);
  const land = ease(0.65, 0.76, progress) - ease(0.76, 0.9, progress);
  const rebound = ease(0.76, 0.9, progress) - ease(0.9, 1, progress);
  const stretch = 1 + 0.1 * arc - 0.17 * land + 0.045 * rebound;
  const x = mix(122, 34, hop);
  const floor = mix(90, 96, hop) - 27 * arc;
  const glance = ease(0.32, 0.7, progress) - ease(0.78, 1, progress);
  const frame = {
    ...resting,
    blink,
    yaw: mix(-0.54, -0.08, ease(0.7, 1, progress)),
    pitch: 0.09 + 0.39 * glance,
  };
  const body = orbParts(pose(0, frame), frame, 0, evergreen);
  ctx.clearRect(0, 0, 108, 96);
  ctx.save();
  ctx.translate(x, floor - 22 * stretch);
  ctx.rotate(-0.28 * (1 - hop) + 0.24 * arc);
  ctx.scale(1 / Math.sqrt(stretch), stretch);
  // Keep the sphere's antialiased edge but leave the stage's floor shadow
  // outside the cut, in flight as well as on the paper.
  ctx.beginPath();
  ctx.arc(0, 0, 22.75, 0, 2 * Math.PI);
  ctx.clip();
  stamp.paint(body, 44, 132, ctx, -33, -33, 66, 66);
  ctx.restore();
};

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
  const prompt = t`Click me to try ${command} in chat.`;
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  useLayoutEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) {
      return nothing;
    }
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const stamp = createOrbStamp();
    let frame = 0;
    let timer = 0;
    const start = performance.now();
    let blinkAt = 0;
    const step = (now: number) => {
      const entrance = clamp((now - start) / durations.open);
      const blink = blinkAt === 0 ? 1 : clamp((now - blinkAt) / durations.mark);
      paint(ctx, stamp, entrance, Math.sin(Math.PI * blink) ** 2);
      if (entrance < 1 || blink < 1) {
        frame = requestAnimationFrame(step);
      } else {
        timer = window.setTimeout(() => {
          blinkAt = performance.now();
          frame = requestAnimationFrame(step);
        }, 4200);
      }
    };
    if (still) {
      paint(ctx, stamp, 1, 0);
    } else {
      frame = requestAnimationFrame(step);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      stamp.dispose();
    };
  }, [still]);
  return (
    <button
      type="button"
      title={prompt}
      onClick={onTry}
      {...stylex.props(styles.perch, focusRing)}
    >
      <span {...stylex.props(styles.speech)}>{prompt}</span>
      <canvas
        aria-hidden="true"
        ref={canvas}
        width={216}
        height={192}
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
