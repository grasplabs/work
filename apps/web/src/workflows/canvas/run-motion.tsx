import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";

import { motion } from "../../frame/motion.stylex.ts";
import { TRIGGER } from "./build-graph.ts";
import type { BoardCard, Link } from "./build-graph.ts";
import { CARD_H, CARD_W } from "./build-layout.ts";
import { easeOut, lineAt } from "./run-script.ts";
import type { CardState, RunScript } from "./run-script.ts";

// How a run looks on the canvas (concept/workflow-canvas only). The view
// follows the step that runs, what the run has not reached waits dimmed,
// the lane an If did not take fades back, each card's pill says how it
// stands (Running, the time it took, Skipped, Failed, Retries), and a
// summary closes the run. Lines rest as hairlines; how the run travels
// along them is still to choose, with ?line=a..f, each one idea of light:
// a, comet: a white-hot point with a long fading tail runs through the
//    fibre, which keeps an inner glow that cools over a second and a half;
// b, stardust: a fine stream of motes flows along the line and is taken
//    up by the next card, whose edge breathes light once;
// c, ignite: a small light runs the hairline and, at the next card, splits
//    round its border, meeting at its foot, so the card itself lights up;
// d, aurora: a wide, blurred ribbon of mint, cyan and lavender drifts
//    behind the hairline while it runs, then dissolves;
// e, filament: the running segment shimmers like a glowing thread, noise
//    moving along it, and fades to a faint trace once done;
// f, ripple: as a card finishes, two rings spread from its foot like
//    rings on water, and the light writes the line on to the next.
// Everything is drawn from the run's clock: nothing loops, and under
// reduced motion only the settled state shows.

export type RunLine =
  | "a"
  | "a1"
  | "a2"
  | "a3"
  | "a4"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f";

const LINES: RunLine[] = ["a", "a1", "a2", "a3", "a4", "b", "c", "d", "e", "f"];

/** How heavy the resting lines are in treatment `line`: a1–a4 carry their light inside a slightly heavier line. */
export const weightOf = (line: RunLine): "hair" | "strong" | "double" => {
  if (line === "a1" || line === "a2") {
    return "strong";
  }
  return line === "a3" || line === "a4" ? "double" : "hair";
};

/** The line treatment a run takes, from the page's address (?line=a..f), the comet unless asked. */
export const lineOf = (search: string): RunLine =>
  LINES.find((line) => line === new URLSearchParams(search).get("line")) ?? "a";

// A card's corners, as drawn, for light that runs round its edge.
const CARD_RADIUS = 24;
// The comet's tail: how many steps, each a share of the line.
const TAIL = 14;
const TAIL_STEP = 0.016;
// How long a passed fibre takes to cool, and a lit trace to fade.
const COOL = 1500;
const FADE = 900;
// The light round a card's edge: how long, and how long each arm is.
const SWEEP = 950;
const ARM = 0.16;
// The rings on water: how far, how long, the second's delay.
const RIPPLE = 64;
const RIPPLE_TIME = 1100;
const RIPPLE_DELAY = 180;
// How long a run's last state stays before the summary.
const SETTLE = 400;

/** Whether the person asked for less motion. */
const still = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A run's clock: the time into the run, from a press on Run until it is stopped; it stops counting at the run's end. */
export const useRunClock = (end: number) => {
  const [started, setStarted] = useState<number | null>(null);
  const [time, setTime] = useState<number | null>(null);
  useEffect(() => {
    if (started === null) {
      return () => {
        // Nothing runs.
      };
    }
    let frame = 0;
    const tick = (now: number) => {
      const into = Math.min(end + SETTLE, now - started);
      setTime(into);
      if (into < end + SETTLE) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [started, end]);
  return {
    time,
    start: () => {
      setTime(0);
      setStarted(performance.now());
    },
    stop: () => {
      setStarted(null);
      setTime(null);
    },
  };
};

const breathe = stylex.keyframes({
  "0%": { boxShadow: `${shadow.lg}, 0 0 0 0 transparent, 0 0 0 0 transparent` },
  "30%": {
    boxShadow: `${shadow.lg}, 0 0 0 1px color-mix(in oklab, ${colors.mint} 70%, transparent), 0 0 22px 2px color-mix(in oklab, ${colors.mint} 35%, transparent)`,
  },
  "100%": {
    boxShadow: `${shadow.lg}, 0 0 0 1px color-mix(in oklab, ${colors.mint} 30%, transparent), 0 0 0 0 transparent`,
  },
});

const pop = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(3px) scale(0.92)" },
  to: { opacity: 1, transform: "none" },
});

const rise = stylex.keyframes({
  from: { opacity: 0, transform: "translate(-50%, 8px)" },
  to: { opacity: 1, transform: "translate(-50%, 0)" },
});

const styles = stylex.create({
  // Every run state eases into the next.
  card: {
    transitionProperty: "opacity, box-shadow, filter",
    transitionDuration: { default: "400ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  waitingDim: { opacity: 0.38 },
  skipped: { opacity: 0.32, filter: "saturate(0)" },
  running: {
    boxShadow: `${shadow.lg}, 0 0 0 1px color-mix(in oklab, ${colors.mint} 45%, transparent)`,
  },
  // b: the card takes up the motes and breathes light once.
  breathe: {
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "1100ms",
    animationTimingFunction: motion.easeOut,
    animationFillMode: "both",
  },
  failed: {
    boxShadow: `${shadow.md}, 0 0 0 1.5px color-mix(in oklab, ${colors.destructive} 60%, transparent)`,
  },
  pill: {
    display: "inline-flex",
    animationName: { default: pop, [media.reducedMotion]: "none" },
    animationDuration: "260ms",
    animationTimingFunction: motion.easeOut,
    animationFillMode: "both",
  },
  svg: {
    position: "absolute",
    // Over the cards, so light can run round their edges.
    zIndex: 3,
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  path: {
    fill: "none",
    strokeLinecap: "round",
  },
  // The light's two parts: a white-hot core, and the mint it glows in.
  hot: {
    stroke: colors.card,
    strokeWidth: 2.25,
    filter: `drop-shadow(0 0 2px ${colors.mint}) drop-shadow(0 0 6px color-mix(in oklab, ${colors.mint} 80%, transparent))`,
  },
  glow: {
    stroke: colors.mint,
    strokeWidth: 1.5,
  },
  fibre: {
    stroke: colors.mint,
    strokeWidth: 1.25,
    filter: `drop-shadow(0 0 2px color-mix(in oklab, ${colors.mint} 70%, transparent))`,
  },
  mote: { stroke: colors.mint },
  // The stream's window, read by its shape alone.
  mask: { maskType: "alpha" },
  window: { stroke: colors.foreground, strokeWidth: 6 },
  moteCool: {
    stroke: `color-mix(in oklab, ${colors.info} 55%, ${colors.mint})`,
  },
  ribbon: {
    strokeWidth: 24,
    filter: "blur(9px)",
  },
  thread: {
    stroke: colors.mint,
    strokeWidth: 1.5,
  },
  threadHalo: {
    stroke: `color-mix(in oklab, ${colors.mint} 45%, transparent)`,
    strokeWidth: 5,
    filter: "blur(2px)",
  },
  ring: {
    fill: "none",
    stroke: colors.mint,
    strokeWidth: 1,
  },
  // a1–a4: light inside the line, exactly its width, crisp at its sides.
  barStrong: { strokeWidth: size.lineStrong, strokeLinecap: "butt" },
  barDouble: {
    strokeWidth: `calc(2 * ${size.hairline})`,
    strokeLinecap: "butt",
  },
  // On a light ground white reads as a gap, so the light is mint, and its
  // hottest part a paler mint.
  barTint: { stroke: colors.mint },
  barWhite: {
    stroke: `color-mix(in oklab, ${colors.card} 45%, ${colors.mint})`,
  },
  barMint: { stroke: colors.mint },
  stopMint: { stopColor: colors.mint },
  stopCyan: {
    stopColor: `color-mix(in oklab, ${colors.info} 55%, ${colors.mint})`,
  },
  stopLavender: { stopColor: colors.lavender },
  summary: {
    position: "absolute",
    zIndex: 8,
    insetInlineStart: "50%",
    insetBlockEnd: 216,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    whiteSpace: "nowrap",
    animationName: { default: rise, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
    animationTimingFunction: motion.easeOut,
    animationFillMode: "both",
    transform: "translate(-50%, 0)",
  },
  summaryMuted: { color: colors.mutedForeground },
  // A run's pill: its edge is a real 1px border inside its box, in its own
  // colour, so nothing round it can cut it off, with a shadow only just there.
  runPill: {
    [iconVars.size]: size.badgeIcon,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    height: size.badgeHeight,
    paddingInline: `calc(${size.badgePadding} + 1px)`,
    borderWidth: 1,
    borderStyle: "solid",
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textXs,
    fontWeight: font.weightMedium,
    lineHeight: 1,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  pillDone: {
    color: colors.success,
    backgroundColor: colors.successSubtle,
    borderColor: colors.success,
    boxShadow: `0 1px 2px color-mix(in oklab, ${colors.success} 12%, transparent)`,
  },
  pillRunning: {
    color: colors.foreground,
    backgroundColor: colors.card,
    borderColor: colors.mintDeep,
    boxShadow: `0 1px 2px color-mix(in oklab, ${colors.mintDeep} 12%, transparent)`,
  },
  pillAgain: {
    color: colors.warning,
    backgroundColor: colors.warningSubtle,
    borderColor: colors.warning,
    boxShadow: `0 1px 2px color-mix(in oklab, ${colors.warning} 12%, transparent)`,
  },
  pillFailed: {
    color: colors.destructive,
    backgroundColor: colors.destructiveSubtle,
    borderColor: colors.destructive,
    boxShadow: `0 1px 2px color-mix(in oklab, ${colors.destructive} 12%, transparent)`,
  },
  pillSkipped: {
    color: colors.mutedForeground,
    backgroundColor: colors.card,
    borderColor: colors.borderStrongColor,
    boxShadow: `0 1px 2px color-mix(in oklab, ${colors.foreground} 6%, transparent)`,
  },
  pillDot: {
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: radius.full,
    backgroundColor: colors.mintDeep,
  },
  check: { color: colors.success, display: "inline-flex" },
});

/** A card's styles for how it stands in the run, in treatment `line`. */
export const runStyleOf = (state: CardState, line: RunLine) => {
  const by = {
    waiting: [styles.waitingDim],
    skipped: [styles.skipped],
    failed: [styles.failed],
    running: [styles.running, line === "b" && styles.breathe],
    done: [],
  };
  return [styles.card, ...by[state.kind]];
};

/** How long a step took, as a person reads it: milliseconds under a second, seconds from there. */
const tookOf = (took: number, locale: string) =>
  took < 1000
    ? new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "short",
      }).format(took)
    : new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "second",
        unitDisplay: "short",
        maximumFractionDigits: 1,
      }).format(took / 1000);

/** A card's pill for how it stands in the run; none while it waits. */
export const RunPill = ({ state }: { state: CardState }) => {
  const { t, i18n } = useLingui();
  if (state.kind === "waiting") {
    return null;
  }
  const took = state.kind === "done" ? tookOf(state.took, i18n.locale) : "";
  const again = state.kind === "running" && state.again;
  const pills = {
    running: again ? (
      <span {...stylex.props(styles.runPill, styles.pillAgain)}>
        {t`Retries`}
      </span>
    ) : (
      <span {...stylex.props(styles.runPill, styles.pillRunning)}>
        <span aria-hidden {...stylex.props(styles.pillDot)} />
        {t`Running`}
      </span>
    ),
    failed: (
      <span {...stylex.props(styles.runPill, styles.pillFailed)}>
        {t`Failed`}
      </span>
    ),
    skipped: (
      <span {...stylex.props(styles.runPill, styles.pillSkipped)}>
        {t`Skipped`}
      </span>
    ),
    done: (
      <span {...stylex.props(styles.runPill, styles.pillDone)}>
        <Icon icon={CheckIcon} />
        {took}
      </span>
    ),
  };
  // Keyed by the state, so each new one arrives with its own small rise.
  const key = again ? "again" : state.kind;
  return (
    <span key={key} {...stylex.props(styles.pill)}>
      {pills[state.kind]}
    </span>
  );
};

/** A path's two ends, from its first and last points. */
const endsOf = (d: string): [[number, number], [number, number]] => {
  const figures = (d.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
  const at = (index: number) => figures.at(index) ?? 0;
  return [
    [at(0), at(1)],
    [at(-2), at(-1)],
  ];
};

/** Where a line's run stands: how far it has drawn, and how long since it began and since it ended. */
interface Along {
  d: string;
  /** The share of the line drawn, eased out. */
  to: number;
  share: number;
  since: number;
  after: number;
}

/** A path drawn from its start as far as `to` of its length. */
const Reveal = ({
  d,
  to,
  style,
  opacity,
  stroke,
}: {
  d: string;
  to: number;
  style: stylex.StyleXStyles;
  opacity?: number;
  stroke?: string;
}) => (
  <path
    d={d}
    opacity={opacity}
    pathLength={1}
    stroke={stroke}
    strokeDasharray="1 1"
    strokeDashoffset={1 - to}
    {...stylex.props(styles.path, style)}
  />
);

/** A short stretch of a path, ending at `at` of its length. */
const Stretch = ({
  d,
  at,
  long,
  style,
  opacity,
}: {
  d: string;
  at: number;
  long: number;
  style: stylex.StyleXStyles;
  opacity?: number;
}) => (
  <path
    d={d}
    opacity={opacity}
    pathLength={1}
    strokeDasharray={`${String(long)} 3`}
    strokeDashoffset={long - at}
    {...stylex.props(styles.path, style)}
  />
);

/** How far `ms` is into `span`, eased out, from 0 to 1. */
const into = (ms: number, span: number) => easeOut(ms / span);

/** A head of light at `to`, trailed by `steps` fading steps of `step` each. */
const Comet = ({
  d,
  to,
  steps,
  step,
}: {
  d: string;
  to: number;
  steps: number;
  step: number;
}) => (
  <>
    {Array.from({ length: steps }, (_, index) => {
      const at = to - index * step;
      return at <= 0 ? null : (
        <Stretch
          at={at}
          d={d}
          key={index}
          long={Math.min(step, at)}
          opacity={0.85 * (1 - index / steps) ** 2}
          style={styles.glow}
        />
      );
    })}
    <Stretch at={to} d={d} long={Math.min(0.006, to)} style={styles.hot} />
  </>
);

/** a: the comet runs the fibre, which keeps a glow that cools. */
const CometLine = ({ d, to, share, after }: Along) => {
  const cooled = after < 0 ? 0 : into(after, COOL);
  return (
    <>
      <Reveal
        d={d}
        opacity={0.6 - 0.46 * cooled}
        style={styles.fibre}
        to={to}
      />
      {share < 1 ? <Comet d={d} step={TAIL_STEP} steps={TAIL} to={to} /> : null}
    </>
  );
};

// b: the stream, as patterns of motes moving along the line at their own pace.
const STREAM = [
  { gap: 0.013, width: 1, opacity: 0.9, pace: 0.34, cool: false },
  { gap: 0.021, width: 1.4, opacity: 0.55, pace: 0.48, cool: true },
  { gap: 0.017, width: 0.8, opacity: 0.75, pace: 0.41, cool: false },
  { gap: 0.029, width: 1.2, opacity: 0.45, pace: 0.58, cool: true },
];
// How much of the line behind the stream's front it fills.
const STREAM_LONG = 0.42;

/** b: a stream of motes flows along the line, ahead of it nothing, and is taken up at the next card. */
const StardustLine = ({ d, to, share, since, id }: Along & { id: string }) => {
  if (share >= 1) {
    return <Reveal d={d} opacity={0.22} style={styles.fibre} to={1} />;
  }
  return (
    <>
      <mask id={id} maskUnits="userSpaceOnUse" {...stylex.props(styles.mask)}>
        <path
          d={d}
          pathLength={1}
          strokeDasharray={`${String(STREAM_LONG)} 3`}
          strokeDashoffset={STREAM_LONG - to}
          {...stylex.props(styles.path, styles.window)}
        />
      </mask>
      <g mask={`url(#${id})`}>
        {STREAM.map((mote) => (
          <path
            d={d}
            key={mote.gap}
            opacity={mote.opacity}
            pathLength={1}
            strokeDasharray={`0 ${String(mote.gap)}`}
            strokeDashoffset={-(since / 1000) * mote.pace}
            strokeWidth={mote.width}
            {...stylex.props(
              styles.path,
              mote.cool ? styles.moteCool : styles.mote
            )}
          />
        ))}
      </g>
    </>
  );
};

/** c: a small light runs the hairline into the next card. */
const IgniteLine = ({ d, to, share }: Along) =>
  share < 1 ? <Comet d={d} step={0.012} steps={6} to={to} /> : null;

/** d: a blurred ribbon of colour drifts behind the line while it runs, then dissolves. */
const AuroraLine = ({ d, to, since, after, id }: Along & { id: string }) => {
  const [[x1, y1], [x2, y2]] = endsOf(d);
  const grown = into(since, 500);
  const dissolve = after < 0 ? 0 : into(after, FADE);
  // The colours drift along the line as it runs.
  const drift = (since / 2400) * Math.hypot(x2 - x1, y2 - y1);
  const unit = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [dx, dy] = [((x2 - x1) / unit) * drift, ((y2 - y1) / unit) * drift];
  return (
    <>
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={id}
          spreadMethod="reflect"
          x1={x1 - dx}
          x2={x2 - dx}
          y1={y1 - dy}
          y2={y2 - dy}
        >
          <stop offset="0" {...stylex.props(styles.stopMint)} />
          <stop offset="0.5" {...stylex.props(styles.stopCyan)} />
          <stop offset="1" {...stylex.props(styles.stopLavender)} />
        </linearGradient>
      </defs>
      <Reveal
        d={d}
        opacity={0.34 * grown * (1 - dissolve)}
        stroke={`url(#${id})`}
        style={styles.ribbon}
        to={to}
      />
    </>
  );
};

/** e: the running segment shimmers like a glowing thread, then fades to a trace. */
const FilamentLine = ({ d, to, since, after, id }: Along & { id: string }) => {
  const fade = after < 0 ? 0 : into(after, FADE);
  return (
    <>
      <defs>
        <filter height="200%" id={id} width="200%" x="-50%" y="-50%">
          <feTurbulence
            baseFrequency="0.06 0.9"
            numOctaves={2}
            result="noise"
            seed={7}
            type="fractalNoise"
          />
          <feOffset
            dx={since * 0.05}
            dy={since * 0.03}
            in="noise"
            result="moving"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="moving"
            scale={3}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
      <g
        filter={after < 0 ? `url(#${id})` : undefined}
        opacity={1 - 0.78 * fade}
      >
        <Reveal d={d} style={styles.threadHalo} to={to} />
        <Reveal d={d} style={styles.thread} to={to} />
      </g>
    </>
  );
};

/** f: rings spread from where the line leaves, and the light writes it on. */
const RippleLine = ({ d, to, share, since, after }: Along) => {
  const [[x, y]] = endsOf(d);
  const fade = after < 0 ? 0 : into(after, FADE);
  return (
    <>
      {[0, RIPPLE_DELAY].map((delay) => {
        const spread = (since - delay) / RIPPLE_TIME;
        if (spread <= 0 || spread >= 1) {
          return null;
        }
        return (
          <circle
            cx={x}
            cy={y}
            key={delay}
            opacity={0.55 * (1 - spread)}
            r={2 + RIPPLE * easeOut(spread)}
            {...stylex.props(styles.ring)}
          />
        );
      })}
      <Reveal d={d} opacity={0.7 - 0.45 * fade} style={styles.fibre} to={to} />
      {share < 1 ? (
        <Stretch at={to} d={d} long={Math.min(0.006, to)} style={styles.hot} />
      ) : null}
    </>
  );
};

/** A rounded rectangle round a card, from its top's middle, clockwise or not. */
const edgeOf = (card: BoardCard, clockwise: boolean) => {
  const left = card.x - CARD_W / 2;
  const right = card.x + CARD_W / 2;
  const top = card.y;
  const bottom = card.y + CARD_H;
  const r = CARD_RADIUS;
  // Half the edge: the other arm runs the other way round, to meet at the foot.
  const near = clockwise ? right : left;
  const turn = clockwise ? 1 : 0;
  const n = String;
  return [
    `M ${n(card.x)} ${n(top)}`,
    `H ${n(near + (clockwise ? -r : r))}`,
    `A ${n(r)} ${n(r)} 0 0 ${n(turn)} ${n(near)} ${n(top + r)}`,
    `V ${n(bottom - r)}`,
    `A ${n(r)} ${n(r)} 0 0 ${n(turn)} ${n(near + (clockwise ? -r : r))} ${n(bottom)}`,
    `H ${n(card.x)}`,
  ].join(" ");
};

/** c: light that arrives at a card splits round its edge, both arms meeting at its foot. */
const Ignite = ({ card, since }: { card: BoardCard; since: number }) => {
  if (since < 0 || since > SWEEP) {
    return null;
  }
  const at = into(since, SWEEP) * (1 + ARM);
  const fade = since / SWEEP > 0.75 ? 1 - (since / SWEEP - 0.75) / 0.25 : 1;
  return (
    <>
      {[true, false].map((clockwise) => (
        <Stretch
          at={Math.min(at, 1 + ARM)}
          d={edgeOf(card, clockwise)}
          key={String(clockwise)}
          long={ARM}
          opacity={fade}
          style={styles.hot}
        />
      ))}
    </>
  );
};

/** A path's length, near enough: halfway between its chord and the polygon of its points. */
const lengthOf = (d: string) => {
  const figures = (d.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
  const points: [number, number][] = [];
  for (let index = 0; index + 1 < figures.length; index += 2) {
    points.push([figures[index] ?? 0, figures[index + 1] ?? 0]);
  }
  let polygon = 0;
  for (let index = 1; index < points.length; index += 1) {
    const [ax, ay] = points[index - 1] ?? [0, 0];
    const [bx, by] = points[index] ?? [0, 0];
    polygon += Math.hypot(bx - ax, by - ay);
  }
  const [[fx, fy], [lx, ly]] = endsOf(d);
  return Math.max(1, (polygon + Math.hypot(lx - fx, ly - fy)) / 2);
};

interface Bar {
  /** How heavy the line is, and so the bar. */
  heavy: boolean;
  /** The bar's length, in pixels. */
  long: number;
  /** Where along the bar, head to tail, its light starts to fall away. */
  fall: number;
  /** A white core in its middle, with mint at its ends; else mint-tinted white throughout. */
  core: boolean;
  /** Whether it leaves the line a hair lighter behind it, cooling. */
  wake: boolean;
}

// The bar's slices, head to tail: enough that its soft ends read as one fade.
const SLICES = 18;
// The head's soft start, as a share of the bar.
const RISE = 0.14;
// How long the wake takes to cool.
const WAKE_COOL = 1000;

/** How bright the bar is at `u` of its length, head (0) to tail (1). */
const brightAt = (u: number, fall: number) => {
  if (u < RISE) {
    return easeOut(u / RISE);
  }
  return u <= fall ? 1 : (1 - (u - fall) / (1 - fall)) ** 2;
};

/** a1–a4: a bar of light passes through the line, inside its stroke, and drains into the port. */
const BarLine = ({ d, share, after, bar }: Along & { bar: Bar }) => {
  const span = bar.long / lengthOf(d);
  // The head runs on past the end by the bar's length, so the whole bar drains into the port.
  const head = easeOut(share) * (1 + span);
  const slice = span / SLICES;
  const cooled = after < 0 ? 0 : into(after, WAKE_COOL);
  return (
    <>
      {bar.wake && cooled < 1 ? (
        <Reveal
          d={d}
          opacity={0.4 * (1 - cooled)}
          style={[
            bar.heavy ? styles.barDouble : styles.barStrong,
            styles.barMint,
          ]}
          to={Math.min(1, Math.max(0, head - span))}
        />
      ) : null}
      {share < 1 || head - span < 1
        ? Array.from({ length: SLICES }, (_, index) => {
            const at = head - index * slice;
            const u = (index + 0.5) / SLICES;
            const middle = u > 0.25 && u < bar.fall;
            if (at <= 0 || at - slice >= 1) {
              return null;
            }
            // Past the end, only what is left of the slice before the port shows.
            const long = at > 1 ? slice - (at - 1) : Math.min(slice * 1.06, at);
            return (
              <Stretch
                at={Math.min(1, at)}
                d={d}
                key={index}
                long={long}
                opacity={brightAt(u, bar.fall)}
                style={[
                  bar.heavy ? styles.barDouble : styles.barStrong,
                  !bar.core && styles.barTint,
                  bar.core && middle && styles.barWhite,
                  bar.core && !middle && styles.barMint,
                ]}
              />
            );
          })
        : null}
    </>
  );
};

const BAR_A1: Bar = {
  heavy: false,
  long: 40,
  fall: 0.6,
  core: false,
  wake: false,
};
const BAR_A2: Bar = {
  heavy: false,
  long: 90,
  fall: 0.35,
  core: false,
  wake: false,
};
const BAR_A3: Bar = {
  heavy: true,
  long: 40,
  fall: 0.62,
  core: true,
  wake: false,
};
const BAR_A4: Bar = {
  heavy: true,
  long: 40,
  fall: 0.6,
  core: false,
  wake: true,
};

const BarA1 = (props: Along) => <BarLine {...props} bar={BAR_A1} />;
const BarA2 = (props: Along) => <BarLine {...props} bar={BAR_A2} />;
const BarA3 = (props: Along) => <BarLine {...props} bar={BAR_A3} />;
const BarA4 = (props: Along) => <BarLine {...props} bar={BAR_A4} />;

const LINE_PARTS = {
  a: CometLine,
  a1: BarA1,
  a2: BarA2,
  a3: BarA3,
  a4: BarA4,
  b: StardustLine,
  c: IgniteLine,
  d: AuroraLine,
  e: FilamentLine,
  f: RippleLine,
};

/** The run drawn over the lines it has reached, and in c round the cards it reaches, in treatment `line`. */
export const RunLayer = ({
  drawn,
  cards,
  script,
  time,
  line,
}: {
  drawn: { link: Link; d: string }[];
  cards: BoardCard[];
  script: RunScript;
  time: number;
  line: RunLine;
}) => {
  const reduced = still();
  const prefix = useId();
  const Part = LINE_PARTS[line];
  return (
    <svg aria-hidden="true" {...stylex.props(styles.svg)}>
      {drawn.map(({ link, d }) => {
        const run = script.lines.get(link.id);
        const at = lineAt(script, link.id, time);
        if (run === undefined || at === null || at.skipped) {
          return null;
        }
        // Reduced motion: the line as it stands once settled.
        const share = reduced ? 1 : at.share;
        return (
          <Part
            after={reduced ? COOL + FADE : time - run.end}
            d={d}
            id={`${prefix}${link.id}`}
            key={link.id}
            share={share}
            since={time - run.start}
            to={easeOut(share)}
          />
        );
      })}
      {line === "c" && !reduced
        ? cards.map((card) => {
            const run = script.cards.get(card.id);
            return run === undefined || run.skipped ? null : (
              <Ignite card={card} key={card.id} since={time - run.start} />
            );
          })
        : null}
    </svg>
  );
};

/** The lines a run fades back: those it has not reached, and those of a lane it skipped. */
export const fadedOf = (
  links: Link[],
  script: RunScript | null,
  time: number | null
): Set<string> => {
  const faded = new Set<string>();
  if (script === null || time === null) {
    return faded;
  }
  for (const link of links) {
    const at = lineAt(script, link.id, time);
    if (at === null || at.skipped) {
      faded.add(link.id);
    }
  }
  return faded;
};

/** The close of a run: how long it took, how many steps ran, how many it skipped. */
export const RunSummary = ({ script }: { script: RunScript }) => {
  const { t, i18n } = useLingui();
  // The trigger starts the run; it is not one of its steps.
  const ran = script.order.filter((id) => id !== TRIGGER).length;
  const skipped = [...script.cards.values()].filter(
    (run) => run.skipped
  ).length;
  const seconds = new Intl.NumberFormat(i18n.locale, {
    style: "unit",
    unit: "second",
    unitDisplay: "short",
    maximumFractionDigits: 1,
  }).format(script.end / 1000);
  return (
    <output {...stylex.props(styles.summary)}>
      <span {...stylex.props(styles.check)}>
        <Icon icon={CheckIcon} />
      </span>
      <span>{t`Done in ${seconds}`}</span>
      <span {...stylex.props(styles.summaryMuted)}>
        {t`${plural(ran, { one: "# step", other: "# steps" })}`}
      </span>
      {skipped === 0 ? null : (
        <span {...stylex.props(styles.summaryMuted)}>
          {t`${plural(skipped, { one: "# skipped", other: "# skipped" })}`}
        </span>
      )}
    </output>
  );
};
