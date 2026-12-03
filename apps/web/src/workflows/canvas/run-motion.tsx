import { Badge } from "@grasp-os/ui/components/badge";
import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { motion } from "../../frame/motion.stylex.ts";
import { TRIGGER } from "./build-graph.ts";
import type { Link } from "./build-graph.ts";
import { easeOut, lineAt } from "./run-script.ts";
import type { CardState, RunScript } from "./run-script.ts";

// How a run looks on the canvas (concept/workflow-canvas only). The view
// follows the step that runs, what the run has not reached waits dimmed,
// the lane an If did not take fades back, each card's pill says how it
// stands (Running, the time it took, Skipped, Failed, Retries), and a
// summary closes the run. How a line shows the run is still to choose, in
// five treatments with ?line=1..5:
// 1, tint: the path turns a calm green, lighter than the cards, drawn in
//    behind a brighter head;
// 2, glass: a beam of light runs along the line once, which then settles
//    to a soft lit glass;
// 3, dots: a few small dots ride the line once, like data on its way, and
//    the path they took stays only a little stronger;
// 4, rail: the line becomes a pale rail that a thin green core fills,
//    like progress;
// 5, ports: the line keeps its tone; only the ports at both its ends light
//    up, and the cards do the talking;
// 6 and 7, tube: every line is drawn as a tube with rounded turns, lanes
//    sharing their run like a T; the path that has run turns a solid bright
//    tone (6 blue, 7 mint) behind an open ring where it leaves its card,
//    and a near-white light passes through it once as it runs.
// Nothing loops. Under reduced motion nothing travels: states change in place.

export type RunLine = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const LINES: RunLine[] = [1, 2, 3, 4, 5, 6, 7];

/** The treatments that draw every line as a tube with rounded turns. */
export const tubeLines = new Set<RunLine>([6, 7]);

/** The line treatment a run takes, from the page's address (?line=1..5), the tint unless asked. */
export const lineOf = (search: string): RunLine =>
  LINES.find(
    (line) => String(line) === new URLSearchParams(search).get("line")
  ) ?? 1;

// How long a moving head or beam is, as a share of its line.
const HEAD = 0.08;
const BEAM = 0.18;
// The dots that ride a line, and the share of the line between them.
const DOTS = 3;
const DOT_GAP = 0.06;
// The light that passes through a tube, as a share of its line.
const LIGHT = 0.14;
// An open ring's radius, where a tube leaves its card, and a cap's, where it arrives.
const RING = 9;
const CAP = 4.5;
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

const portOn = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.4)" },
  to: { opacity: 1, transform: "none" },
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
    boxShadow: `${shadow.lg}, 0 0 0 1.5px color-mix(in oklab, ${colors.mintDeep} 55%, transparent)`,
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
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  // Over the cards, as the cards' own ports are.
  over: { zIndex: 3 },
  path: {
    fill: "none",
    strokeLinecap: "round",
  },
  // 1: a calm green, a little lighter than the line it covers.
  tint: {
    stroke: `color-mix(in oklab, ${colors.mintDeep} 55%, ${colors.mint})`,
    strokeWidth: 1.5,
  },
  tintHead: {
    stroke: colors.mint,
    strokeWidth: 2.5,
    filter: `drop-shadow(0 0 3px color-mix(in oklab, ${colors.mint} 70%, transparent))`,
  },
  // 2: glass, a wide faint glow round a fine bright core, and its beam.
  glassGlow: {
    stroke: `color-mix(in oklab, ${colors.mint} 20%, transparent)`,
    strokeWidth: 6,
  },
  glassCore: {
    stroke: `color-mix(in oklab, ${colors.mint} 75%, ${colors.card})`,
    strokeWidth: 1.25,
  },
  beam: {
    stroke: colors.mint,
    strokeWidth: 2.5,
    filter: `drop-shadow(0 0 4px ${colors.mint})`,
  },
  // 3: the dots, and the path they leave a little stronger.
  dots: {
    stroke: colors.mint,
    strokeWidth: 5,
    filter: `drop-shadow(0 0 3px color-mix(in oklab, ${colors.mint} 70%, transparent))`,
  },
  dotsPath: {
    stroke: `color-mix(in oklab, ${colors.mintDeep} 30%, transparent)`,
    strokeWidth: 1.5,
  },
  // 4: a pale rail and the thin core that fills it.
  rail: {
    stroke: `color-mix(in oklab, ${colors.mint} 24%, transparent)`,
    strokeWidth: 6,
    transitionProperty: "opacity",
    transitionDuration: { default: "250ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  railCore: {
    stroke: `color-mix(in oklab, ${colors.mintDeep} 45%, ${colors.mint})`,
    strokeWidth: 1.5,
  },
  // 5: a port lit at a line's end.
  // 6 and 7: the solid tube, its open ring, and the light through it.
  tubeBlue: {
    stroke: `oklch(from ${colors.info} 0.66 0.17 h)`,
    strokeWidth: 3.5,
  },
  tubeMint: {
    stroke: colors.mint,
    strokeWidth: 3.5,
  },
  ringBlue: {
    fill: colors.card,
    stroke: `oklch(from ${colors.info} 0.66 0.17 h)`,
    strokeWidth: 3.5,
  },
  ringMint: {
    fill: colors.card,
    stroke: colors.mint,
    strokeWidth: 3.5,
  },
  capBlue: { fill: `oklch(from ${colors.info} 0.66 0.17 h)` },
  capMint: { fill: colors.mint },
  light: {
    stroke: `color-mix(in oklab, ${colors.card} 85%, transparent)`,
    strokeWidth: 1.75,
    filter: `drop-shadow(0 0 2px ${colors.card})`,
  },
  ring: {
    transformBox: "fill-box",
    transformOrigin: "center",
    animationName: { default: portOn, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
    animationTimingFunction: motion.easeOut,
    animationFillMode: "both",
  },
  // A halo round the card's own port, which sits over it.
  port: {
    fill: `color-mix(in oklab, ${colors.mint} 45%, transparent)`,
    stroke: colors.mint,
    strokeWidth: 1,
    transformBox: "fill-box",
    transformOrigin: "center",
    animationName: { default: portOn, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
    animationTimingFunction: motion.easeOut,
    animationFillMode: "both",
    filter: `drop-shadow(0 0 4px color-mix(in oklab, ${colors.mint} 60%, transparent))`,
  },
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
  check: { color: colors.success, display: "inline-flex" },
});

/** A card's styles for how it stands in the run. */
export const runStyleOf = (state: CardState) => {
  const by = {
    waiting: styles.waitingDim,
    skipped: styles.skipped,
    failed: styles.failed,
    running: styles.running,
    done: null,
  };
  return [styles.card, by[state.kind]];
};

/** How long a step took, as a person reads it: milliseconds under a second, seconds from there. */
const tookOf = (took: number, locale: string) =>
  took < 1000
    ? new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "narrow",
      }).format(took)
    : new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "second",
        unitDisplay: "narrow",
        maximumFractionDigits: 1,
      }).format(took / 1000);

/** A card's pill for how it stands in the run; none while it waits. */
export const RunPill = ({ state }: { state: CardState }) => {
  const { t, i18n } = useLingui();
  if (state.kind === "waiting") {
    return null;
  }
  const took = state.kind === "done" ? tookOf(state.took, i18n.locale) : "";
  const pills = {
    running:
      state.kind === "running" && state.again ? (
        <Badge size="sm" variant="warning">{t`Retries`}</Badge>
      ) : (
        <Badge dot size="sm" variant="default">{t`Running`}</Badge>
      ),
    failed: <Badge size="sm" variant="destructive">{t`Failed`}</Badge>,
    skipped: <Badge size="sm" variant="outline">{t`Skipped`}</Badge>,
    done: (
      <Badge icon={CheckIcon} size="sm" variant="success">
        {took}
      </Badge>
    ),
  };
  // Keyed by the state, so each new one arrives with its own small rise.
  const key = state.kind === "running" && state.again ? "again" : state.kind;
  return (
    <span key={key} {...stylex.props(styles.pill)}>
      {pills[state.kind]}
    </span>
  );
};

/** The share of a line that `share` of its time has drawn, eased out. */
const drawnTo = (share: number) => easeOut(share);

/** A path drawn from its start as far as `to` of its length. */
const Reveal = ({
  d,
  to,
  style,
}: {
  d: string;
  to: number;
  style: stylex.StyleXStyles;
}) => (
  <path
    d={d}
    pathLength={1}
    strokeDasharray="1 1"
    strokeDashoffset={1 - to}
    {...stylex.props(styles.path, style)}
  />
);

/** A short stretch of a path, ending at `at` of its length: a head or a beam. */
const Stretch = ({
  d,
  at,
  long,
  style,
}: {
  d: string;
  at: number;
  long: number;
  style: stylex.StyleXStyles;
}) => (
  <path
    d={d}
    pathLength={1}
    strokeDasharray={`${String(long)} 3`}
    strokeDashoffset={long - at}
    {...stylex.props(styles.path, style)}
  />
);

/** 1: the path tints in behind a brighter head. */
const TintLine = ({ d, share }: { d: string; share: number }) => {
  const to = drawnTo(share);
  return (
    <>
      <Reveal d={d} style={styles.tint} to={to} />
      {share < 1 ? (
        <Stretch
          at={to}
          d={d}
          long={Math.min(HEAD, to)}
          style={styles.tintHead}
        />
      ) : null}
    </>
  );
};

/** 2: a beam runs the line once and leaves it lit, as glass. */
const GlassLine = ({ d, share }: { d: string; share: number }) => {
  // The beam runs from just before the line's start to just past its end.
  const at = drawnTo(share) * (1 + BEAM);
  const lit = Math.min(1, at);
  return (
    <>
      <Reveal d={d} style={styles.glassGlow} to={lit} />
      <Reveal d={d} style={styles.glassCore} to={lit} />
      {share < 1 ? (
        <Stretch at={at} d={d} long={BEAM} style={styles.beam} />
      ) : null}
    </>
  );
};

/** 3: a few dots ride the line once and fade as they arrive. */
const DotsLine = ({ d, share }: { d: string; share: number }) => {
  const to = drawnTo(share);
  const pattern = [
    ...Array.from({ length: DOTS - 1 }, () => `0 ${String(DOT_GAP)}`),
    "0 3",
  ].join(" ");
  const lead = (DOTS - 1) * DOT_GAP;
  return (
    <>
      <Reveal d={d} style={styles.dotsPath} to={to} />
      {share < 1 ? (
        <path
          d={d}
          opacity={Math.min(1, (1 - share) * 4)}
          pathLength={1}
          strokeDasharray={pattern}
          strokeDashoffset={lead - to}
          {...stylex.props(styles.path, styles.dots)}
        />
      ) : null}
    </>
  );
};

/** 4: a pale rail the line's length, filled by a thin core. */
const RailLine = ({ d, share }: { d: string; share: number }) => (
  <>
    <path d={d} {...stylex.props(styles.path, styles.rail)} />
    <Reveal d={d} style={styles.railCore} to={drawnTo(share)} />
  </>
);

/** A path's two ends, from its first and last points. */
const endsOf = (d: string): [[number, number], [number, number]] => {
  const figures = (d.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
  const at = (index: number) => figures.at(index) ?? 0;
  return [
    [at(0), at(1)],
    [at(-2), at(-1)],
  ];
};

/** 5: the line keeps its tone; the ports at its ends light, the start as the run leaves, the end as it arrives. */
const PortsLine = ({ d, share }: { d: string; share: number }) => {
  const [start, end] = endsOf(d);
  return (
    <>
      <circle
        cx={start[0]}
        cy={start[1]}
        r={7}
        {...stylex.props(styles.port)}
      />
      {share >= 1 ? (
        <circle cx={end[0]} cy={end[1]} r={7} {...stylex.props(styles.port)} />
      ) : null}
    </>
  );
};

/** 6 and 7: the tube fills solid as a near-white light passes through it, from an open ring at its start. */
const TubeLine = ({
  d,
  share,
  mint,
}: {
  d: string;
  share: number;
  mint: boolean;
}) => {
  const to = drawnTo(share);
  return (
    <>
      <Reveal d={d} style={mint ? styles.tubeMint : styles.tubeBlue} to={to} />
      {share < 1 ? (
        <Stretch
          at={to}
          d={d}
          long={Math.min(LIGHT, to)}
          style={styles.light}
        />
      ) : null}
    </>
  );
};

const TubeBlue = ({ d, share }: { d: string; share: number }) => (
  <TubeLine d={d} mint={false} share={share} />
);

const TubeMint = ({ d, share }: { d: string; share: number }) => (
  <TubeLine d={d} mint share={share} />
);

const LINE_PARTS = {
  1: TintLine,
  2: GlassLine,
  3: DotsLine,
  4: RailLine,
  5: PortsLine,
  6: TubeBlue,
  7: TubeMint,
};

/** The run drawn over the lines it has reached, in treatment `line`. */
export const RunLayer = ({
  drawn,
  script,
  time,
  line,
}: {
  drawn: { link: Link; d: string }[];
  script: RunScript;
  time: number;
  line: RunLine;
}) => {
  const reduced = still();
  const Part = LINE_PARTS[line];
  return (
    <svg aria-hidden="true" {...stylex.props(styles.svg)}>
      {drawn.map(({ link, d }) => {
        const at = lineAt(script, link.id, time);
        if (at === null || at.skipped) {
          return null;
        }
        return <Part d={d} key={link.id} share={reduced ? 1 : at.share} />;
      })}
    </svg>
  );
};

/**
 * The tube's ends, over the cards, in place of the cards' own ports (which
 * `litEnds` hides): an open ring on the card's edge where it leaves, a
 * filled cap where it has arrived.
 */
export const RunPorts = ({
  drawn,
  script,
  time,
  line,
}: {
  drawn: { link: Link; d: string }[];
  script: RunScript;
  time: number;
  line: RunLine;
}) => {
  if (!tubeLines.has(line)) {
    return null;
  }
  const mint = line === 7;
  return (
    <svg aria-hidden="true" {...stylex.props(styles.svg, styles.over)}>
      {drawn.map(({ link, d }) => {
        const at = lineAt(script, link.id, time);
        if (at === null || at.skipped) {
          return null;
        }
        const [start, end] = endsOf(d);
        return (
          <g key={link.id}>
            <circle
              cx={start[0]}
              cy={start[1]}
              r={RING}
              {...stylex.props(
                mint ? styles.ringMint : styles.ringBlue,
                styles.ring
              )}
            />
            {at.share >= 1 || still() ? (
              <circle
                cx={end[0]}
                cy={end[1]}
                r={CAP}
                {...stylex.props(
                  mint ? styles.capMint : styles.capBlue,
                  styles.ring
                )}
              />
            ) : null}
          </g>
        );
      })}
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
    unitDisplay: "narrow",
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
