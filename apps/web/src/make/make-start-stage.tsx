import type { ChatPlanKind } from "@grasp-os/shared/chat";
import {
  CircleCheckIcon,
  Icon,
  InboxIcon,
  MailIcon,
  SendIcon,
  SparklesIcon,
  TrendingUpIcon,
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

// The picture beside the empty Apps and Workflows start (make-start.tsx):
// what the page is for, shown being done. On a rich Bayer-dithered field
// of drifting emerald silk and blueprint dots, three small pixel cursors
// collaborate at a calm, unhurried pace—building a mini App piece by piece
// (frame, header, three KPI cards, four rows) or laying out and wiring a
// workflow (trigger, AI step, two branches) and sending a run pulse down
// its wires. Each cursor casts a gentle halo in the dithered field, which
// also wakes softly round the user's pointer. The picture holds nothing to
// translate: every part is a shape, and the lead cursor carries only the
// product name.
//
// One clock drives it all. Runs only while in view and the tab is visible;
// under reduced motion it draws once, finished, with the cursors resting.

/** The picture's own measure: its parts are drawn in these units, scaled to fit the pane. */
const WIDE = 320;
const HIGH = 220;

/** Scale applied to the onboarding pixel arrow so cursors read crisp and petite here. */
const ARROW_SCALE = 0.68;

/** The room a labelled cursor takes below and after its tip, in CSS pixels. */
const CURSOR_ROOM = { wide: 52, high: 32 } as const;
const COMPANION_ROOM = { wide: 18, high: 20 } as const;

/** A field cell's side, in CSS pixels. */
const CELL = 4;

/** The light's stops the field is dithered between, darkest first. */
const RAMP = ["night", "ink", "pine", "mint", "sea"] as const;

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
  // The room the picture is drawn in: the pane's own, or above its figures when it has them.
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
    [iconVars.stroke]: "2",
  },
  smallGlyph: {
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
  sea: { fill: colors.brandSea },
  lime: { fill: colors.brandLime },
  pine: { fill: colors.brandPine },
  amber: {
    fill: `color-mix(in oklab, ${colors.warning} 70%, ${colors.brandPaper})`,
  },
  inkMark: { fill: colors.brandInk },
  line: {
    fill: "none",
    stroke: colors.brandMint,
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  wire: {
    fill: "none",
    stroke: `color-mix(in oklab, ${colors.brandSea} 55%, transparent)`,
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeDasharray: "1 1",
    strokeDashoffset: 1,
  },
  run: {
    fill: "none",
    stroke: colors.brandLime,
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeDasharray: "1 1",
    strokeDashoffset: 1,
  },
  pulse: { fill: colors.brandLime, opacity: 0 },
  port: {
    fill: colors.brandNight,
    stroke: `color-mix(in oklab, ${colors.brandSea} 70%, transparent)`,
    strokeWidth: 1.25,
  },
  idle: { fill: colors.brandPine },
  lit: { fill: colors.brandLime, opacity: 0 },
  ring: {
    fill: "none",
    stroke: colors.brandLime,
    strokeWidth: 1.25,
    opacity: 0,
    transformBox: "fill-box",
    transformOrigin: "center",
  },
  glow: {
    fill: "none",
    stroke: colors.brandMint,
    strokeWidth: 1,
    opacity: 0,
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

/** A wire between two ports, as a curve's four points. */
type Wire = readonly [Point, Point, Point, Point];

/** One move of a cursor, ending at `until`: a glide to a spot, a pause, or a wire drawn behind it. */
type Move =
  | { glide: Point; until: number }
  | { hold: true; until: number }
  | { drag: Wire; until: number };

/** One cursor's identity and choreography across the loop. */
interface CursorScript {
  key: string;
  tone: CursorTone;
  label?: string;
  /** Where the cursor enters from. */
  enter: Point;
  /** When the cursor fades in (ms). */
  appear: readonly [number, number];
  /** Curve direction multiplier so neighbouring cursors arc gracefully apart. */
  bend: number;
  moves: readonly Move[];
}

/** What happens to a wire: drawn from `drawn[0]` to `drawn[1]`, run from `run[0]` to `run[1]`. */
interface WireTimes {
  key: string;
  wire: Wire;
  drawn: readonly [number, number];
  run: readonly [number, number];
}

/** One picture's whole script: its parts, its cursors' paths and the loop's moments. */
interface Script {
  pieces: readonly Piece[];
  cursors: readonly CursorScript[];
  wires: readonly WireTimes[];
  /** When each node's light comes on in the run, by key. */
  lit: Readonly<Record<string, number>>;
  /** The finished picture's sheen: from, to. */
  sheen?: readonly [number, number];
  /** When the picture starts to clear, and when it has. */
  clear: readonly [number, number];
  /** The loop's length. */
  loop: number;
  /** The moment drawn under reduced motion: finished, the cursors resting. */
  still: number;
}

// ---------------------------------------------------------------- the App

const kpiX = [36, 122, 208] as const;
const rowY = [104, 128, 152, 176] as const;

/** Glide to each piece in turn, resting deliberately on it as it lands. */
const movesFor = (pieces: readonly Piece[]): Move[] =>
  pieces.flatMap((piece) => [
    { glide: piece.spot, until: piece.at - 100 },
    { hold: true as const, until: piece.at + 220 },
  ]);

const appFramePieces: readonly Piece[] = [
  { key: "frame", at: 950, spot: { x: 32, y: 22 }, cursor: "lead" },
  { key: "brand", at: 2150, spot: { x: 52, y: 30 }, cursor: "lead" },
  { key: "action", at: 3500, spot: { x: 262, y: 30 }, cursor: "lead" },
];

const appKpiPieces: readonly Piece[] = kpiX.map((x, index) => ({
  key: `kpi${String(index)}`,
  at: 2900 + index * 1250,
  spot: { x: x + 38, y: 74 },
  cursor: "metrics",
}));

const appRowPieces: readonly Piece[] = rowY.map((y, index) => ({
  key: `row${String(index)}`,
  at: 4700 + index * 1150,
  spot: { x: 102 + index * 18, y: y + 11 },
  cursor: "rows",
}));

const appScript: Script = {
  pieces: [...appFramePieces, ...appKpiPieces, ...appRowPieces],
  cursors: [
    {
      key: "lead",
      tone: "mint",
      label: "Grasp",
      enter: { x: -16, y: 12 },
      appear: [0, 500],
      bend: 0.14,
      moves: [
        ...movesFor(appFramePieces),
        { glide: { x: 268, y: 36 }, until: 4900 },
        { hold: true, until: 19_200 },
      ],
    },
    {
      key: "metrics",
      tone: "sea",
      enter: { x: 332, y: 58 },
      appear: [1550, 2100],
      bend: -0.15,
      moves: [
        { hold: true, until: 1650 },
        ...movesFor(appKpiPieces),
        { glide: { x: 286, y: 78 }, until: 7000 },
        { hold: true, until: 19_200 },
      ],
    },
    {
      key: "rows",
      tone: "lime",
      enter: { x: 334, y: 204 },
      appear: [3300, 3850],
      bend: 0.16,
      moves: [
        { hold: true, until: 3400 },
        ...movesFor(appRowPieces),
        { glide: { x: 280, y: 186 }, until: 9900 },
        { hold: true, until: 19_200 },
      ],
    },
  ],
  wires: [],
  lit: {},
  sheen: [10_500, 12_700],
  clear: [17_000, 18_200],
  loop: 19_200,
  still: 13_800,
};

/** Three figures across the top of the small App: an icon, a number, a line of how it went. */
const kpis: readonly { icon: IconData; bar: number; trend: string }[] = [
  { icon: TrendingUpIcon, bar: 34, trend: "0,10 5,8 10,9 15,5 22,2" },
  { icon: InboxIcon, bar: 26, trend: "bars" },
  { icon: CircleCheckIcon, bar: 38, trend: "0,6 6,8 11,4 16,6 22,1" },
];

/** Four rows: the length of their two lines, and where each stands. */
const rows: readonly {
  first: number;
  second: number;
  middle: number;
  status: "mint" | "amber" | "lime";
  avatar: "sea" | "mint" | "lime" | "pine";
}[] = [
  { first: 64, second: 38, middle: 40, status: "mint", avatar: "sea" },
  { first: 52, second: 44, middle: 30, status: "amber", avatar: "lime" },
  { first: 72, second: 30, middle: 36, status: "lime", avatar: "mint" },
  { first: 46, second: 40, middle: 26, status: "mint", avatar: "pine" },
];

/** An icon in the picture, drawn at its holder's size from `x`, `y`. */
const Glyph = ({
  icon,
  x,
  y,
  small = false,
}: {
  icon: IconData;
  x: number;
  y: number;
  small?: boolean;
}) => (
  <svg
    height={small ? 8 : 10}
    overflow="visible"
    width={small ? 8 : 10}
    x={x}
    y={y}
    {...stylex.props(small ? styles.smallGlyph : styles.glyph)}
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

const AppDrawing = ({ id }: { id: string }) => (
  <>
    <defs>
      <clipPath id={`${id}-window`}>
        <rect height={188} rx={10} width={272} x={24} y={16} />
      </clipPath>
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
    <g data-piece="frame" {...stylex.props(styles.piece)}>
      <rect
        height={188}
        rx={10}
        width={272}
        x={24}
        y={16}
        {...stylex.props(styles.window, styles.hairline)}
      />
      <line
        x1={24}
        x2={296}
        y1={42.5}
        y2={42.5}
        {...stylex.props(styles.divider, styles.hairline)}
      />
      <Flash height={188} rx={10} width={272} x={24} y={16} />
    </g>
    <g data-piece="brand" {...stylex.props(styles.piece)}>
      <rect
        height={10}
        rx={3}
        width={10}
        x={36}
        y={24}
        {...stylex.props(styles.mint)}
      />
      <rect
        height={6}
        rx={3}
        width={54}
        x={52}
        y={26}
        {...stylex.props(styles.strong)}
      />
      <rect
        height={4}
        rx={2}
        width={30}
        x={112}
        y={27}
        {...stylex.props(styles.faint)}
      />
      <Flash height={16} rx={5} width={112} x={33} y={21} />
    </g>
    <g data-piece="action" {...stylex.props(styles.piece)}>
      <rect
        height={14}
        rx={7}
        width={38}
        x={246}
        y={22}
        {...stylex.props(styles.mint)}
      />
      <rect
        height={4}
        rx={2}
        width={20}
        x={255}
        y={27}
        {...stylex.props(styles.inkMark)}
      />
      <Flash height={14} rx={7} width={38} x={246} y={22} />
    </g>
    {kpis.map(({ icon, bar, trend }, index) => {
      const x = kpiX[index] ?? 0;
      return (
        <g
          data-piece={`kpi${String(index)}`}
          key={x}
          {...stylex.props(styles.piece)}
        >
          <rect
            height={42}
            rx={6}
            width={76}
            x={x}
            y={52}
            {...stylex.props(styles.surface, styles.hairline)}
          />
          <rect
            height={14}
            rx={4}
            width={14}
            x={x + 7}
            y={59}
            {...stylex.props(styles.tile)}
          />
          <Glyph icon={icon} small x={x + 10} y={62} />
          <rect
            height={7}
            rx={2}
            width={bar}
            x={x + 7}
            y={79}
            {...stylex.props(styles.strong)}
          />
          {trend === "bars" ? (
            [6, 9, 5, 11].map((tall, bit) => (
              <rect
                height={tall}
                key={bit}
                rx={1}
                width={3}
                x={x + 50 + bit * 5}
                y={86 - tall}
                {...stylex.props(styles.mint)}
              />
            ))
          ) : (
            <polyline
              points={trend}
              transform={`translate(${String(x + 47)} 75)`}
              {...stylex.props(styles.line)}
            />
          )}
          <Flash height={42} rx={6} width={76} x={x} y={52} />
        </g>
      );
    })}
    {rows.map(({ first, second, middle, status, avatar }, index) => {
      const y = rowY[index] ?? 0;
      return (
        <g
          data-piece={`row${String(index)}`}
          key={y}
          {...stylex.props(styles.piece)}
        >
          <rect
            height={20}
            rx={5}
            width={248}
            x={36}
            y={y}
            {...stylex.props(styles.surface, styles.hairline)}
          />
          <circle cx={48} cy={y + 10} r={5} {...stylex.props(styles[avatar])} />
          <rect
            height={4}
            rx={2}
            width={first}
            x={60}
            y={y + 5}
            {...stylex.props(styles.strong)}
          />
          <rect
            height={3}
            rx={1.5}
            width={second}
            x={60}
            y={y + 12}
            {...stylex.props(styles.faint)}
          />
          <rect
            height={4}
            rx={2}
            width={middle}
            x={164}
            y={y + 8}
            {...stylex.props(styles.faint)}
          />
          <rect
            height={10}
            rx={5}
            width={30}
            x={246}
            y={y + 5}
            {...stylex.props(styles[status])}
          />
          <Flash height={20} rx={5} width={248} x={36} y={y} />
        </g>
      );
    })}
    <g clipPath={`url(#${id}-window)`}>
      <rect
        data-sheen=""
        fill={`url(#${id}-sheen)`}
        height={188}
        width={90}
        x={0}
        y={16}
        {...stylex.props(styles.sheen)}
      />
    </g>
  </>
);

// ----------------------------------------------------------- the workflow

/** A node's place: its top left corner. Every node is as large as the others. */
const NODE = { wide: 72, high: 36 } as const;

const nodes: readonly { key: string; x: number; y: number; icon: IconData }[] =
  [
    { key: "trigger", x: 12, y: 92, icon: MailIcon },
    { key: "step", x: 124, y: 92, icon: SparklesIcon },
    { key: "check", x: 236, y: 40, icon: CircleCheckIcon },
    { key: "send", x: 236, y: 144, icon: SendIcon },
  ];

const centreOf = (key: string): Point => {
  const node = nodes.find((each) => each.key === key);
  return {
    x: (node?.x ?? 0) + NODE.wide / 2,
    y: (node?.y ?? 0) + NODE.high / 2 + 2,
  };
};

const wireIn: Wire = [
  { x: 84, y: 110 },
  { x: 100, y: 110 },
  { x: 108, y: 110 },
  { x: 124, y: 110 },
];
const wireUp: Wire = [
  { x: 196, y: 110 },
  { x: 222, y: 110 },
  { x: 210, y: 58 },
  { x: 236, y: 58 },
];
const wireDown: Wire = [
  { x: 196, y: 110 },
  { x: 222, y: 110 },
  { x: 210, y: 162 },
  { x: 236, y: 162 },
];

const pathOf = ([a, b, c, d]: Wire): string =>
  `M${String(a.x)} ${String(a.y)}C${String(b.x)} ${String(b.y)} ${String(c.x)} ${String(c.y)} ${String(d.x)} ${String(d.y)}`;

const workflowScript: Script = {
  pieces: [
    { key: "trigger", at: 1150, spot: centreOf("trigger"), cursor: "lead" },
    { key: "step", at: 3650, spot: centreOf("step"), cursor: "lead" },
    { key: "check", at: 6300, spot: centreOf("check"), cursor: "upper" },
    { key: "send", at: 7550, spot: centreOf("send"), cursor: "lower" },
  ],
  cursors: [
    {
      key: "lead",
      tone: "mint",
      label: "Grasp",
      enter: { x: -16, y: 158 },
      appear: [0, 500],
      bend: 0.14,
      moves: [
        { glide: centreOf("trigger"), until: 1050 },
        { hold: true, until: 1450 },
        { glide: wireIn[0], until: 1950 },
        { drag: wireIn, until: 3000 },
        { glide: centreOf("step"), until: 3550 },
        { hold: true, until: 3900 },
        { glide: { x: 110, y: 162 }, until: 5200 },
        { hold: true, until: 19_200 },
      ],
    },
    {
      key: "upper",
      tone: "sea",
      enter: { x: 290, y: -10 },
      appear: [3400, 3950],
      bend: -0.15,
      moves: [
        { hold: true, until: 3550 },
        { glide: wireUp[0], until: 4450 },
        { drag: wireUp, until: 5650 },
        { glide: centreOf("check"), until: 6200 },
        { hold: true, until: 6550 },
        { glide: { x: 288, y: 26 }, until: 7800 },
        { hold: true, until: 19_200 },
      ],
    },
    {
      key: "lower",
      tone: "lime",
      enter: { x: 300, y: 224 },
      appear: [4650, 5200],
      bend: 0.15,
      moves: [
        { hold: true, until: 4800 },
        { glide: wireDown[0], until: 5700 },
        { drag: wireDown, until: 6900 },
        { glide: centreOf("send"), until: 7450 },
        { hold: true, until: 7800 },
        { glide: { x: 292, y: 192 }, until: 9000 },
        { hold: true, until: 19_200 },
      ],
    },
  ],
  wires: [
    { key: "in", wire: wireIn, drawn: [1950, 3000], run: [9300, 10_400] },
    { key: "up", wire: wireUp, drawn: [4450, 5650], run: [10_650, 11_950] },
    {
      key: "down",
      wire: wireDown,
      drawn: [5700, 6900],
      run: [10_650, 11_950],
    },
  ],
  lit: { trigger: 9100, step: 10_400, check: 11_950, send: 11_950 },
  clear: [17_000, 18_200],
  loop: 19_200,
  still: 14_200,
};

const WorkflowDrawing = () => (
  <>
    {workflowScript.wires.map(({ key, wire }) => (
      <g key={key}>
        <path
          d={pathOf(wire)}
          data-wire={key}
          pathLength={1}
          {...stylex.props(styles.wire)}
        />
        <path
          d={pathOf(wire)}
          data-run={key}
          pathLength={1}
          {...stylex.props(styles.run)}
        />
        <circle data-pulse={key} r={3} {...stylex.props(styles.pulse)} />
      </g>
    ))}
    {nodes.map(({ key, x, y, icon }) => (
      <g data-piece={key} key={key} {...stylex.props(styles.piece)}>
        <rect
          height={NODE.high}
          rx={8}
          width={NODE.wide}
          x={x}
          y={y}
          {...stylex.props(styles.surface, styles.hairline)}
        />
        <rect
          data-glow={key}
          height={NODE.high}
          rx={8}
          width={NODE.wide}
          x={x}
          y={y}
          {...stylex.props(styles.glow, styles.hairline)}
        />
        <rect
          height={18}
          rx={5}
          width={18}
          x={x + 8}
          y={y + 9}
          {...stylex.props(styles.tile)}
        />
        <Glyph icon={icon} x={x + 12} y={y + 13} />
        <rect
          height={5}
          rx={2.5}
          width={28}
          x={x + 32}
          y={y + 11}
          {...stylex.props(styles.strong)}
        />
        <rect
          height={3}
          rx={1.5}
          width={20}
          x={x + 32}
          y={y + 21}
          {...stylex.props(styles.faint)}
        />
        <circle
          cx={x + NODE.wide - 8}
          cy={y + 8}
          r={2.5}
          {...stylex.props(styles.idle)}
        />
        <circle
          cx={x + NODE.wide - 8}
          cy={y + 8}
          data-lit={key}
          r={2.5}
          {...stylex.props(styles.lit)}
        />
        <circle
          cx={x + NODE.wide - 8}
          cy={y + 8}
          data-ring={key}
          r={2.5}
          {...stylex.props(styles.ring, styles.hairline)}
        />
        {key === "trigger" ? null : (
          <circle
            cx={x}
            cy={y + NODE.high / 2}
            r={2.25}
            {...stylex.props(styles.port)}
          />
        )}
        {key === "check" || key === "send" ? null : (
          <circle
            cx={x + NODE.wide}
            cy={y + NODE.high / 2}
            r={2.25}
            {...stylex.props(styles.port)}
          />
        )}
        <Flash height={NODE.high} rx={8} width={NODE.wide} x={x} y={y} />
      </g>
    ))}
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
    } else if ("drag" in move) {
      const [a, b, c, d] = move.drag;
      if (now < move.until) {
        return bezier(a, b, c, d, easeInOut(along(now, start, move.until)));
      }
      at = d;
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

/** A part of the picture, found in the drawing. */
interface Shown {
  piece: Piece;
  element: SVGGElement | null;
}

/** Each part grown into its place once its moment has come, its edge flashing mint as it lands. */
const showPieces = (now: number, pieces: readonly Shown[]): void => {
  for (const { piece, element } of pieces) {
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

/** A wire and its run, found in the drawing. */
interface ShownWire {
  times: WireTimes;
  drawn: SVGElement | null;
  run: SVGElement | null;
  pulse: SVGElement | null;
}

/** Each wire drawn behind the cursor, then run: a pulse along it, lighting it as it goes. */
const showWires = (now: number, wires: readonly ShownWire[]): void => {
  for (const { times, drawn, run, pulse } of wires) {
    const laid = along(now, times.drawn[0], times.drawn[1]);
    drawn?.style.setProperty("stroke-dashoffset", String(1 - laid));
    drawn?.style.setProperty("opacity", laid > 0 ? "1" : "0");
    const ran = along(now, times.run[0], times.run[1]);
    run?.style.setProperty("stroke-dashoffset", String(1 - ran));
    run?.style.setProperty("opacity", ran > 0 ? "1" : "0");
    if (pulse !== null) {
      const [a, b, c, d] = times.wire;
      const point = bezier(a, b, c, d, ran);
      pulse.setAttribute("cx", String(point.x));
      pulse.setAttribute("cy", String(point.y));
      pulse.style.opacity = ran > 0 && ran < 1 ? "1" : "0";
    }
  }
};

/** A node's light, found in the drawing. */
interface ShownLight {
  at: number;
  lit: SVGElement | null;
  ring: SVGElement | null;
  glow: SVGElement | null;
}

/** Each node's light coming on as the run reaches it, with a ring going out from it. */
const showLights = (now: number, lights: readonly ShownLight[]): void => {
  for (const { at, lit, ring, glow } of lights) {
    const on = along(now, at, at + 260);
    if (lit !== null) {
      lit.style.opacity = String(on);
    }
    if (ring !== null) {
      const ping = along(now, at, at + 950);
      ring.style.opacity = String(ping > 0 && ping < 1 ? 1 - ping : 0);
      ring.style.transform = `scale(${String(1 + ping * 1.9)})`;
    }
    if (glow !== null) {
      glow.style.opacity = String(
        on * (0.35 + 0.65 * (1 - along(now, at, at + 1150)))
      );
    }
  }
};

/** A light that eases towards where it is going. */
interface Lamp {
  x: number;
  y: number;
  strength: number;
}

/**
 * Plays `script` on the picture in `scene`, with the field on `field`: a frame at a time while it
 * is in view and the tab is seen, or once, finished, when `still`. Hands back how to stop it.
 */
const play = (
  field: HTMLCanvasElement,
  scene: HTMLDivElement,
  script: Script,
  still: boolean,
  teal: boolean
): (() => void) => {
  const pen = field.getContext("2d");
  const ramp = pen === null ? undefined : rampOf(field);
  const pane = field.parentElement ?? scene;
  const all = scene.querySelector<SVGGElement>("[data-all]");
  const sheen = scene.querySelector<SVGElement>("[data-sheen]");
  const cursors = script.cursors.map((spec) => ({
    spec,
    element: scene.querySelector<HTMLElement>(`[data-cursor="${spec.key}"]`),
    arrow: scene.querySelector<SVGElement>(`[data-arrow="${spec.key}"]`),
    halo: { x: 0, y: 0, strength: 0 },
  }));
  const pieces = script.pieces.map((piece) => ({
    piece,
    element: scene.querySelector<SVGGElement>(`[data-piece="${piece.key}"]`),
  }));
  const wires = script.wires.map((times) => ({
    times,
    drawn: scene.querySelector<SVGElement>(`[data-wire="${times.key}"]`),
    run: scene.querySelector<SVGElement>(`[data-run="${times.key}"]`),
    pulse: scene.querySelector<SVGElement>(`[data-pulse="${times.key}"]`),
  }));
  const lights = Object.entries(script.lit).map(([key, at]) => ({
    at,
    lit: scene.querySelector<SVGElement>(`[data-lit="${key}"]`),
    ring: scene.querySelector<SVGElement>(`[data-ring="${key}"]`),
    glow: scene.querySelector<SVGElement>(`[data-glow="${key}"]`),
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

  // The lantern round the user's pointer.
  const lantern: Lamp & { to: number } = { x: 0, y: 0, strength: 0, to: 0 };

  /**
   * The dithered field at `time` (ms, always running on, never looping):
   * deep night, warped emerald aurora silk, blueprint grid intersections that
   * catch the light, soft halos under each active cursor, and the pointer lantern.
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
    const phase = teal ? 1.4 : 0;
    const last = ramp.length - 1;
    const activeHalos = cursors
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
        // Domain-warped silk ribbons: two counter-flowing aurora curtains.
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
        // Subtle radial glow from the lower-right + deep top-left vignette.
        const vignette = Math.max(0.35, 1 - (dx * dx * 1.15 + dy * dy * 1.35));
        let light = 0.03 + curtain * 0.24 * vignette;
        // Blueprint grid intersections catch the aurora and halos.
        if (isRowGrid && x % 6 === 0) {
          light += 0.075 + curtain * 0.08;
        }
        for (const h of activeHalos) {
          const hx = x - h.x;
          const hy = y - h.y;
          light +=
            h.strength * 0.28 * Math.exp(-(hx * hx + hy * hy) * haloReach);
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
    const clearing = 1 - along(now, script.clear[0], script.clear[1]);
    if (all !== null) {
      all.style.opacity = String(clearing);
    }
    showPieces(now, pieces);
    showWires(now, wires);
    showLights(now, lights);
    if (sheen !== null && script.sheen !== undefined) {
      const swept = along(now, script.sheen[0], script.sheen[1]);
      sheen.setAttribute("x", String(-90 + easeInOut(swept) * (WIDE + 90)));
      sheen.style.opacity = swept > 0 && swept < 1 ? "1" : "0";
    }
    for (const entry of cursors) {
      const { spec, element, arrow, halo } = entry;
      const tip = cursorAt(spec, now);
      const shown = along(now, spec.appear[0], spec.appear[1]) * clearing;
      const room = spec.label === undefined ? COMPANION_ROOM : CURSOR_ROOM;
      const x = Math.round(
        Math.max(4, Math.min(left + tip.x * scale, sceneWide - room.wide))
      );
      const y = Math.round(
        Math.max(4, Math.min(top + tip.y * scale, sceneHigh - room.high))
      );
      if (element !== null) {
        element.style.opacity = String(shown);
        element.style.transform = `translate3d(${String(x)}px, ${String(y)}px, 0)`;
      }
      if (arrow !== null) {
        const pressing = script.pieces.some(
          (piece) => piece.cursor === spec.key && Math.abs(now - piece.at) < 140
        );
        arrow.style.transform = pressing ? "scale(0.86)" : "scale(1)";
      }
      halo.x = sceneX + x + 6;
      halo.y = sceneY + y + 10;
      halo.strength = shown;
    }
  };

  let clock = script.still;
  const draw = (): void => {
    drawScene(clock % script.loop);
    drawField(clock);
  };
  const refit = (): void => {
    measure();
    draw();
  };
  measure();

  if (still) {
    draw();
    const resized =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            refit();
          })
        : undefined;
    resized?.observe(pane);
    return () => {
      resized?.disconnect();
    };
  }

  clock = 0;
  let frame = 0;
  let last = 0;
  let inView = true;
  let running = false;
  const tick = (now: number): void => {
    const gap = last === 0 ? 16 : Math.min(50, now - last);
    last = now;
    clock += gap;
    lantern.strength +=
      (lantern.to - lantern.strength) * Math.min(1, gap / 220);
    draw();
    frame = requestAnimationFrame(tick);
  };
  const decide = (): void => {
    const wanted = inView && document.visibilityState === "visible";
    if (wanted === running) {
      return;
    }
    running = wanted;
    if (wanted) {
      last = 0;
      frame = requestAnimationFrame(tick);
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
  const resized =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          refit();
        })
      : undefined;
  resized?.observe(pane);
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
 * The pane's picture for who builds `kind`: the dithered field behind the pane, and three petite
 * pixel cursors building a small App or wiring a small workflow in the room it is given.
 */
export const MakeStartStage = ({ kind }: { kind: ChatPlanKind }) => {
  const id = useId().replaceAll(/[^\w-]/gu, "");
  const still = useStillHere();
  const [field, setField] = useState<HTMLCanvasElement | null>(null);
  const [scene, setScene] = useState<HTMLDivElement | null>(null);
  const script = kind === "app" ? appScript : workflowScript;
  useEffect(() => {
    if (field === null || scene === null) {
      return () => {
        // Nothing started.
      };
    }
    return play(field, scene, script, still, kind === "workflow");
  }, [field, scene, script, still, kind]);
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
            {kind === "app" ? <AppDrawing id={id} /> : <WorkflowDrawing />}
          </g>
        </svg>
        {script.cursors.map((cursor) => (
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
