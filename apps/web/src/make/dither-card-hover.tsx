import { colors, duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { BAYER_MATRIX } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { chance } from "../onboarding/dither.ts";

// The wash a card not yet made takes under the pointer: New app, New agent and New workflow. At
// rest the card is the muted surface with its dashed edge. Rested on or focused by the keys, a
// faint mist of quiet evergreen ink creeps in from the card's edge in 2px cells, Bayer 8×8, at
// most about a fifth opaque right at the rim and gone well before the card's words, following the
// card's own rounded corner (a touch softer there), then barely breathes while the pointer stays.
// Let go, it draws back out to the edge and is gone. Under reduced motion it stands still,
// finished, with no clock running.
//
// One small 2D canvas, a pixel to a cell scaled up crisp; no WebGL. The canvas is the card's own
// first child: the card is `ditherHover.host` and what it holds is `ditherHover.above`. The mist
// is too faint by the words to need a hole cut round them: `data-dither-clear` is no longer read.

/** A cell's side, in CSS pixels: a fine silk grain, never blocks. */
const CELL = 2;
/** How long the wash takes to come in and to go back out, in milliseconds. */
const COME_MS = 360;
const GO_MS = 260;
/** While it breathes, a new stipple this often: calm, never a flicker. */
const BREATH_MS = 160;
/** How far in the wash reaches, as a share of the card's shorter side, in cells at most and least. */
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

const stillQuery = "(prefers-reduced-motion: reduce)";

/** The card's box and what it holds, so the wash lies under the words and is cut by the corner. */
export const ditherHover = stylex.create({
  // The card itself: its own stacking room, clipped to its corner. Its dashed edge leans a little
  // toward pine under the pointer or the keys' focus, as the mist comes in: felt, not seen.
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
  // The wash: one pixel to a cell, scaled up crisp, under everything the card holds.
  field: {
    position: "absolute",
    inset: 0,
    zIndex: 0,
    display: "block",
    width: "100%",
    height: "100%",
    imageRendering: "pixelated",
    pointerEvents: "none",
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

const easeOut = (t: number): number => 1 - (1 - t) ** 3;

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

/** Runs the wash on `field`'s card; gives back what stops it. */
const run = (field: HTMLCanvasElement, still: boolean): (() => void) => {
  const host = field.parentElement;
  if (host === null) {
    return () => {
      // Nothing started.
    };
  }
  /** The canvas's pen, taken the first time the wash comes: a card never rested on draws nothing. */
  let pen: CanvasRenderingContext2D | null | undefined;
  let cols = 0;
  let rows = 0;
  /** The card's own corner radius, in cells. */
  let radius = 0;
  let ink: Rgba | undefined;
  /** Whether the card is rested on or focused by the keys. */
  let near = false;
  /** How far the wash has come in, 0 to 1, and where it was when it last turned. */
  let shown = 0;
  let from = 0;
  let turned = 0;
  let frame = 0;
  let breath = -1;

  const measure = (): void => {
    const box = host.getBoundingClientRect();
    cols = Math.max(1, Math.ceil(box.width / CELL));
    rows = Math.max(1, Math.ceil(box.height / CELL));
    field.width = cols;
    field.height = rows;
    // "12px", or "12px 8px" for an elliptic corner: the first length is enough.
    const [corner = ""] = getComputedStyle(host).borderTopLeftRadius.split(" ");
    radius = (Number(corner.replace(/px$/u, "")) || 0) / CELL;
  };

  const draw = (now: number): void => {
    if (pen === undefined || pen === null) {
      return;
    }
    if (shown <= 0 || ink === undefined) {
      pen.clearRect(0, 0, cols, rows);
      return;
    }
    const picture = pen.createImageData(cols, rows);
    const { data } = picture;
    const settled = shown >= 1 && !still;
    const beat = settled ? Math.floor(now / BREATH_MS) : 0;
    const reachMost = Math.min(
      REACH_MOST,
      Math.max(REACH_LEAST, Math.min(cols, rows) * REACH_SHARE)
    );
    // It barely breathes: the front swells and settles by a few percent, slowly.
    const breathing = settled ? 1 + 0.04 * Math.sin(now / 1100) : 1;
    const reach = reachMost * shown * breathing;
    // The outline the fronts follow: the card's own corner, or rounder, so the inner front curves.
    const round = Math.min(
      Math.min(cols, rows) / 2,
      Math.max(radius, reachMost * 1.4)
    );
    const fade = Math.min(1, shown * 1.4);
    const [r, g, b, a] = ink;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const { distance, corner } = edgeDistance(x, y, cols, rows, round);
        if (distance >= reach) {
          continue;
        }
        // Fullest at the rim, thinning steeply to nothing at the front; a touch fainter in corners.
        let level =
          (1 - distance / reach) ** FALLOFF * (1 - CORNER_EASE * corner) * fade;
        // The front stirs: a few cells near it change their minds each beat.
        if (settled) {
          const front = Math.exp(-((distance - reach * 0.6) ** 2) / 10);
          level += (chance(x, y, beat % 97) - 0.5) * 0.08 * front;
        }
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

  const tick = (now: number): void => {
    frame = 0;
    const span = near ? COME_MS : GO_MS;
    const along = easeOut(Math.min(1, (now - turned) / span));
    shown = near ? from + (1 - from) * along : from * (1 - along);
    if (shown >= 1 && near) {
      // In and breathing: draw only when the stipple's beat moves on.
      const beat = Math.floor(now / BREATH_MS);
      if (beat !== breath) {
        breath = beat;
        draw(now);
      }
    } else {
      draw(now);
    }
    if (near || shown > 0) {
      frame = requestAnimationFrame(tick);
    }
  };

  const turn = (toward: boolean): void => {
    if (toward === near) {
      return;
    }
    near = toward;
    if (toward) {
      pen ??= field.getContext("2d");
      ink = inkOf(host);
      // The card may have changed since it was last measured (a font came in): measured anew.
      measure();
    }
    if (still) {
      shown = toward ? 1 : 0;
      draw(0);
      return;
    }
    from = shown;
    turned = performance.now();
    breath = -1;
    if (frame === 0) {
      frame = requestAnimationFrame(tick);
    }
  };

  /** Whether the card is `state` (":hover", ":focus-visible"); false where it can't be asked. */
  const is = (state: string): boolean => {
    try {
      return host.matches(state);
    } catch {
      return false;
    }
  };
  const enter = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      turn(true);
    }
  };
  const leave = (): void => {
    turn(is(":focus-visible"));
  };
  const focus = (): void => {
    if (is(":focus-visible")) {
      turn(true);
    }
  };
  const blur = (): void => {
    turn(is(":hover"));
  };

  const resized =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          measure();
          draw(performance.now());
        })
      : undefined;
  resized?.observe(host);
  measure();
  host.addEventListener("pointerenter", enter);
  host.addEventListener("pointerleave", leave);
  host.addEventListener("focus", focus);
  host.addEventListener("blur", blur);
  return () => {
    cancelAnimationFrame(frame);
    resized?.disconnect();
    host.removeEventListener("pointerenter", enter);
    host.removeEventListener("pointerleave", leave);
    host.removeEventListener("focus", focus);
    host.removeEventListener("blur", blur);
  };
};

/** Whether the person asked for less motion; read when the wash starts. */
const stillNow = (): boolean =>
  typeof matchMedia !== "function" || matchMedia(stillQuery).matches;

/**
 * The outside-in Bayer wash for a card not yet made. Put it first in a card styled
 * `ditherHover.host`, with what the card holds in `ditherHover.above`. The mist is faint enough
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
    const query =
      typeof matchMedia === "function" ? matchMedia(stillQuery) : undefined;
    let stop = run(field, stillNow());
    const changed = () => {
      stop();
      stop = run(field, stillNow());
    };
    query?.addEventListener("change", changed);
    return () => {
      query?.removeEventListener("change", changed);
      stop();
    };
  }, [field]);
  return (
    <canvas
      aria-hidden="true"
      ref={setField}
      {...stylex.props(ditherHover.field)}
    />
  );
};
