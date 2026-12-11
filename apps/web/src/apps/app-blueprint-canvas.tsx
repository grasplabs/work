import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { pixelCursor } from "../onboarding/pixel-cursor.stylex.ts";
import {
  Arrow,
  arrowCell,
  arrowCells,
  bezier,
  easeInOut,
  easeOut,
  useStill,
} from "../onboarding/pixel-cursor.tsx";
import type { Point } from "../onboarding/pixel-cursor.tsx";

// New app's canvas (new-app-workspace.tsx): the whole room where the App
// will stand, while the person describes it in the chat beside it. On a
// quiet studio ground, three pixel cursors lay out a plain App, a block at
// a time: a header, three summaries, a table and a side rail. Unhurried:
// long glides, long rests, a block nudged or stretched into line with a
// guide that shows and fades, then the finished layout held a while before
// it clears and starts again. Nothing on it is text but the lead cursor's
// name, the product's.
//
// One clock drives it, on animation frames, only while it is in view and
// the tab is visible; under reduced motion it draws once, finished, with
// the cursors resting.

/** The layout's own measure: its blocks are drawn in these units, scaled to fit the canvas. */
const WIDE = 640;
const HIGH = 400;
/** Room round the layout for its guides, in its own units. */
const ROOM = 28;
const VIEW = {
  x: -ROOM,
  y: -ROOM,
  wide: WIDE + 2 * ROOM,
  high: HIGH + 2 * ROOM,
} as const;

/** The arrow drawn a little smaller than its cells, crisp still. */
const ARROW_SCALE = 0.8;
const arrowViewWide =
  Math.max(...arrowCells.map((row) => row.length)) * arrowCell;
const arrowViewHigh = arrowCells.length * arrowCell;
const arrowDrawWide = Math.round(arrowViewWide * ARROW_SCALE);
const arrowDrawHigh = Math.round(arrowViewHigh * ARROW_SCALE);

// ------------------------------------------------------------ the layout

const header = { x: 0, y: 0, wide: WIDE, high: 44 } as const;
const summaryX = [0, 152, 304] as const;
const summary = { y: 60, wide: 136, high: 80 } as const;
const table = { x: 0, y: 156, wide: 440 } as const;
/** The table as it is first put down, then stretched to the rail's foot. */
const tableHigh = { from: 196, to: HIGH - 156 } as const;
const tableRules = [192, 232, 272, 312, 352] as const;
const rail = { x: 456, y: 60, wide: 184, high: HIGH - 60 } as const;
/** Where the last summary is first put down, off its line, before it is nudged in. */
const offLine = { x: 10, y: 6 } as const;

// ------------------------------------------------------------ the script

/** The moments of the loop, in ms. */
const at = {
  header: 2800,
  table: 6800,
  rail: 10_800,
  summaries: [5000, 8400, 11_600] as const,
  nudge: [13_000, 14_400] as const,
  stretch: [17_000, 18_800] as const,
  railParts: [22_000, 25_200] as const,
  clear: [36_000, 37_800] as const,
  loop: 39_000,
  still: 33_000,
};

/** One move of a cursor, ending at `until`: a glide to a spot, a rest, or a drag (pressed, straight). */
type Move =
  | { glide: Point; until: number }
  | { hold: true; until: number }
  | { drag: Point; until: number };

type Tone = "lead" | "stone" | "sage";

interface CursorScript {
  key: string;
  tone: Tone;
  label?: string;
  enter: Point;
  appear: readonly [number, number];
  /** How far a glide bows from the straight line, so cursors arc apart. */
  bend: number;
  moves: readonly Move[];
}

const cursors: readonly CursorScript[] = [
  {
    key: "lead",
    tone: "lead",
    label: "Grasp",
    enter: { x: -80, y: 150 },
    appear: [200, 1000],
    bend: 0.12,
    moves: [
      { glide: { x: 44, y: 22 }, until: at.header - 200 },
      { hold: true, until: 4600 },
      { glide: { x: 120, y: 262 }, until: at.table - 200 },
      { hold: true, until: 8600 },
      { glide: { x: 548, y: 150 }, until: at.rail - 200 },
      { hold: true, until: 12_400 },
      { glide: { x: 592, y: 24 }, until: 14_600 },
      { hold: true, until: 28_800 },
      { glide: { x: 300, y: 214 }, until: 31_000 },
      { hold: true, until: at.loop },
    ],
  },
  {
    key: "stone",
    tone: "stone",
    enter: { x: 720, y: 30 },
    appear: [2200, 3000],
    bend: -0.1,
    moves: [
      { glide: { x: 68, y: 100 }, until: at.summaries[0] - 200 },
      { hold: true, until: 6600 },
      { glide: { x: 220, y: 100 }, until: at.summaries[1] - 200 },
      { hold: true, until: 9800 },
      {
        glide: { x: 372 + offLine.x, y: 100 + offLine.y },
        until: at.summaries[2] - 200,
      },
      { hold: true, until: at.nudge[0] },
      { drag: { x: 372, y: 100 }, until: at.nudge[1] },
      { hold: true, until: 15_600 },
      { glide: { x: 404, y: 172 }, until: 17_600 },
      { hold: true, until: at.loop },
    ],
  },
  {
    key: "sage",
    tone: "sage",
    enter: { x: 180, y: 480 },
    appear: [13_600, 14_400],
    bend: 0.1,
    moves: [
      { glide: { x: 220, y: table.y + tableHigh.from }, until: 16_200 },
      { hold: true, until: at.stretch[0] },
      { drag: { x: 220, y: HIGH }, until: at.stretch[1] },
      { hold: true, until: 19_800 },
      { glide: { x: 548, y: 108 }, until: at.railParts[0] - 200 },
      { hold: true, until: 23_600 },
      { glide: { x: 548, y: 176 }, until: at.railParts[1] - 200 },
      { hold: true, until: 26_800 },
      { glide: { x: 604, y: 330 }, until: 28_800 },
      { hold: true, until: at.loop },
    ],
  },
];

/** How far `now` is between `from` and `to`, 0 to 1. */
const along = (now: number, from: number, to: number): number =>
  Math.min(1, Math.max(0, (now - from) / (to - from)));

/** A guide's strength: in over 400 ms, held, out over the last 900 ms of its time. */
const guideAt = (now: number, from: number, to: number): number =>
  Math.min(along(now, from, from + 400), 1 - along(now, to - 900, to));

/** Where a cursor's tip is at `now`, and whether it is pressed (dragging). */
const cursorAt = (
  script: CursorScript,
  now: number
): { tip: Point; pressed: boolean } => {
  let from = script.enter;
  let [start] = script.appear;
  for (const move of script.moves) {
    if (now < move.until) {
      if ("hold" in move) {
        return { tip: from, pressed: false };
      }
      const to = "glide" in move ? move.glide : move.drag;
      const t = easeInOut(along(now, start, move.until));
      if ("drag" in move) {
        return {
          tip: {
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t,
          },
          pressed: true,
        };
      }
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const bow = script.bend;
      return {
        tip: bezier(
          from,
          { x: from.x + dx * 0.3 - dy * bow, y: from.y + dy * 0.3 + dx * bow },
          { x: from.x + dx * 0.7 - dy * bow, y: from.y + dy * 0.7 + dx * bow },
          to,
          t
        ),
        pressed: false,
      };
    }
    if (!("hold" in move)) {
      from = "glide" in move ? move.glide : move.drag;
    }
    start = move.until;
  }
  return { tip: from, pressed: false };
};

// ------------------------------------------------------------ the styles

const styles = stylex.create({
  // The canvas: the whole room, on a quiet ground with a whisper of dots
  // that fades toward its edges.
  canvas: {
    position: "relative",
    isolation: "isolate",
    flexGrow: 1,
    width: "100%",
    height: "100%",
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: colors.muted,
    userSelect: "none",
    "::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      zIndex: -1,
      backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${colors.foreground} 11%, transparent) 0.8px, transparent 1.1px)`,
      backgroundSize: "20px 20px",
      backgroundPosition: "center",
      maskImage:
        "radial-gradient(ellipse 75% 70% at 50% 50%, black 35%, transparent 100%)",
    },
  },
  // The layout's frame: centred, with generous room all round.
  frame: {
    position: "absolute",
    inset: "clamp(2.5rem, 9vmin, 6rem)",
    maxWidth: "60rem",
    maxHeight: "38rem",
    margin: "auto",
  },
  drawing: {
    display: "block",
    width: "100%",
    height: "100%",
    overflow: "visible",
  },
  // A block lands from its own middle.
  block: {
    opacity: 0,
    transformBox: "fill-box",
    transformOrigin: "center",
    filter: `drop-shadow(0 1px 1.5px color-mix(in oklab, ${colors.foreground} 7%, transparent))`,
  },
  plate: {
    fill: colors.card,
    stroke: colors.border,
    strokeWidth: 1,
    vectorEffect: "non-scaling-stroke",
  },
  inset: {
    fill: `color-mix(in oklab, ${colors.muted} 75%, ${colors.card})`,
  },
  rule: {
    stroke: `color-mix(in oklab, ${colors.border} 70%, transparent)`,
    strokeWidth: 1,
    vectorEffect: "non-scaling-stroke",
  },
  // A block's edge as it settles: the accent, fading to nothing.
  settle: {
    fill: "none",
    stroke: `light-dark(${colors.brandPine}, ${colors.brandMint})`,
    strokeWidth: 1,
    vectorEffect: "non-scaling-stroke",
    opacity: 0,
  },
  guide: {
    stroke: `light-dark(color-mix(in oklab, ${colors.brandPine} 55%, transparent), color-mix(in oklab, ${colors.brandMint} 55%, transparent))`,
    strokeWidth: 1,
    strokeDasharray: "3 4",
    vectorEffect: "non-scaling-stroke",
    opacity: 0,
  },
  // Each cursor, its tip at top-left, moved in whole CSS pixels so its cells stay crisp.
  cursor: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    opacity: 0,
    willChange: "transform",
    pointerEvents: "none",
  },
  lead: { color: `light-dark(${colors.brandPine}, ${colors.brandMint})` },
  stone: {
    color: `color-mix(in oklab, ${colors.mutedForeground} 70%, ${colors.muted})`,
  },
  sage: {
    color: `color-mix(in oklab, ${colors.brandSea} 45%, ${colors.mutedForeground})`,
  },
  arrow: {
    display: "block",
    transformOrigin: "0 0",
    filter: `drop-shadow(1px 1px 0 color-mix(in oklab, ${colors.foreground} 18%, transparent))`,
  },
  tag: {
    position: "absolute",
    insetBlockStart: 22,
    insetInlineStart: 12,
    paddingBlock: 2,
    paddingInline: 6,
    whiteSpace: "nowrap",
    backgroundColor: `light-dark(${colors.brandPine}, ${colors.brandMint})`,
    clipPath: pixelCursor.steppedCorners,
    color: `light-dark(${colors.brandPaper}, ${colors.brandNight})`,
    fontFamily: font.sans,
    fontSize: "0.6875rem",
    lineHeight: "0.875rem",
    fontWeight: font.weightMedium,
  },
});

const toneStyle = {
  lead: styles.lead,
  stone: styles.stone,
  sage: styles.sage,
} as const;

// -------------------------------------------------------------- the clock

/** Plays the canvas: one clock for the blocks, the guides and the cursors. */
const play = (canvas: HTMLDivElement, still: boolean): (() => void) => {
  const svg = canvas.querySelector<SVGSVGElement>("svg[data-drawing]");
  if (svg === null) {
    return () => {
      // Nothing to play.
    };
  }
  const blockOf = (key: string) => ({
    body: canvas.querySelector<SVGGElement>(`[data-block="${key}"]`),
    settle: canvas.querySelector<SVGRectElement>(`[data-settle="${key}"]`),
  });
  const blocks = [
    { key: "header", at: at.header },
    ...at.summaries.map((when, index) => ({
      key: `summary${String(index)}`,
      at: when,
    })),
    { key: "table", at: at.table },
    { key: "rail", at: at.rail },
    { key: "railPart0", at: at.railParts[0] },
    { key: "railPart1", at: at.railParts[1] },
  ].map((block) => ({ ...block, ...blockOf(block.key) }));
  const all = canvas.querySelector<SVGGElement>("[data-all]");
  const tableBody = canvas.querySelector<SVGRectElement>("[data-table-body]");
  const tableSettle = canvas.querySelector<SVGRectElement>(
    '[data-settle="table"]'
  );
  const lastRule = canvas.querySelector<SVGLineElement>("[data-last-rule]");
  const nudged = canvas.querySelector<SVGGElement>("[data-nudged]");
  const guideDown = canvas.querySelector<SVGLineElement>('[data-guide="down"]');
  const guideAcross = canvas.querySelector<SVGLineElement>(
    '[data-guide="across"]'
  );
  const drawn = cursors.map((script) => ({
    script,
    element: canvas.querySelector<HTMLDivElement>(
      `[data-cursor="${script.key}"]`
    ),
    arrow: canvas.querySelector<SVGSVGElement>(`[data-arrow="${script.key}"]`),
  }));

  // Where the layout's units land in the canvas, in CSS pixels.
  let place = { left: 0, top: 0, scale: 1, wide: 0, high: 0 };
  const measure = (): void => {
    const room = canvas.getBoundingClientRect();
    const box = svg.getBoundingClientRect();
    const scale = Math.min(box.width / VIEW.wide, box.height / VIEW.high);
    place = {
      left:
        box.left -
        room.left +
        (box.width - VIEW.wide * scale) / 2 -
        VIEW.x * scale,
      top:
        box.top -
        room.top +
        (box.height - VIEW.high * scale) / 2 -
        VIEW.y * scale,
      scale,
      wide: room.width,
      high: room.height,
    };
  };

  const draw = (now: number): void => {
    const clearing = 1 - easeInOut(along(now, at.clear[0], at.clear[1]));
    if (all !== null) {
      all.style.opacity = String(clearing);
    }
    for (const block of blocks) {
      const grown = easeOut(along(now, block.at, block.at + 900));
      if (block.body !== null) {
        block.body.style.opacity = String(grown);
        block.body.style.transform = `translateY(${String((1 - grown) * 4)}px) scale(${String(0.975 + 0.025 * grown)})`;
      }
      const settled = along(now, block.at + 300, block.at + 1600);
      if (block.settle !== null) {
        block.settle.style.opacity = String(
          settled > 0 && settled < 1 ? 0.6 * (1 - settled) : 0
        );
      }
    }
    // The last summary, nudged into line with the table's edge.
    const nudge = easeInOut(along(now, at.nudge[0], at.nudge[1]));
    nudged?.setAttribute(
      "transform",
      `translate(${String(offLine.x * (1 - nudge))} ${String(offLine.y * (1 - nudge))})`
    );
    // The table, stretched to the rail's foot.
    const stretch = easeInOut(along(now, at.stretch[0], at.stretch[1]));
    const high = String(
      tableHigh.from + (tableHigh.to - tableHigh.from) * stretch
    );
    tableBody?.setAttribute("height", high);
    tableSettle?.setAttribute("height", high);
    if (lastRule !== null) {
      lastRule.style.opacity = String(
        along(now, at.stretch[1] - 600, at.stretch[1])
      );
    }
    if (guideDown !== null) {
      guideDown.style.opacity = String(
        guideAt(now, at.nudge[0], at.nudge[1] + 1800)
      );
    }
    if (guideAcross !== null) {
      guideAcross.style.opacity = String(
        guideAt(now, at.stretch[0], at.stretch[1] + 2000)
      );
    }
    for (const { script, element, arrow } of drawn) {
      const { tip, pressed } = cursorAt(script, now);
      const shown =
        easeOut(along(now, script.appear[0], script.appear[1])) * clearing;
      const x = Math.round(
        Math.max(
          -24,
          Math.min(place.left + tip.x * place.scale, place.wide - 8)
        )
      );
      const y = Math.round(
        Math.max(-36, Math.min(place.top + tip.y * place.scale, place.high - 8))
      );
      if (element !== null) {
        element.style.opacity = String(shown);
        element.style.transform = `translate3d(${String(x)}px, ${String(y)}px, 0)`;
      }
      if (arrow !== null) {
        arrow.style.transform = pressed ? "scale(0.9)" : "scale(1)";
      }
    }
  };

  let clock = at.still;
  const refit = (): void => {
    measure();
    draw(clock % at.loop);
  };
  measure();
  const resized =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          refit();
        })
      : undefined;
  resized?.observe(canvas);

  if (still) {
    draw(clock);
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
    draw(clock % at.loop);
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
  seen?.observe(canvas);
  document.addEventListener("visibilitychange", decide);
  draw(0);
  decide();
  return () => {
    cancelAnimationFrame(frame);
    seen?.disconnect();
    resized?.disconnect();
    document.removeEventListener("visibilitychange", decide);
  };
};

// ------------------------------------------------------------ the drawing

/** A plain block: its plate, and the accent edge it settles with. */
const Plate = ({
  name,
  x,
  y,
  wide,
  high,
  round,
}: {
  name: string;
  x: number;
  y: number;
  wide: number;
  high: number;
  round: number;
}) => (
  <rect
    height={high}
    rx={round}
    width={wide}
    x={x}
    y={y}
    {...(name === "table" ? { "data-table-body": "" } : {})}
    {...stylex.props(styles.plate)}
  />
);

const Settle = ({
  name,
  x,
  y,
  wide,
  high,
  round,
}: {
  name: string;
  x: number;
  y: number;
  wide: number;
  high: number;
  round: number;
}) => (
  <rect
    data-settle={name}
    height={high}
    rx={round}
    width={wide}
    x={x}
    y={y}
    {...stylex.props(styles.settle)}
  />
);

const Drawing = () => (
  <g data-all="">
    {/* The guides a block is brought into line along. */}
    <line
      data-guide="down"
      x1={table.wide}
      x2={table.wide}
      y1={-ROOM + 6}
      y2={HIGH + ROOM - 6}
      {...stylex.props(styles.guide)}
    />
    <line
      data-guide="across"
      x1={-ROOM + 6}
      x2={WIDE + ROOM - 6}
      y1={HIGH}
      y2={HIGH}
      {...stylex.props(styles.guide)}
    />
    <g data-block="header" {...stylex.props(styles.block)}>
      <Plate name="header" round={10} {...header} />
      <rect
        height={14}
        rx={7}
        width={64}
        x={16}
        y={15}
        {...stylex.props(styles.inset)}
      />
      <rect
        height={14}
        rx={7}
        width={72}
        x={WIDE - 88}
        y={15}
        {...stylex.props(styles.inset)}
      />
    </g>
    <Settle name="header" round={10} {...header} />
    {summaryX.map((x, index) => {
      const name = `summary${String(index)}`;
      const parts = (
        <>
          <g data-block={name} {...stylex.props(styles.block)}>
            <Plate name={name} round={10} x={x} {...summary} />
            <rect
              height={8}
              rx={4}
              width={48}
              x={x + 16}
              y={summary.y + 18}
              {...stylex.props(styles.inset)}
            />
            <rect
              height={16}
              rx={5}
              width={72}
              x={x + 16}
              y={summary.y + 42}
              {...stylex.props(styles.inset)}
            />
          </g>
          <Settle name={name} round={10} x={x} {...summary} />
        </>
      );
      return index === summaryX.length - 1 ? (
        <g data-nudged="" key={name}>
          {parts}
        </g>
      ) : (
        <g key={name}>{parts}</g>
      );
    })}
    <g data-block="table" {...stylex.props(styles.block)}>
      <Plate
        high={tableHigh.from}
        name="table"
        round={12}
        x={table.x}
        y={table.y}
        wide={table.wide}
      />
      {tableRules.map((y, index) => (
        <line
          key={y}
          x1={table.x + 16}
          x2={table.x + table.wide - 16}
          y1={y}
          y2={y}
          {...(index === tableRules.length - 1 ? { "data-last-rule": "" } : {})}
          {...stylex.props(styles.rule)}
        />
      ))}
    </g>
    <Settle
      high={tableHigh.from}
      name="table"
      round={12}
      x={table.x}
      y={table.y}
      wide={table.wide}
    />
    <g data-block="rail" {...stylex.props(styles.block)}>
      <Plate name="rail" round={12} {...rail} />
    </g>
    <Settle name="rail" round={12} {...rail} />
    <g data-block="railPart0" {...stylex.props(styles.block)}>
      <rect
        height={64}
        rx={8}
        width={rail.wide - 32}
        x={rail.x + 16}
        y={rail.y + 16}
        {...stylex.props(styles.inset)}
      />
    </g>
    <g data-block="railPart1" {...stylex.props(styles.block)}>
      <rect
        height={40}
        rx={8}
        width={rail.wide - 32}
        x={rail.x + 16}
        y={rail.y + 96}
        {...stylex.props(styles.inset)}
      />
      <rect
        height={10}
        rx={5}
        width={96}
        x={rail.x + 16}
        y={rail.y + 152}
        {...stylex.props(styles.inset)}
      />
    </g>
  </g>
);

/**
 * The canvas where the App will stand: plain blocks laid out, calmly, by
 * Grasp's cursors while the person describes it in the chat. Decorative:
 * it holds nothing to read.
 */
export const AppBlueprintCanvas = () => {
  const still = useStill();
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (canvas === null) {
      return () => {
        // Nothing started.
      };
    }
    return play(canvas, still);
  }, [canvas, still]);
  return (
    <div aria-hidden="true" ref={setCanvas} {...stylex.props(styles.canvas)}>
      <div {...stylex.props(styles.frame)}>
        <svg
          data-drawing=""
          preserveAspectRatio="xMidYMid meet"
          viewBox={`${String(VIEW.x)} ${String(VIEW.y)} ${String(VIEW.wide)} ${String(VIEW.high)}`}
          {...stylex.props(styles.drawing)}
        >
          <Drawing />
        </svg>
      </div>
      {cursors.map((cursor) => (
        <div
          data-cursor={cursor.key}
          key={cursor.key}
          {...stylex.props(styles.cursor, toneStyle[cursor.tone])}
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
  );
};
