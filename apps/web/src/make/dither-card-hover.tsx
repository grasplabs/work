import { colors, duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { BAYER_MATRIX } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { ditherMarker } from "./dither-card-hover.stylex.ts";

// The wash a card not yet made takes under the pointer: New app on the Apps page. At rest the card
// is the muted surface with its dashed edge. Rested on, or focused by the keys, a faint mist of
// quiet evergreen ink shows at the card's edge in 2px cells, Bayer 8×8, at most about a fifth
// opaque right at the rim and gone well before the card's words, following the card's own rounded
// corner (a touch softer there). It fades in and out on Damsko's `ui` time, at once under reduced
// motion, and stands still while it shows: no clock runs.
//
// One small 2D canvas, a pixel to a cell scaled up crisp; no WebGL. It is drawn when the card is
// first rested on or focused, again on each entry (the theme may have changed its ink) and when the
// card's size changes; a card never rested on draws nothing. The canvas is the card's own first
// child: the card is `ditherHover.host` with `ditherMarker`, and what it holds is
// `ditherHover.above`.

/** A cell's side, in CSS pixels: a fine silk grain, never blocks. */
const CELL = 2;
/** How far the wash reaches, as a share of the card's shorter side, in cells at most and least. */
const REACH_SHARE = 0.2;
const REACH_MOST = 26;
const REACH_LEAST = 8;
/** How steeply the mist thins from the rim: between quadratic and cubic. */
const FALLOFF = 2.6;
/** How much fainter the mist runs where two edges meet. */
const CORNER_EASE = 0.18;
/** The ink's strength right at the rim, on light and on dark paper. */
const RIM_ALPHA_LIGHT = 0.19;
const RIM_ALPHA_DARK = 0.24;
/** How much pine (the rest sea) goes into the ink, on light and on dark paper. */
const PINE_LIGHT = 0.65;
const PINE_DARK = 0.3;

/** The card's box and what it holds, so the wash lies under the words and is cut by the corner. */
export const ditherHover = stylex.create({
  // The card itself: its own stacking room, clipped to its corner. Its dashed edge leans a little
  // toward pine under the pointer or the keys' focus, as the mist shows: felt, not seen.
  host: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    backgroundColor: colors.muted,
    borderColor: {
      default: colors.borderStrongColor,
      ":hover": {
        default: colors.borderStrongColor,
        [media.hover]: `color-mix(in oklab, ${colors.pine} 22%, ${colors.borderStrongColor})`,
      },
      ":focus-visible": `color-mix(in oklab, ${colors.pine} 22%, ${colors.borderStrongColor})`,
    },
    transitionProperty: "border-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // What the card holds, over the wash.
  above: {
    position: "relative",
    zIndex: 1,
  },
  // The wash: one pixel to a cell, scaled up crisp, under everything the card holds; shown while
  // the card is rested on by a pointer that hovers or focused by the keys.
  field: {
    position: "absolute",
    inset: 0,
    zIndex: 0,
    display: "block",
    width: "100%",
    height: "100%",
    imageRendering: "pixelated",
    pointerEvents: "none",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", ditherMarker)]: {
        default: 0,
        [media.hover]: 1,
      },
      [stylex.when.ancestor(":focus-visible", ditherMarker)]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
});

/** A colour as it resolves here: red, green, blue and alpha, 0 to 255. */
type Rgba = readonly [number, number, number, number];

/** `css`, as the canvas resolves it, with `alpha` from 0 to 1. */
const resolve = (
  pen: CanvasRenderingContext2D,
  css: string,
  alpha: number
): Rgba => {
  pen.clearRect(0, 0, 1, 1);
  pen.fillStyle = "#000";
  pen.fillStyle = css;
  pen.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data;
  return [r, g, b, Math.round(a * alpha)] as const;
};

/** Whether the card's own surface is dark: the theme it is drawn in. */
const darkUnder = (pen: CanvasRenderingContext2D, host: HTMLElement) => {
  const [r, g, b] = resolve(pen, getComputedStyle(host).backgroundColor, 1);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
};

/**
 * The mist's one ink as it resolves on this card: the brand's pine softened with sea, a muted
 * evergreen on the light paper and a quiet sage on the dark, at its rim strength.
 */
const inkOf = (host: HTMLElement): Rgba | undefined => {
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const pen = probe.getContext("2d", { willReadFrequently: true });
  if (pen === null) {
    return undefined;
  }
  const style = getComputedStyle(host);
  const brand = (stop: string) =>
    style.getPropertyValue(`--damsko-brand-${stop}`).trim() || "#000";
  const dark = darkUnder(pen, host);
  const pine = resolve(pen, brand("pine"), 1);
  const sea = resolve(pen, brand("sea"), 1);
  const share = dark ? PINE_DARK : PINE_LIGHT;
  const mix = (at: 0 | 1 | 2) =>
    Math.round(pine[at] * share + sea[at] * (1 - share));
  const alpha = dark ? RIM_ALPHA_DARK : RIM_ALPHA_LIGHT;
  return [mix(0), mix(1), mix(2), Math.round(255 * alpha)] as const;
};

/** The 2×2 order the 4×4 matrix is laid out in to make the 8×8 one. */
const BAYER_2 = [
  [0, 2],
  [3, 1],
] as const;

/** A cell's threshold on the 8×8 Bayer matrix, from 0 to 1: 64 steps, a fine even grain. */
const bayer8 = (x: number, y: number): number => {
  const fine = BAYER_MATRIX[y % 4]?.[x % 4] ?? 0;
  const coarse = BAYER_2[Math.floor(y / 4) % 2]?.[Math.floor(x / 4) % 2] ?? 0;
  return (fine * 4 + coarse + 0.5) / 64;
};

/**
 * How far a cell lies in from the card's edge, in cells, measured from a rounded outline of
 * corner radius `round`: the mist's fronts run parallel to the card's own corner, never boxy.
 * Gives back the distance and how deep into a corner the cell sits, 0 to 1.
 */
const edgeDistance = (
  x: number,
  y: number,
  cols: number,
  rows: number,
  round: number
): { distance: number; corner: number } => {
  const dx = Math.min(x + 0.5, cols - x - 0.5);
  const dy = Math.min(y + 0.5, rows - y - 0.5);
  const qx = Math.max(round - dx, 0);
  const qy = Math.max(round - dy, 0);
  if (qx > 0 && qy > 0) {
    return {
      distance: Math.max(0, round - Math.hypot(qx, qy)),
      corner: (qx / round) * (qy / round),
    };
  }
  return { distance: Math.min(dx, dy), corner: 0 };
};

/** Draws the mist on `field`, sized to its card `host` and in the ink of the card's theme now. */
const draw = (field: HTMLCanvasElement, host: HTMLElement): void => {
  const box = host.getBoundingClientRect();
  const cols = Math.max(1, Math.ceil(box.width / CELL));
  const rows = Math.max(1, Math.ceil(box.height / CELL));
  field.width = cols;
  field.height = rows;
  const pen = field.getContext("2d");
  const ink = inkOf(host);
  if (pen === null || ink === undefined) {
    return;
  }
  // "12px", or "12px 8px" for an elliptic corner: the first length is enough.
  const [corner = ""] = getComputedStyle(host).borderTopLeftRadius.split(" ");
  const radius = (Number(corner.replace(/px$/u, "")) || 0) / CELL;
  const reach = Math.min(
    REACH_MOST,
    Math.max(REACH_LEAST, Math.min(cols, rows) * REACH_SHARE)
  );
  // The outline the fronts follow: the card's own corner, or rounder, so the inner front curves.
  const round = Math.min(
    Math.min(cols, rows) / 2,
    Math.max(radius, reach * 1.4)
  );
  const picture = pen.createImageData(cols, rows);
  const { data } = picture;
  const [r, g, b, a] = ink;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const { distance, corner: inCorner } = edgeDistance(
        x,
        y,
        cols,
        rows,
        round
      );
      if (distance >= reach) {
        continue;
      }
      // Fullest at the rim, thinning steeply to nothing at the front; a touch fainter in corners.
      const level =
        (1 - distance / reach) ** FALLOFF * (1 - CORNER_EASE * inCorner);
      if (level <= bayer8(x, y)) {
        continue;
      }
      // Each grain is itself faint, and fainter still as the mist thins.
      const at = (y * cols + x) * 4;
      data[at] = r;
      data[at + 1] = g;
      data[at + 2] = b;
      data[at + 3] = Math.round(a * (0.55 + 0.45 * Math.min(1, level)));
    }
  }
  pen.putImageData(picture, 0, 0);
};

/** Draws `field`'s mist as its card is rested on or focused, and anew as it resizes; gives back what stops it. */
const watch = (field: HTMLCanvasElement): (() => void) => {
  const host = field.parentElement;
  if (host === null) {
    return () => {
      // Nothing started.
    };
  }
  let drawn = false;
  const paint = (): void => {
    drawn = true;
    draw(field, host);
  };
  const enter = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      paint();
    }
  };
  const resized =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (drawn) {
            paint();
          }
        })
      : undefined;
  resized?.observe(host);
  host.addEventListener("pointerenter", enter);
  host.addEventListener("focus", paint);
  return () => {
    resized?.disconnect();
    host.removeEventListener("pointerenter", enter);
    host.removeEventListener("focus", paint);
  };
};

/**
 * The edge wash for a card not yet made. Put it first in a card styled `ditherHover.host` and
 * marked `ditherMarker`, with what the card holds in `ditherHover.above`. The mist is faint enough
 * by the card's words to need no room kept clear round them.
 */
export const DitherCardHover = () => {
  const [field, setField] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (field === null) {
      return () => {
        // Nothing started.
      };
    }
    return watch(field);
  }, [field]);
  return (
    <canvas
      aria-hidden="true"
      ref={setField}
      {...stylex.props(ditherHover.field)}
    />
  );
};
