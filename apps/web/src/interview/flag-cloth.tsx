import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";

import type { Locale } from "../i18n.ts";
import { clothRoom, drawCloth } from "./cloth.ts";
import type { Cloth } from "./cloth.ts";
import { paintFlag } from "./flag-art.ts";

// A language's flag: flat and still at rest, real cloth in the wind while
// it `waves` (cloth.ts). The wind comes up and dies down by degrees, so it
// never starts or stops with a jerk; at rest nothing runs. Under reduced
// motion it stays still. Decoration: the language's name stands under it.

const styles = stylex.create({
  // As large as the flag at rest; the folds move in a little room round it.
  flag: {
    position: "relative",
    display: "block",
    width: { default: "84px", "@media (min-width: 40rem)": "108px" },
    aspectRatio: "3 / 2",
    pointerEvents: "none",
  },
  canvas: {
    position: "absolute",
    // `clothRoom` on every side (StyleX takes no number from there).
    insetInline: "-4%",
    insetBlock: "-16%",
    width: "108%",
    height: "132%",
    filter: `drop-shadow(0 0 0.5px ${colors.controlBorder}) drop-shadow(0 2px 4px ${colors.shadowColorSoft})`,
  },
});

/** Its corners, as a part of its height. */
const corner = 0.13;
/** How fast the wind comes up and dies down: what is left of the way after a second, as a power of e. */
const swell = 9;
const calm = 0.003;

/** The cloth as large as `canvas` shows it, with the flag on it; none where nothing can be drawn. */
const clothOf = (
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  locale: Locale
): Cloth | null => {
  const ratio = Math.min(window.devicePixelRatio, 2.5);
  const width = Math.round(
    (canvas.clientWidth / (1 + 2 * clothRoom.x)) * ratio
  );
  const height = Math.round(
    (canvas.clientHeight / (1 + 2 * clothRoom.y)) * ratio
  );
  const flat = document.createElement("canvas");
  flat.width = width;
  flat.height = height;
  const paper = flat.getContext("2d", { willReadFrequently: true });
  if (width === 0 || height === 0 || paper === null) {
    return null;
  }
  paintFlag(paper, locale, { width, height });
  canvas.width = width + 2 * Math.round(width * clothRoom.x);
  canvas.height = height + 2 * Math.round(height * clothRoom.y);
  return {
    picture: paper.getImageData(0, 0, width, height),
    drawn: context.createImageData(canvas.width, canvas.height),
    corner: height * corner,
  };
};

/** Draws the flag on `canvas` from now on; its `wind` turns the wind on or off. */
const fly = (
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  locale: Locale
) => {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let cloth: Cloth | null = null;
  let wanted = 0;
  // The wind follows `gust`, which follows what is wanted: its start and its end are both soft.
  let gust = 0;
  let strength = 0;
  let seconds = 0;
  let frame = 0;
  let last = 0;
  const draw = () => {
    if (cloth !== null) {
      drawCloth(cloth, { seconds, strength });
      context.putImageData(cloth.drawn, 0, 0);
    }
  };
  const step = (now: number) => {
    const passed = Math.min(now - last, 64) / 1000;
    last = now;
    const left = Math.exp(-swell * passed);
    gust = wanted + (gust - wanted) * left;
    strength = gust + (strength - gust) * left;
    seconds += passed;
    const over = wanted === 0 && strength < calm;
    if (over) {
      gust = 0;
      strength = 0;
    }
    draw();
    frame = over ? 0 : requestAnimationFrame(step);
  };
  const resized = new ResizeObserver(() => {
    cloth = clothOf(canvas, context, locale);
    draw();
  });
  resized.observe(canvas);
  return {
    wind: (on: boolean) => {
      wanted = on && !still.matches ? 1 : 0;
      if (frame === 0 && wanted === 1) {
        last = performance.now();
        frame = requestAnimationFrame(step);
      }
    },
    stop: () => {
      resized.disconnect();
      cancelAnimationFrame(frame);
    },
  };
};

export const FlagCloth = ({
  locale,
  waves,
}: {
  locale: Locale;
  waves: boolean;
}) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const flag = useRef<ReturnType<typeof fly> | null>(null);
  useEffect((): (() => void) | undefined => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (element === null || context === null || context === undefined) {
      return undefined;
    }
    const flown = fly(element, context, locale);
    flag.current = flown;
    return () => {
      flown.stop();
      flag.current = null;
    };
  }, [locale]);
  useEffect(() => {
    flag.current?.wind(waves);
  }, [waves]);
  return (
    <span aria-hidden="true" {...stylex.props(styles.flag)}>
      <canvas ref={canvas} {...stylex.props(styles.canvas)} />
    </span>
  );
};
