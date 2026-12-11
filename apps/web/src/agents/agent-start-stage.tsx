import {
  BrainIcon,
  CalendarIcon,
  Icon,
  MailIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState, useSyncExternalStore } from "react";

import { bayerAt } from "../onboarding/dither.ts";
import { pixelCursor } from "../onboarding/pixel-cursor.stylex.ts";
import {
  Arrow,
  arrowCell,
  arrowCells,
  bezier,
  easeInOut,
  easeOut,
} from "../onboarding/pixel-cursor.tsx";
import type { Point } from "../onboarding/pixel-cursor.tsx";

// The picture beside the empty Agents start (agent-start.tsx): an agent
// taking form. On a Bayer-dithered field of drifting emerald silk and
// blueprint dots, a dark studio card stands; three small pixel cursors
// give it its identity a piece at a time, at a calm pace: its portrait,
// a sculpted dithered orb whose light comes on and whose small moon starts
// round its ring; its name and role; three pills of what it knows, when it
// works and what it delivers; and a mint check that says it is ready. Each
// cursor casts a gentle halo in the field, which also wakes round the
// person's pointer. Nothing in it is translated: every part is a shape,
// and the lead cursor carries only the product name.
//
// One clock drives it all. It runs only while in view and the tab is
// seen; under reduced motion it draws once, finished, the cursors resting.

/** The picture's own measure: its parts are drawn in these units, scaled to fit the pane. */
const WIDE = 320;
const HIGH = 220;

/** Scale applied to the onboarding pixel arrow so the cursors read crisp and petite. */
const ARROW_SCALE = 0.68;

/** The room a labelled cursor takes below and after its tip, in CSS pixels. */
const CURSOR_ROOM = { wide: 52, high: 32 } as const;
const COMPANION_ROOM = { wide: 18, high: 20 } as const;

/** A field cell's side, in CSS pixels. */
const CELL = 4;

/** The light's stops the field is dithered between, darkest first. */
const RAMP = ["night", "ink", "pine", "mint", "sea"] as const;

/** The portrait orb: its middle, its size, and the ring its moon goes round. */
const ORB = { x: 88, y: 98, r: 30, ringX: 47, ringY: 13, tilt: -16 } as const;

/** How long the moon takes to go once round, in ms. */
const ORBIT = 6400;

/** A cursor's accent colour, drawn from Grasp's brand stops. */
type CursorTone = "mint" | "sea" | "lime";

const styles = stylex.create({
  // The field: one pixel to a cell, scaled up crisp, behind everything the pane holds.
  field: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    zIndex: -1,
    display: "block",
    imageRendering: "pixelated",
    pointerEvents: "none",
  },
  scene: {
    position: "relative",
    flexGrow: 1,
    alignSelf: "stretch",
    minHeight: "8.5rem",
    pointerEvents: "none",
    userSelect: "none",
  },
  drawing: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    overflow: "visible",
  },
  // A part grows into its place from its own middle.
  piece: {
    opacity: 0,
    transformBox: "fill-box",
    transformOrigin: "center",
  },
  hairline: { vectorEffect: "non-scaling-stroke" },
  window: {
    fill: `color-mix(in oklab, ${colors.brandInk} 80%, ${colors.brandNight})`,
    stroke: `color-mix(in oklab, ${colors.brandPine} 85%, transparent)`,
    strokeWidth: 1,
  },
  studio: {
    fill: `color-mix(in oklab, ${colors.brandNight} 70%, ${colors.brandInk})`,
    stroke: `color-mix(in oklab, ${colors.brandPine} 50%, transparent)`,
    strokeWidth: 1,
  },
  divider: {
    stroke: `color-mix(in oklab, ${colors.brandPine} 60%, transparent)`,
    strokeWidth: 1,
  },
  surface: {
    fill: `color-mix(in oklab, ${colors.brandPine} 22%, ${colors.brandInk})`,
    stroke: `color-mix(in oklab, ${colors.brandPine} 58%, transparent)`,
    strokeWidth: 1,
  },
  // A part's edge as it lands: mint, settling to nothing.
  flash: {
    fill: "none",
    stroke: colors.brandMint,
    strokeWidth: 1.5,
    strokeOpacity: 0,
  },
  tile: {
    fill: `color-mix(in oklab, ${colors.brandPine} 60%, ${colors.brandInk})`,
  },
  glyph: {
    color: colors.brandMint,
    [iconVars.size]: "100%",
    [iconVars.stroke]: "2.2",
  },
  strong: {
    fill: `color-mix(in oklab, ${colors.brandPaper} 72%, transparent)`,
  },
  faint: {
    fill: `color-mix(in oklab, ${colors.brandPaper} 24%, transparent)`,
  },
  mint: { fill: colors.brandMint },
  inkMark: { fill: colors.brandInk },
  orbStopLight: { stopColor: colors.brandMint },
  orbStopMiddle: { stopColor: colors.brandPine },
  orbStopDark: { stopColor: colors.brandInk },
  grain: { fill: colors.brandMint },
  gleam: {
    fill: `color-mix(in oklab, ${colors.brandPaper} 40%, transparent)`,
  },
  ring: {
    fill: "none",
    stroke: `color-mix(in oklab, ${colors.brandSea} 55%, transparent)`,
    strokeWidth: 1,
    strokeDasharray: "2 3",
  },
  moon: { fill: colors.brandLime, opacity: 0 },
  glow: {
    fill: "none",
    stroke: colors.brandMint,
    strokeWidth: 1.25,
    opacity: 0,
  },
  tick: {
    fill: "none",
    stroke: colors.brandInk,
    strokeWidth: 1.75,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    strokeDasharray: "1 1",
    strokeDashoffset: 1,
  },
  sheen: { opacity: 0 },
  sheenStop: { stopColor: colors.brandMint },
  // Each cursor, its tip at top-left, moved in CSS pixels so its cells stay crisp.
  cursor: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    opacity: 0,
    willChange: "transform",
  },
  cursorMint: { color: colors.brandMint },
  cursorSea: { color: colors.brandSea },
  cursorLime: { color: colors.brandLime },
  arrow: {
    display: "block",
    transformOrigin: "0 0",
    filter: "drop-shadow(1.5px 1.5px 0 rgb(0 0 0 / 0.4))",
  },
  tag: {
    position: "absolute",
    insetBlockStart: 15,
    insetInlineStart: 10,
    paddingBlock: 1,
    paddingInline: 5,
    whiteSpace: "nowrap",
    backgroundColor: colors.brandMint,
    clipPath: pixelCursor.steppedCorners,
    color: colors.brandNight,
    fontFamily: font.sans,
    fontSize: "0.625rem",
    lineHeight: "0.875rem",
    fontWeight: font.weightMedium,
  },
});

/** A part of the picture: put down at `at` (ms into the loop), by `cursor`, with its tip at `spot`. */
interface Piece {
  key: string;
  at: number;
  spot: Point;
  cursor: string;
}

/** One move of a cursor, ending at `until`: a glide to a spot, or a pause. */
type Move = { glide: Point; until: number } | { hold: true; until: number };

/** One cursor's identity and choreography across the loop. */
interface CursorScript {
  key: string;
  tone: CursorTone;
  label?: string;
  /** Where the cursor enters from. */
  enter: Point;
  /** When the cursor fades in (ms). */
  appear: readonly [number, number];
  /** Curve direction multiplier so neighbouring cursors arc apart. */
  bend: number;
  moves: readonly Move[];
}

/** Each pill: where it stands, its icon, and its two lines' lengths. */
const pills: readonly {
  y: number;
  icon: IconData;
  first: number;
  second: number;
}[] = [
  { y: 84, icon: BrainIcon, first: 62, second: 42 },
  { y: 110, icon: CalendarIcon, first: 48, second: 56 },
  { y: 136, icon: MailIcon, first: 70, second: 36 },
];

const pieces: readonly Piece[] = [
  { key: "card", at: 900, spot: { x: 30, y: 24 }, cursor: "lead" },
  { key: "orb", at: 2200, spot: { x: ORB.x, y: ORB.y }, cursor: "lead" },
  { key: "name", at: 3500, spot: { x: 200, y: 46 }, cursor: "lead" },
  ...pills.map(({ y }, index) => ({
    key: `pill${String(index)}`,
    at: 4700 + index * 1100,
    spot: { x: 214 + index * 6, y: y + 10 },
    cursor: index < 2 ? "brief" : "ready",
  })),
  { key: "ready", at: 8200, spot: { x: 162, y: 176 }, cursor: "ready" },
];

/** Glide to each of a cursor's pieces in turn, resting on it as it lands. */
const movesFor = (cursor: string): Move[] =>
  pieces.flatMap((piece) =>
    piece.cursor === cursor
      ? [
          { glide: piece.spot, until: piece.at - 100 },
          { hold: true as const, until: piece.at + 220 },
        ]
      : []
  );

const LOOP = 18_000;

const cursors: readonly CursorScript[] = [
  {
    key: "lead",
    tone: "mint",
    label: "Grasp",
    enter: { x: -16, y: 12 },
    appear: [0, 500],
    bend: 0.14,
    moves: [
      ...movesFor("lead"),
      { glide: { x: 270, y: 28 }, until: 4800 },
      { hold: true, until: LOOP },
    ],
  },
  {
    key: "brief",
    tone: "sea",
    enter: { x: 334, y: 70 },
    appear: [3500, 4000],
    bend: -0.15,
    moves: [
      { hold: true, until: 3600 },
      ...movesFor("brief"),
      { glide: { x: 294, y: 104 }, until: 7000 },
      { hold: true, until: LOOP },
    ],
  },
  {
    key: "ready",
    tone: "lime",
    enter: { x: 334, y: 214 },
    appear: [5600, 6100],
    bend: 0.16,
    moves: [
      { hold: true, until: 5700 },
      ...movesFor("ready"),
      { glide: { x: 288, y: 194 }, until: 9600 },
      { hold: true, until: LOOP },
    ],
  },
];

/** The loop's moments beyond its pieces. */
const moments = {
  /** The orb's light comes on, and its moon starts round. */
  lit: 2500,
  /** The check is drawn. */
  tick: [8350, 8750],
  /** The finished card's sheen. */
  sheen: [9400, 11_600],
  /** When the picture starts to clear, and when it has. */
  clear: [16_800, 18_000],
  /** The moment drawn under reduced motion: finished, the cursors resting. */
  still: 12_400,
} as const;

/** An icon in the picture, drawn 8 units square from `x`, `y`. */
const Glyph = ({ icon, x, y }: { icon: IconData; x: number; y: number }) => (
  <svg
    height={8}
    overflow="visible"
    width={8}
    x={x}
    y={y}
    {...stylex.props(styles.glyph)}
  >
    <Icon icon={icon} />
  </svg>
);

/** A part's edge, mint as it lands. */
const Flash = ({
  x,
  y,
  width,
  height,
  rx,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
}) => (
  <rect
    data-flash=""
    height={height}
    rx={rx}
    width={width}
    x={x}
    y={y}
    {...stylex.props(styles.flash, styles.hairline)}
  />
);

const AgentDrawing = ({ id }: { id: string }) => (
  <>
    <defs>
      <clipPath id={`${id}-card`}>
        <rect height={184} rx={12} width={272} x={24} y={18} />
      </clipPath>
      <clipPath id={`${id}-orb-clip`}>
        <circle cx={ORB.x} cy={ORB.y} r={ORB.r} />
      </clipPath>
      <radialGradient cx="0.36" cy="0.32" id={`${id}-orb`} r="0.78">
        <stop offset="0" {...stylex.props(styles.orbStopLight)} />
        <stop offset="0.48" {...stylex.props(styles.orbStopMiddle)} />
        <stop offset="1" {...stylex.props(styles.orbStopDark)} />
      </radialGradient>
      {/* The orb's grain: a 2-unit checker of mint, dithering its shade. */}
      <pattern
        height={3}
        id={`${id}-grain`}
        patternUnits="userSpaceOnUse"
        width={3}
      >
        <rect height={1} width={1} {...stylex.props(styles.grain)} />
        <rect
          height={1}
          width={1}
          x={1.5}
          y={1.5}
          {...stylex.props(styles.grain)}
        />
      </pattern>
      <linearGradient id={`${id}-sheen`} x1="0" x2="1" y1="0" y2="0">
        <stop offset="0" stopOpacity="0" {...stylex.props(styles.sheenStop)} />
        <stop
          offset="0.5"
          stopOpacity="0.22"
          {...stylex.props(styles.sheenStop)}
        />
        <stop offset="1" stopOpacity="0" {...stylex.props(styles.sheenStop)} />
      </linearGradient>
    </defs>
    <g data-piece="card" {...stylex.props(styles.piece)}>
      <rect
        height={184}
        rx={12}
        width={272}
        x={24}
        y={18}
        {...stylex.props(styles.window, styles.hairline)}
      />
      <rect
        height={160}
        rx={9}
        width={104}
        x={36}
        y={30}
        {...stylex.props(styles.studio, styles.hairline)}
      />
      <Flash height={184} rx={12} width={272} x={24} y={18} />
    </g>
    <g data-piece="orb" {...stylex.props(styles.piece)}>
      <circle cx={ORB.x} cy={ORB.y} fill={`url(#${id}-orb)`} r={ORB.r} />
      <g clipPath={`url(#${id}-orb-clip)`} opacity={0.28}>
        <rect
          fill={`url(#${id}-grain)`}
          height={ORB.r * 1.4}
          width={ORB.r * 2}
          x={ORB.x - ORB.r}
          y={ORB.y - ORB.r * 0.4}
        />
      </g>
      <ellipse
        cx={ORB.x - 9}
        cy={ORB.y - 12}
        rx={9}
        ry={5}
        transform={`rotate(-24 ${String(ORB.x - 9)} ${String(ORB.y - 12)})`}
        {...stylex.props(styles.gleam)}
      />
      <ellipse
        cx={ORB.x}
        cy={ORB.y}
        rx={ORB.ringX}
        ry={ORB.ringY}
        transform={`rotate(${String(ORB.tilt)} ${String(ORB.x)} ${String(ORB.y)})`}
        {...stylex.props(styles.ring, styles.hairline)}
      />
      <circle
        cx={ORB.x}
        cy={ORB.y}
        data-glow=""
        r={ORB.r + 5}
        {...stylex.props(styles.glow, styles.hairline)}
      />
      <circle
        cx={ORB.x + ORB.ringX}
        cy={ORB.y}
        data-moon=""
        r={2.5}
        {...stylex.props(styles.moon)}
      />
      <rect
        height={4}
        rx={2}
        width={44}
        x={ORB.x - 22}
        y={158}
        {...stylex.props(styles.faint)}
      />
      <rect
        height={3}
        rx={1.5}
        width={28}
        x={ORB.x - 14}
        y={168}
        {...stylex.props(styles.faint)}
      />
      <Flash height={160} rx={9} width={104} x={36} y={30} />
    </g>
    <g data-piece="name" {...stylex.props(styles.piece)}>
      <rect
        height={9}
        rx={3}
        width={92}
        x={154}
        y={38}
        {...stylex.props(styles.strong)}
      />
      <rect
        height={5}
        rx={2.5}
        width={60}
        x={154}
        y={53}
        {...stylex.props(styles.faint)}
      />
      <line
        x1={154}
        x2={284}
        y1={72.5}
        y2={72.5}
        {...stylex.props(styles.divider, styles.hairline)}
      />
      <Flash height={26} rx={5} width={100} x={150} y={34} />
    </g>
    {pills.map(({ y, icon, first, second }, index) => (
      <g
        data-piece={`pill${String(index)}`}
        key={y}
        {...stylex.props(styles.piece)}
      >
        <rect
          height={20}
          rx={10}
          width={130}
          x={154}
          y={y}
          {...stylex.props(styles.surface, styles.hairline)}
        />
        <rect
          height={14}
          rx={7}
          width={14}
          x={157}
          y={y + 3}
          {...stylex.props(styles.tile)}
        />
        <Glyph icon={icon} x={160} y={y + 6} />
        <rect
          height={4}
          rx={2}
          width={first}
          x={178}
          y={y + 5}
          {...stylex.props(styles.strong)}
        />
        <rect
          height={3}
          rx={1.5}
          width={second}
          x={178}
          y={y + 12}
          {...stylex.props(styles.faint)}
        />
        <Flash height={20} rx={10} width={130} x={154} y={y} />
      </g>
    ))}
    <g data-piece="ready" {...stylex.props(styles.piece)}>
      <circle cx={162} cy={176} r={7} {...stylex.props(styles.mint)} />
      <polyline
        data-tick=""
        pathLength={1}
        points="158.6,176.2 161.2,178.6 165.6,173.4"
        {...stylex.props(styles.tick)}
      />
      <rect
        height={5}
        rx={2.5}
        width={52}
        x={175}
        y={173.5}
        {...stylex.props(styles.strong)}
      />
      <rect
        height={14}
        rx={7}
        width={38}
        x={246}
        y={169}
        {...stylex.props(styles.mint)}
      />
      <rect
        height={4}
        rx={2}
        width={20}
        x={255}
        y={174}
        {...stylex.props(styles.inkMark)}
      />
      <Flash height={18} rx={9} width={134} x={152} y={167} />
    </g>
    <g clipPath={`url(#${id}-card)`}>
      <rect
        data-sheen=""
        fill={`url(#${id}-sheen)`}
        height={184}
        width={90}
        x={0}
        y={18}
        {...stylex.props(styles.sheen)}
      />
    </g>
  </>
);

// ------------------------------------------------------------- the clock

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/** How far from `from` to `to` the clock stands, 0 to 1. */
const along = (now: number, from: number, to: number): number =>
  clamp((now - from) / Math.max(1, to - from));

/** Where one cursor's tip is at `now`. */
const cursorAt = (cursor: CursorScript, now: number): Point => {
  let at = cursor.enter;
  let start = 0;
  for (const move of cursor.moves) {
    if ("hold" in move) {
      if (now < move.until) {
        return at;
      }
    } else {
      const to = move.glide;
      if (now < move.until) {
        const dx = to.x - at.x;
        const dy = to.y - at.y;
        const { bend } = cursor;
        const one = {
          x: at.x + dx * 0.3 - dy * bend,
          y: at.y + dy * 0.3 + dx * bend,
        };
        const two = {
          x: at.x + dx * 0.75 - dy * bend * 0.4,
          y: at.y + dy * 0.75 + dx * bend * 0.4,
        };
        return bezier(
          at,
          one,
          two,
          to,
          easeInOut(along(now, start, move.until))
        );
      }
      at = to;
    }
    start = move.until;
  }
  return at;
};

/** Where the orb's moon is at `now`: round its tilted ring. */
const moonAt = (now: number): Point => {
  const turn = ((now - moments.lit) / ORBIT) * Math.PI * 2;
  const x = Math.cos(turn) * ORB.ringX;
  const y = Math.sin(turn) * ORB.ringY;
  const tilt = (ORB.tilt * Math.PI) / 180;
  return {
    x: ORB.x + x * Math.cos(tilt) - y * Math.sin(tilt),
    y: ORB.y + x * Math.sin(tilt) + y * Math.cos(tilt),
  };
};

/** The light's stops as they resolve here, as red, green and blue. */
const rampOf = (
  element: HTMLElement
): (readonly [number, number, number])[] | undefined => {
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const pen = probe.getContext("2d", { willReadFrequently: true });
  if (pen === null) {
    return undefined;
  }
  const style = getComputedStyle(element);
  return RAMP.map((stop) => {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle =
      style.getPropertyValue(`--damsko-brand-${stop}`).trim() || "#000";
    pen.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = pen.getImageData(0, 0, 1, 1).data;
    return [r, g, b] as const;
  });
};

/** Each part grown into its place once its moment has come, its edge flashing mint as it lands. */
const showPieces = (
  now: number,
  shown: readonly { piece: Piece; element: SVGGElement | null }[]
): void => {
  for (const { piece, element } of shown) {
    if (element === null) {
      continue;
    }
    const grown = easeOut(along(now, piece.at, piece.at + 420));
    element.style.opacity = String(grown);
    element.style.transform = `translateY(${String((1 - grown) * 3)}px) scale(${String(0.95 + 0.05 * grown)})`;
    const flash = element.querySelector<SVGElement>(":scope > [data-flash]");
    if (flash !== null) {
      const fading =
        now < piece.at ? 0 : 1 - along(now, piece.at, piece.at + 1050);
      flash.style.strokeOpacity = String(fading);
    }
  }
};

/**
 * Plays the agent taking form in `scene`, with the field on `field`: a frame at a time while it is
 * in view and the tab is seen, or once, finished, when `still`. Hands back how to stop it.
 */
const play = (
  field: HTMLCanvasElement,
  scene: HTMLDivElement,
  still: boolean
): (() => void) => {
  const pen = field.getContext("2d");
  const ramp = pen === null ? undefined : rampOf(field);
  const pane = field.parentElement ?? scene;
  const all = scene.querySelector<SVGGElement>("[data-all]");
  const sheen = scene.querySelector<SVGElement>("[data-sheen]");
  const glow = scene.querySelector<SVGElement>("[data-glow]");
  const moon = scene.querySelector<SVGElement>("[data-moon]");
  const tick = scene.querySelector<SVGElement>("[data-tick]");
  const moving = cursors.map((spec) => ({
    spec,
    element: scene.querySelector<HTMLElement>(`[data-cursor="${spec.key}"]`),
    arrow: scene.querySelector<SVGElement>(`[data-arrow="${spec.key}"]`),
    halo: { x: 0, y: 0, strength: 0 },
  }));
  const shown = pieces.map((piece) => ({
    piece,
    element: scene.querySelector<SVGGElement>(`[data-piece="${piece.key}"]`),
  }));

  // Where the scene sits in the pane, where the picture sits in the scene, and the field's cells.
  let scale = 1;
  let sceneX = 0;
  let sceneY = 0;
  let left = 0;
  let top = 0;
  let sceneWide = 0;
  let sceneHigh = 0;
  let cols = 0;
  let rowsOf = 0;
  let picture: ImageData | undefined;
  const measure = (): void => {
    const box = scene.getBoundingClientRect();
    const room = pane.getBoundingClientRect();
    scale = Math.min(box.width / WIDE, box.height / HIGH) || 1;
    sceneWide = box.width;
    sceneHigh = box.height;
    sceneX = box.left - room.left;
    sceneY = box.top - room.top;
    left = (box.width - WIDE * scale) / 2;
    top = (box.height - HIGH * scale) / 2;
    cols = Math.max(1, Math.ceil(room.width / CELL));
    rowsOf = Math.max(1, Math.ceil(room.height / CELL));
    if (pen !== null && (field.width !== cols || field.height !== rowsOf)) {
      field.width = cols;
      field.height = rowsOf;
      field.style.width = `${String(cols * CELL)}px`;
      field.style.height = `${String(rowsOf * CELL)}px`;
      picture = pen.createImageData(cols, rowsOf);
    }
  };

  // The lantern round the person's pointer.
  const lantern = { x: 0, y: 0, strength: 0, to: 0 };

  /**
   * The dithered field at `time` (ms, always running on, never looping):
   * deep night, warped emerald silk, blueprint grid points that catch the
   * light, soft halos under each cursor, and the pointer's lantern.
   */
  const drawField = (time: number): void => {
    if (pen === null || ramp === undefined || picture === undefined) {
      return;
    }
    const { data } = picture;
    const lanternX = lantern.x / CELL;
    const lanternY = lantern.y / CELL;
    const haloReach = 1 / (9.5 * 9.5);
    const lanternReach = 1 / (16 * 16);
    const drift = time * 0.00016;
    const phase = 0.7;
    const last = ramp.length - 1;
    const halos = moving
      .filter(({ halo }) => halo.strength > 0.02)
      .map(({ halo }) => ({
        x: halo.x / CELL,
        y: halo.y / CELL,
        strength: halo.strength,
      }));

    for (let y = 0; y < rowsOf; y += 1) {
      const down = y / rowsOf;
      const dy = down - 0.52;
      const warpY = Math.sin(down * 2.8 - drift * 0.9 + phase) * 0.45;
      const isRowGrid = y % 6 === 0;
      for (let x = 0; x < cols; x += 1) {
        const across = x / cols;
        const dx = across - 0.5;
        // Two counter-flowing curtains of silk, warped into each other.
        const warpX = Math.cos(across * 3.1 + drift * 0.65) * 0.35;
        const ribbonA = Math.sin(
          (across + warpY) * 3.6 + down * 1.9 + drift * 1.35 + phase
        );
        const ribbonB = Math.sin(
          across * 5.4 - (down + warpX) * 3.1 - drift * 1.1 + 1.7
        );
        const curtain =
          Math.max(0, ribbonA * 0.65 + ribbonB * 0.45 + 0.15) *
          (0.45 + 0.65 * down);
        const vignette = Math.max(0.35, 1 - (dx * dx * 1.15 + dy * dy * 1.35));
        let light = 0.03 + curtain * 0.24 * vignette;
        // Blueprint grid points catch the silk and the halos.
        if (isRowGrid && x % 6 === 0) {
          light += 0.075 + curtain * 0.08;
        }
        for (const halo of halos) {
          const hx = x - halo.x;
          const hy = y - halo.y;
          light +=
            halo.strength * 0.28 * Math.exp(-(hx * hx + hy * hy) * haloReach);
        }
        if (lantern.strength > 0.01) {
          const lx = x - lanternX;
          const ly = y - lanternY;
          light +=
            lantern.strength *
            0.26 *
            Math.exp(-(lx * lx + ly * ly) * lanternReach);
        }
        const level = Math.min(last, Math.max(0, light * last * 1.28));
        const low = Math.floor(level);
        const stop =
          ramp[level - low > bayerAt(x, y) ? Math.min(last, low + 1) : low];
        const at = (y * cols + x) * 4;
        data[at] = stop?.[0] ?? 0;
        data[at + 1] = stop?.[1] ?? 0;
        data[at + 2] = stop?.[2] ?? 0;
        data[at + 3] = 255;
      }
    }
    pen.putImageData(picture, 0, 0);
  };

  /** The picture as it stands at `now` in the loop. */
  const drawScene = (now: number): void => {
    const clearing = 1 - along(now, moments.clear[0], moments.clear[1]);
    if (all !== null) {
      all.style.opacity = String(clearing);
    }
    showPieces(now, shown);
    const lit = along(now, moments.lit, moments.lit + 600);
    if (glow !== null) {
      // The orb's light comes on bright, then settles to a soft rim.
      glow.style.opacity = String(
        lit * (0.3 + 0.7 * (1 - along(now, moments.lit, moments.lit + 1400)))
      );
    }
    if (moon !== null) {
      const at = moonAt(now);
      moon.setAttribute("cx", String(at.x));
      moon.setAttribute("cy", String(at.y));
      moon.style.opacity = String(lit);
    }
    tick?.style.setProperty(
      "stroke-dashoffset",
      String(1 - easeOut(along(now, moments.tick[0], moments.tick[1])))
    );
    if (sheen !== null) {
      const swept = along(now, moments.sheen[0], moments.sheen[1]);
      sheen.setAttribute("x", String(-90 + easeInOut(swept) * (WIDE + 90)));
      sheen.style.opacity = swept > 0 && swept < 1 ? "1" : "0";
    }
    for (const { spec, element, arrow, halo } of moving) {
      const tip = cursorAt(spec, now);
      const seen = along(now, spec.appear[0], spec.appear[1]) * clearing;
      const room = spec.label === undefined ? COMPANION_ROOM : CURSOR_ROOM;
      const x = Math.round(
        Math.max(4, Math.min(left + tip.x * scale, sceneWide - room.wide))
      );
      const y = Math.round(
        Math.max(4, Math.min(top + tip.y * scale, sceneHigh - room.high))
      );
      if (element !== null) {
        element.style.opacity = String(seen);
        element.style.transform = `translate3d(${String(x)}px, ${String(y)}px, 0)`;
      }
      if (arrow !== null) {
        const pressing = pieces.some(
          (piece) => piece.cursor === spec.key && Math.abs(now - piece.at) < 140
        );
        arrow.style.transform = pressing ? "scale(0.86)" : "scale(1)";
      }
      halo.x = sceneX + x + 6;
      halo.y = sceneY + y + 10;
      halo.strength = seen;
    }
  };

  let clock: number = moments.still;
  const draw = (): void => {
    drawScene(clock % LOOP);
    drawField(clock);
  };
  const refit = (): void => {
    measure();
    draw();
  };
  measure();
  const resized =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          refit();
        })
      : undefined;
  resized?.observe(pane);

  if (still) {
    draw();
    return () => {
      resized?.disconnect();
    };
  }

  clock = 0;
  let frame = 0;
  let last = 0;
  let inView = true;
  let running = false;
  const step = (now: number): void => {
    const gap = last === 0 ? 16 : Math.min(50, now - last);
    last = now;
    clock += gap;
    lantern.strength +=
      (lantern.to - lantern.strength) * Math.min(1, gap / 220);
    draw();
    frame = requestAnimationFrame(step);
  };
  const decide = (): void => {
    const wanted = inView && document.visibilityState === "visible";
    if (wanted === running) {
      return;
    }
    running = wanted;
    if (wanted) {
      last = 0;
      frame = requestAnimationFrame(step);
    } else {
      cancelAnimationFrame(frame);
    }
  };
  const seen =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => {
          inView = entry?.isIntersecting ?? true;
          decide();
        })
      : undefined;
  seen?.observe(pane);
  const point = (event: PointerEvent): void => {
    const room = pane.getBoundingClientRect();
    lantern.x = event.clientX - room.left;
    lantern.y = event.clientY - room.top;
    lantern.to = 1;
  };
  const away = (): void => {
    lantern.to = 0;
  };
  pane.addEventListener("pointermove", point);
  pane.addEventListener("pointerleave", away);
  document.addEventListener("visibilitychange", decide);
  draw();
  decide();
  return () => {
    cancelAnimationFrame(frame);
    seen?.disconnect();
    resized?.disconnect();
    pane.removeEventListener("pointermove", point);
    pane.removeEventListener("pointerleave", away);
    document.removeEventListener("visibilitychange", decide);
  };
};

// ------------------------------------------------------------- the stage

const stillQuery = "(prefers-reduced-motion: reduce)";

/** Whether the person asked for less motion; still where it cannot be asked. */
const useStillHere = (): boolean =>
  useSyncExternalStore(
    (changed) => {
      if (typeof matchMedia !== "function") {
        return () => {
          // Nothing to stop listening to.
        };
      }
      const query = matchMedia(stillQuery);
      query.addEventListener("change", changed);
      return () => {
        query.removeEventListener("change", changed);
      };
    },
    () => typeof matchMedia !== "function" || matchMedia(stillQuery).matches,
    () => true
  );

/** The cursor's arrow, in its own viewBox, drawn petite on the stage. */
const arrowViewWide =
  Math.max(...arrowCells.map((row) => row.length)) * arrowCell;
const arrowViewHigh = arrowCells.length * arrowCell;
const arrowDrawWide = Math.round(arrowViewWide * ARROW_SCALE);
const arrowDrawHigh = Math.round(arrowViewHigh * ARROW_SCALE);

const cursorToneStyle = {
  mint: styles.cursorMint,
  sea: styles.cursorSea,
  lime: styles.cursorLime,
} as const;

/**
 * The pane's picture on the empty Agents page: the dithered field behind the pane, and three
 * petite pixel cursors giving an agent its identity in the room it is given.
 */
export const AgentStartStage = () => {
  const id = useId().replaceAll(/[^\w-]/gu, "");
  const still = useStillHere();
  const [field, setField] = useState<HTMLCanvasElement | null>(null);
  const [scene, setScene] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (field === null || scene === null) {
      return () => {
        // Nothing started.
      };
    }
    return play(field, scene, still);
  }, [field, scene, still]);
  return (
    <>
      <canvas
        aria-hidden="true"
        ref={setField}
        {...stylex.props(styles.field)}
      />
      <div aria-hidden="true" ref={setScene} {...stylex.props(styles.scene)}>
        <svg
          preserveAspectRatio="xMidYMid meet"
          viewBox={`0 0 ${String(WIDE)} ${String(HIGH)}`}
          {...stylex.props(styles.drawing)}
        >
          <g data-all="">
            <AgentDrawing id={id} />
          </g>
        </svg>
        {cursors.map((cursor) => (
          <div
            data-cursor={cursor.key}
            key={cursor.key}
            {...stylex.props(styles.cursor, cursorToneStyle[cursor.tone])}
          >
            <svg
              data-arrow={cursor.key}
              height={arrowDrawHigh}
              viewBox={`0 0 ${String(arrowViewWide)} ${String(arrowViewHigh)}`}
              width={arrowDrawWide}
              {...stylex.props(styles.arrow)}
            >
              <Arrow />
            </svg>
            {cursor.label === undefined ? null : (
              <span {...stylex.props(styles.tag)}>{cursor.label}</span>
            )}
          </div>
        ))}
      </div>
    </>
  );
};
