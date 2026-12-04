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
// summary closes the run. Along each line it reaches a short bar of mint
// light passes inside the line, exactly its width, and drains into the
// next card's port; the line is left as it rested. Everything is drawn
// from the run's clock: nothing loops, and under reduced motion no light
// travels at all.

// How long a run's last state stays before the summary.
const SETTLE = 400;
// The bar of light: its length in pixels, where along it (head to tail) its
// light starts to fall away, its soft start, and how many slices draw its
// fade.
const BAR = 40;
const FALL = 0.6;
const RISE = 0.14;
const SLICES = 18;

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
  // The light: inside the line, exactly its width, crisp at its sides. Mint,
  // as white reads as a gap in a line on a light ground.
  bar: {
    fill: "none",
    stroke: colors.mint,
    strokeWidth: size.lineStrong,
    strokeLinecap: "butt",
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

/** A card's styles for how it stands in the run. */
export const runStyleOf = (state: CardState) => {
  const by = {
    waiting: [styles.waitingDim],
    skipped: [styles.skipped],
    failed: [styles.failed],
    running: [styles.running],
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

/** A short stretch of a path, ending at `at` of its length. */
const Stretch = ({
  d,
  at,
  long,
  opacity,
}: {
  d: string;
  at: number;
  long: number;
  opacity?: number;
}) => (
  <path
    d={d}
    opacity={opacity}
    pathLength={1}
    strokeDasharray={`${String(long)} 3`}
    strokeDashoffset={long - at}
    {...stylex.props(styles.bar)}
  />
);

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

/** How bright the bar is at `u` of its length, head (0) to tail (1). */
const brightAt = (u: number) => {
  if (u < RISE) {
    return easeOut(u / RISE);
  }
  return u <= FALL ? 1 : (1 - (u - FALL) / (1 - FALL)) ** 2;
};

/** The bar of light along a line `share` of the way, its head running on past the end by its own length so it drains into the port. */
const BarLight = ({ d, share }: { d: string; share: number }) => {
  const span = BAR / lengthOf(d);
  const head = easeOut(share) * (1 + span);
  const slice = span / SLICES;
  return (
    <>
      {Array.from({ length: SLICES }, (_, index) => {
        const at = head - index * slice;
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
            opacity={brightAt((index + 0.5) / SLICES)}
          />
        );
      })}
    </>
  );
};

/** The light of a run along the lines it is travelling. */
export const RunLayer = ({
  drawn,
  script,
  time,
}: {
  drawn: { link: Link; d: string }[];
  script: RunScript;
  time: number;
}) => {
  if (still()) {
    return null;
  }
  return (
    <svg aria-hidden="true" {...stylex.props(styles.svg)}>
      {drawn.map(({ link, d }) => {
        const run = script.lines.get(link.id);
        const at = lineAt(script, link.id, time);
        // The head runs on by the bar's length after the line's own end.
        if (run === undefined || at === null || at.skipped || at.share >= 1) {
          return null;
        }
        return <BarLight d={d} key={link.id} share={at.share} />;
      })}
    </svg>
  );
};

/** The lines a run fades back: those of a lane it skipped, once the run has passed them by. */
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
    if (lineAt(script, link.id, time)?.skipped === true) {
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
