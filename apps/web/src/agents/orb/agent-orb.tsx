import { media } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { OrbPerformance, OrbState } from "./engine.ts";
import { orbColours } from "./palette.ts";
import type { AgentPalette } from "./palette.ts";
import { mountOrb } from "./stage.ts";
import type { OrbHandle } from "./stage.ts";

// An agent, drawn as the Orb: the owner's Orb kit (13 Dec 2026), a soft,
// matte sphere in the agent's colour with two tall white eyes and a ground
// shadow. Its motion and its look are the kit's (engine.ts, paint-gl.ts,
// paint-2d.ts); the stage (stage.ts) draws every Orb on the page with one
// WebGL context. A still unless `live`: a grid of cards shows stills and
// brings one to life while it is pointed at. It sleeps in grey, listens,
// thinks, speaks (to a level, when given one) and completes with a smile
// and a nod; it can spawn up to three sub-agents and take them back, turn
// round once and nod. With reduced motion, a still of its pose. Its box
// has its size before it draws, so nothing moves around it. In forced
// colours: a plain ring. Decorative by default: the agent's name and how it
// stands are said in words beside it; `aria-label` makes it an image with a
// name.

/** sm 48 in a row or beside a card's title, card 72 on an agent's card, lg 128, xl 200, hero up to 360 pixels high. */
export type AgentOrbSize = "sm" | "card" | "lg" | "xl" | "hero";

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
  },
  plain: {
    display: { default: "none", [media.forcedColors]: "block" },
    width: "62%",
    height: "62%",
  },
  sm: { width: "48px", height: "48px" },
  card: { width: "4.5rem", height: "4.5rem" },
  lg: { width: "128px", height: "128px" },
  xl: { width: "200px", height: "200px" },
  // The one Orb a whole screen is about.
  hero: {
    width: "min(360px, 62vw, 42vh)",
    height: "min(360px, 62vw, 42vh)",
  },
});

// With room for sub-agents: the kit's own frame, half as wide again as it is high.
const room = stylex.create({
  sm: { width: "calc(48px * 1.55)" },
  card: { width: "calc(4.5rem * 1.55)" },
  lg: { width: "calc(128px * 1.55)" },
  xl: { width: "calc(200px * 1.55)" },
  hero: { width: "min(calc(360px * 1.55), 92vw, calc(42vh * 1.55))" },
});

/** The cleanup of an effect that started nothing. */
const keep = () => {
  // Nothing was mounted.
};

/** Every prop an AgentOrb takes. */
export interface AgentOrbProps {
  /**
   * The agent's palette (`paletteOf(agent)`): the Orb is drawn in its colour.
   */
  palette: AgentPalette;
  /**
   * What it is doing: `idle`, `listen`, `think`, `speak`, `complete` (a smile and a nod, held) or
   * `sleep` (a paused agent: neutral grey). From what the page knows, never a timer. Say it in
   * words beside it too.
   * @default "idle"
   */
  state?: OrbState;
  /**
   * Sub-agents out of it, 1 to 3; 0 has them back in. Give it `room` to leave them space.
   * @default 0
   */
  agents?: 0 | 1 | 2 | 3;
  /** @default "card" */
  size?: AgentOrbSize;
  /**
   * The kit's own frame, half as wide again as high, with room for sub-agents either side. Set
   * once, as it mounts.
   * @default false
   */
  room?: boolean;
  /** Draw the ground shadow in the canvas. Set once on mount, off when the surface draws its own. */
  shadow?: boolean;
  /** A custom performance for this canvas, fixed on mount. */
  perform?: OrbPerformance;
  /** Redraw a custom expression even when the frame clock is stopped. */
  redrawOn?: number;
  /**
   * Alive: it breathes, blinks and looks about. Otherwise a still of its state; a change (a new
   * state, colour, turn or nod, or its stopping being alive) moves it for 300 ms, then it stands.
   * @default false
   */
  live?: boolean;
  /**
   * Its gaze follows the pointer, wherever it is on the page.
   * @default false
   */
  follow?: boolean;
  /**
   * A point it looks at, in viewport px (as a pointer event's `clientX` and `clientY`), alive or
   * still: a still turns its eyes within 300 ms and stands again, looking there. Left out, ahead.
   * The point becomes a direction once, where the Orb is when it is given: a scroll or a move
   * of the Orb afterwards doesn't turn its eyes again.
   */
  lookAt?: { x: number; y: number };
  /** While it speaks, how loud the voice is now, 0 to 1: asked every frame. Left out, the kit's own speech. */
  levelOf?: () => number;
  /** Turns round once each time this changes (not as it mounts). */
  turnOn?: string;
  /** Nods once each time this changes (not as it mounts). */
  nodOn?: string;
  /** Its name, when nothing beside it says it: then an image with that name. Left out, it is decoration. */
  "aria-label"?: string;
  /** Where it sits. */
  style?: LayoutStyle;
}

/** One agent as the Orb, on its canvas. */
export const AgentOrb = ({
  palette,
  state = "idle",
  agents = 0,
  size = "card",
  room: roomy = false,
  shadow = true,
  perform,
  redrawOn,
  live = false,
  follow = false,
  lookAt,
  levelOf,
  turnOn,
  nodOn,
  "aria-label": label,
  style,
}: AgentOrbProps) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [orb, setOrb] = useState<OrbHandle | null>(null);
  // What it mounts with; the colour follows later, the frame never does.
  const firstSeen = useRef({ palette, roomy, shadow, perform, state, live });
  // Mounted as the page is drawn, before it is shown or captured (a view
  // transition's new page), so the Orb is on it from its first picture.
  useLayoutEffect(() => {
    const element = canvas.current;
    const first = firstSeen.current;
    if (element === null) {
      return keep;
    }
    const made = mountOrb(element, {
      colour: orbColours[first.palette],
      framing: first.roomy ? "room" : "solo",
      state: first.state,
      shadow: first.shadow,
      perform: first.perform,
      live: first.live,
    });
    if (made === undefined) {
      return keep;
    }
    setOrb(made);
    return () => {
      made.stop();
    };
  }, []);
  useEffect(() => {
    orb?.colour(orbColours[palette]);
  }, [orb, palette]);
  useEffect(() => {
    orb?.state(state);
  }, [orb, state]);
  useEffect(() => {
    orb?.agents(agents);
  }, [orb, agents]);
  useEffect(() => {
    orb?.live(live);
  }, [orb, live]);
  useEffect(() => {
    orb?.follow(follow);
  }, [orb, follow]);
  const lookX = lookAt?.x;
  const lookY = lookAt?.y;
  useEffect(() => {
    orb?.lookAt(
      lookX === undefined || lookY === undefined ? null : { x: lookX, y: lookY }
    );
  }, [orb, lookX, lookY]);
  useEffect(() => {
    orb?.levelFrom(levelOf);
  }, [orb, levelOf]);
  useEffect(() => {
    if (redrawOn !== undefined) {
      orb?.redraw();
    }
  }, [orb, redrawOn]);
  // A gesture each time its cue changes, after the state it goes with.
  const turned = useRef(turnOn);
  useEffect(() => {
    if (orb !== null && turned.current !== turnOn) {
      turned.current = turnOn;
      orb.turn();
    }
  }, [orb, turnOn]);
  const nodded = useRef(nodOn);
  useEffect(() => {
    if (orb !== null && nodded.current !== nodOn) {
      nodded.current = nodOn;
      orb.nod();
    }
  }, [orb, nodOn]);
  return (
    <span
      data-slot="agent-orb"
      data-palette={palette}
      data-colour={orbColours[palette]}
      data-state={state}
      data-agents={agents}
      data-live={live ? "" : undefined}
      {...(label === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label })}
      {...stylex.props(styles.box, styles[size], roomy && room[size], style)}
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
