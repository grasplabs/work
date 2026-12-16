import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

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

const styles = stylex.create({
  perch: {
    position: "relative",
    display: "flex",
    alignItems: "end",
    justifyContent: "end",
    minHeight: "56px",
    minWidth: 0,
    paddingInlineEnd: "86px",
    pointerEvents: "none",
    zIndex: 1,
  },
  canvas: {
    position: "absolute",
    insetInlineEnd: `calc(-1 * ${space["6"]})`,
    insetBlockEnd: "-6px",
    width: "148px",
    height: "150px",
  },
  speech: {
    opacity: { default: 0, [media.reducedMotion]: 1 },
    transitionProperty: "opacity",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
    marginBlockEnd: space["3"],
    paddingInline: space["3"],
    paddingBlock: space["1"],
    backgroundColor: colors.muted,
    borderRadius: radius.xl,
    border: `${size.hairline} solid ${colors.border}`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
  },
  visible: { opacity: 1 },
});

const resting = orbMotion(0).step(0, true).frame;
const evergreen = rgbOf(orbColours[stephensPalette]);
const landing = 1.24;
const settled = 1.65;

// The canvas ends six pixels below the paper. Keep his feet on its edge
// through the squash, then let the stage sleep between blinks.
const paint = (
  ctx: CanvasRenderingContext2D,
  stamp: OrbStamp,
  t: number,
  blink: number
) => {
  const peek = ease(0, 0.34, t);
  const pull = ease(0.45, 0.86, t);
  const hop = clamp((t - 0.86) / (landing - 0.86));
  const arc = 4 * hop * (1 - hop);
  const land = ease(landing, 1.32, t) - ease(1.32, 1.49, t);
  const rebound = ease(1.32, 1.49, t) - ease(1.49, settled, t);
  const stretch =
    1 +
    0.12 * Math.sin(Math.PI * pull) +
    0.07 * arc -
    0.16 * land +
    0.04 * rebound;
  const x = 172 - 27 * peek - 19 * pull - 50 * ease(0, 1, hop);
  const floor = 48 + 14 * peek + 68 * pull + 14 * hop - 34 * arc;
  const frame = {
    ...resting,
    blink,
    yaw: mix(-0.49, -0.07, ease(1.22, settled, t)),
    pitch: mix(0.31, 0.1, ease(1.36, settled, t)) + 0.12 * land,
  };
  const body = orbParts(pose(0, frame), frame, 0, evergreen);
  ctx.clearRect(0, 0, 148, 150);
  ctx.save();
  ctx.translate(x, 144);
  ctx.scale(1, 0.17);
  const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 25);
  shadow.addColorStop(0, "rgba(0, 0, 0, 0.24)");
  shadow.addColorStop(1, "transparent");
  ctx.globalAlpha = ease(105, 144, floor);
  ctx.fillStyle = shadow;
  ctx.fillRect(-25, -25, 50, 50);
  ctx.restore();

  ctx.save();
  ctx.translate(x, floor - 22 * stretch);
  ctx.rotate(-0.29 * (peek - pull) + 0.14 * arc);
  ctx.scale(1 / Math.sqrt(stretch), stretch);
  // Inset the sample to avoid interpolating an earlier stamp at its edges.
  ctx.beginPath();
  ctx.rect(-32, -32, 64, 64);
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

const Perch = ({ connector }: { connector: string }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  const [landed, setLanded] = useState(false);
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
    let arrived = false;
    const step = (now: number) => {
      const t = (now - start) / 1000;
      const progress = blinkAt === 0 ? 1 : clamp((now - blinkAt) / 190);
      paint(
        ctx,
        stamp,
        Math.min(t, settled),
        Math.sin(Math.PI * progress) ** 2
      );
      if (!arrived && t >= landing) {
        arrived = true;
        setLanded(true);
      }
      if (t < settled || progress < 1) {
        frame = requestAnimationFrame(step);
      } else {
        timer = window.setTimeout(() => {
          blinkAt = performance.now();
          frame = requestAnimationFrame(step);
        }, 4200);
      }
    };
    if (still) {
      paint(ctx, stamp, settled, 0);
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
    <div aria-hidden="true" {...stylex.props(styles.perch)}>
      <span {...stylex.props(styles.speech, landed && styles.visible)}>
        <Trans>My little cheat sheet for {connector}.</Trans>
      </span>
      <canvas
        ref={canvas}
        width={296}
        height={300}
        {...stylex.props(styles.canvas)}
      />
    </div>
  );
};

export const StephenPerch = ({ connector }: { connector: string }) => {
  const hidden = useSyncExternalStore(
    watchPerch,
    () => window.matchMedia(hidePerch).matches,
    () => true
  );
  return hidden ? null : <Perch connector={connector} />;
};
