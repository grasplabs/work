import { colors, media } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import type { FigureState, OrbMotion } from "./body.ts";
import { mountAura, mountFigure } from "./live.ts";
import type { LiveFigure } from "./live.ts";
import { paletteColours, restingColours } from "./look.ts";
import type { AgentFigureLook } from "./look.ts";

// An agent's figure: lit and dithered, in a shape and a palette of its own
// (look.ts), in one of five poses: asleep, idle, listening, thinking, done.
// `alive`, an orb's surface turns in its own `motion` (solid.ts): Stephen's
// silk, or another agent's own. Paused cards show a still, grey orb.
// A look with an eye (eye.ts) follows the pointer on a spring, glances,
// blinks, and takes each state as a mood. It paints cells on a small 2D canvas, scaled up
// crisp: no WebGL, so a page of any number holds no GPU context. Every
// figure on the page shares one frame loop, steps only while it is in view
// and the tab is shown, and repaints only when a cell changed. With reduced
// motion, or `still` (the default at list sizes), one picture of its pose.
// In forced colours: a plain ring. Decorative by default: the agent's name
// is its host's; `aria-label` makes it an image with a name. Moved here
// from the old library, a product part of the agents (it draws Grasp's own
// figures, which no other product has).

/** icon 16 in a row's icon box, xs 24 and sm 48 for a list, card 60, md 72, lg 128, xl 200, hero 360 pixels. */
export type AgentFigureSize =
  | "icon"
  | "xs"
  | "sm"
  | "card"
  | "md"
  | "lg"
  | "xl"
  | "hero";

const pixels: Record<AgentFigureSize, number> = {
  icon: 16,
  xs: 24,
  sm: 48,
  card: 60,
  md: 72,
  lg: 128,
  xl: 200,
  hero: 360,
};

const styles = stylex.create({
  box: {
    position: "relative",
    display: "inline-grid",
    flexShrink: 0,
    placeItems: "center",
  },
  canvas: {
    display: { default: "block", [media.forcedColors]: "none" },
    width: "100%",
    height: "100%",
    imageRendering: "pixelated",
  },
  plain: {
    display: { default: "none", [media.forcedColors]: "block" },
    width: "100%",
    height: "100%",
  },
  icon: { width: "16px", height: "16px" },
  xs: { width: "24px", height: "24px" },
  sm: { width: "48px", height: "48px" },
  // An agent's orb on its card in the Agents grid.
  card: { width: "60px", height: "60px" },
  md: { width: "72px", height: "72px" },
  lg: { width: "128px", height: "128px" },
  xl: { width: "200px", height: "200px" },
  // The one figure a whole screen is about, such as Stephen while he interviews.
  hero: {
    width: "min(360px, 62vw, 42vh)",
    height: "min(360px, 62vw, 42vh)",
  },
  // The aura fills the positioned box it stands in.
  aura: {
    position: "absolute",
    inset: 0,
    display: { default: "block", [media.forcedColors]: "none" },
    width: "100%",
    height: "100%",
    imageRendering: "pixelated",
    pointerEvents: "none",
    backgroundColor: colors.brandNight,
  },
  // On the page's own ground: the canvas's fill before it draws is the page's paper, not the night.
  auraOnPage: {
    backgroundColor: colors.background,
  },
});

/** A steady small number for a look, so figures side by side breathe out of step. */
const seedOf = (look: AgentFigureLook): number =>
  (look.shape.length * 7 + look.palette.length * 3) % 11;

/** The list sizes, where a figure is still unless asked otherwise. */
const isListSize = (size: AgentFigureSize) =>
  size === "icon" || size === "xs" || size === "sm";

/** The colours a figure is drawn in: its palette, pulled toward moon's greys while it is asleep. */
const coloursOf = (look: AgentFigureLook, state: FigureState) =>
  state === "asleep"
    ? restingColours(look.palette)
    : paletteColours(look.palette);

/** How much quieter an aura is behind a sleeping figure. */
const RESTING_BRIGHT = 0.4;

/** The cleanup of an effect that started nothing. */
const keep = () => {
  // Nothing was mounted.
};

/** Every prop an AgentFigure takes. */
export interface AgentFigureProps {
  /** Its shape and palette, as returned by `lookOf(agent)`. */
  look: AgentFigureLook;
  /**
   * icon 16 in a row's icon box (the sidebar's section head), xs 24 and sm 48 in a list, md 72 in a
   * card, lg 128 and xl 200 for the one agent a screen is about.
   * @default "md"
   */
  size?: AgentFigureSize;
  /**
   * Its pose: `asleep` (paused), `idle`, `listening`, `thinking` or `done`. Say the state in words
   * beside it: the pose is decoration.
   * @default "idle"
   */
  state?: FigureState;
  /**
   * It turns its attention to the pointer, a touch, or the control the keyboard focuses: the main
   * agent's eye looks there on a spring, and the light leans after it. For the one figure a screen
   * is about. Off, nothing on the figure answers the pointer.
   * @default true for the main agent's look (`stephensLook`), false for every other
   */
  follow?: boolean;
  /**
   * One picture of its pose, never moving: a page of many figures in a list.
   * @default true at icon, xs and sm, false above
   */
  still?: boolean;
  /**
   * An orb alive, as Stephen in a conversation or an agent on its card: its surface turns in its
   * `motion`, faster as it listens, thinks and speaks, a thought goes round it while it thinks, its
   * light follows `voiceOf`. The interview orb eases into sleep. Cards switch to a still frame
   * when paused. Its size never changes. Set once, as it mounts.
   * @default false
   */
  alive?: boolean;
  /** How loud the voice an alive figure follows is now, 0 to 1: asked every frame. Set once, as it mounts. */
  voiceOf?: () => number;
  /**
   * How an alive orb's surface moves: `motionOf(agent.id)` gives each agent its own. Set once, as
   * it mounts.
   * @default "silk"
   */
  motion?: OrbMotion;
  /** Its name, when nothing beside it says it: then an image with that name. Left out, it is decoration. */
  "aria-label"?: string;
  /** Where it sits. */
  style?: LayoutStyle;
}

/** The figure, live (or still) on its canvas. */
export const AgentFigure = ({
  look,
  size = "md",
  state = "idle",
  follow: followGiven,
  still: stillGiven,
  alive = false,
  voiceOf,
  motion = "silk",
  "aria-label": label,
  style,
}: AgentFigureProps) => {
  const still = stillGiven ?? isListSize(size);
  const follow = followGiven ?? look.eye === true;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState<LiveFigure | null>(null);
  // Mounted once per size; a new look or pose reaches the live figure without mounting it again.
  const firstSeen = useRef({ look, state, alive, voiceOf, motion });
  useEffect(() => {
    const element = canvas.current;
    const first = firstSeen.current;
    if (element === null || typeof IntersectionObserver === "undefined") {
      return keep;
    }
    const made = mountFigure(element, {
      size: pixels[size],
      card: size === "card",
      state: first.state,
      shape: first.look.shape,
      colours: coloursOf(first.look, first.state),
      follow,
      seed: seedOf(first.look),
      still,
      eye: first.look.eye === true,
      alive: first.alive,
      motion: first.motion,
      ...(first.voiceOf === undefined ? {} : { voiceOf: first.voiceOf }),
    });
    setLive(made);
    return () => {
      made.stop();
    };
  }, [size, follow, still]);
  const eye = look.eye === true;
  useEffect(() => {
    live?.pose(state, look.shape, eye);
  }, [live, state, look.shape, eye]);
  const asleep = state === "asleep";
  useEffect(() => {
    live?.recolour(
      asleep ? restingColours(look.palette) : paletteColours(look.palette)
    );
  }, [live, look.palette, asleep]);
  return (
    <span
      data-slot="agent-figure"
      data-shape={look.shape}
      data-palette={look.palette}
      data-eye={eye ? "" : undefined}
      data-state={state}
      data-motion={alive ? motion : undefined}
      {...(label === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label })}
      {...stylex.props(styles.box, styles[size], style)}
    >
      <canvas ref={canvas} {...stylex.props(styles.canvas)} />
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        {...stylex.props(styles.plain)}
      >
        <circle
          cx="12"
          cy="12"
          fill="none"
          r="10"
          stroke="CanvasText"
          strokeWidth="2"
        />
      </svg>
    </span>
  );
};

/**
 * An aura's colours: its ground, then its lights, deep to bright. On the page its ground is the
 * page's paper (both themes), and its glow starts a step up the palette's lights: the deepest
 * read as near ink on paper, a dark speckle; one step up they read as the palette's own light.
 */
const auraColours = (
  look: AgentFigureLook,
  state: FigureState,
  onPage: boolean
) => {
  const colours = coloursOf(look, state);
  return onPage ? [colors.background, ...colours.slice(2)] : colours;
};

/** Every prop an AgentFigureAura takes. */
export interface AgentFigureAuraProps {
  /** The figure's look: the aura is its palette's own night, its light rising behind it. */
  look: AgentFigureLook;
  /**
   * How strong its light is, 0 to 1.
   * @default 1
   */
  bright?: number;
  /**
   * The figure's state: behind an `asleep` figure the aura rests with it, greyed and dimmed.
   * @default "idle"
   */
  state?: FigureState;
  /**
   * What it stands on: `night`, the palette's own night (an agent's card); `page`, the page's own
   * ground in both themes (a figure in a page's flow), its glow in the palette's lights.
   * @default "night"
   */
  ground?: "night" | "page";
}

/**
 * The palette's own night with its light rising behind a figure: the ground of an agent's card. It
 * fills the positioned box it stands in. Its points of light drift slowly while in view; with
 * reduced motion it is still. Decorative.
 */
export const AgentFigureAura = ({
  look,
  bright = 1,
  state = "idle",
  ground = "night",
}: AgentFigureAuraProps) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const asleep = state === "asleep";
  const onPage = ground === "page";
  const firstSeen = useRef({
    look,
    state,
    onPage,
    bright: asleep ? bright * RESTING_BRIGHT : bright,
  });
  const [live, setLive] = useState<ReturnType<typeof mountAura> | null>(null);
  useEffect(() => {
    const element = canvas.current;
    const first = firstSeen.current;
    if (
      element === null ||
      typeof IntersectionObserver === "undefined" ||
      typeof ResizeObserver === "undefined"
    ) {
      return keep;
    }
    const made = mountAura(element, {
      colours: auraColours(first.look, first.state, first.onPage),
      seed: seedOf(first.look),
      bright: first.bright,
    });
    setLive(made);
    return () => {
      made.stop();
    };
  }, []);
  useEffect(() => {
    live?.recolour(auraColours(look, state, onPage));
  }, [live, look, state, onPage]);
  useEffect(() => {
    live?.brighten(asleep ? bright * RESTING_BRIGHT : bright);
  }, [live, bright, asleep]);
  return (
    <canvas
      aria-hidden="true"
      data-slot="agent-figure-aura"
      data-ground={ground}
      ref={canvas}
      {...stylex.props(styles.aura, onPage && styles.auraOnPage)}
    />
  );
};
