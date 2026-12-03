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
import type { BoardCard, Link } from "./build-graph.ts";
import { CARD_H, CARD_W } from "./build-layout.ts";
import { cardAt, easeOut, lineAt } from "./run-script.ts";
import type { CardState, RunScript } from "./run-script.ts";

// How a run looks on the canvas (concept/workflow-canvas only), in three
// looks to choose from with ?run=a|b|c. Every look shares the cards' pills
// (Running, the time a step took, Skipped, Failed, Retries) and fades back
// the lane an If did not take; what moves differs:
// - a, light: a short beam runs along each line and hands the run to the
//   next card, whose edge glows once as it takes it;
// - b, fill: each line fills with the brand's tone from its start to its
//   end, and each card's edge fills as it runs: no glow, nothing loops;
// - c, focus: the view follows the step that runs, what the run has not
//   reached waits dimmed, the path lights up behind it, and a summary
//   closes the run.
// Under reduced motion nothing travels: states change in place.

export type RunLook = "a" | "b" | "c";

/** The look a run takes, from the page's address (?run=a|b|c), the light beam unless asked. */
export const lookOf = (search: string): RunLook => {
  const asked = new URLSearchParams(search).get("run");
  return asked === "b" || asked === "c" ? asked : "a";
};

// A card's corners, as drawn, for an edge that fills around it.
const CARD_RADIUS = 24;
// How long the beam is, as a share of its line.
const BEAM = 0.16;
// How long a run's last state stays before the summary, in the focus look.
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

const glow = stylex.keyframes({
  "0%": {
    boxShadow: `${shadow.md}, 0 0 0 0 color-mix(in oklab, ${colors.mint} 0%, transparent), 0 0 0 0 color-mix(in oklab, ${colors.mint} 0%, transparent)`,
  },
  "35%": {
    boxShadow: `${shadow.md}, 0 0 0 2px color-mix(in oklab, ${colors.mint} 60%, transparent), 0 0 28px 2px color-mix(in oklab, ${colors.mint} 30%, transparent)`,
  },
  "100%": {
    boxShadow: `${shadow.md}, 0 0 0 1.5px color-mix(in oklab, ${colors.mint} 55%, transparent), 0 0 14px 0 color-mix(in oklab, ${colors.mint} 12%, transparent)`,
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
  glowOnce: {
    // The beam's light, taken up by the card's edge once.
    animationName: { default: glow, [media.reducedMotion]: "none" },
    animationDuration: "1100ms",
    animationTimingFunction: motion.easeOut,
    animationFillMode: "both",
    boxShadow: `${shadow.md}, 0 0 0 1.5px color-mix(in oklab, ${colors.mint} 55%, transparent)`,
  },
  doneLight: {
    boxShadow: `${shadow.md}, 0 0 0 1px color-mix(in oklab, ${colors.mint} 45%, transparent)`,
  },
  doneSolid: {
    boxShadow: `${shadow.md}, 0 0 0 1.5px ${colors.primary}`,
  },
  focusRunning: {
    boxShadow: `${shadow.lg}, 0 0 0 1.5px color-mix(in oklab, ${colors.primary} 70%, transparent)`,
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
  path: {
    fill: "none",
    strokeLinecap: "round",
  },
  beam: {
    stroke: colors.mint,
    strokeWidth: 3,
    filter: `drop-shadow(0 0 5px ${colors.mint}) drop-shadow(0 0 2px ${colors.mint})`,
  },
  trail: {
    stroke: colors.mint,
    strokeWidth: 2,
    opacity: 0.7,
  },
  fill: {
    stroke: colors.primary,
    strokeWidth: 2,
  },
  lit: {
    stroke: colors.primary,
    strokeWidth: 2.5,
    filter: `drop-shadow(0 0 3px color-mix(in oklab, ${colors.primary} 45%, transparent))`,
  },
  edge: {
    stroke: colors.primary,
    strokeWidth: 2,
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

/** A card's styles for how it stands in the run, in `look`. */
export const runStyleOf = (state: CardState, look: RunLook) => {
  const by = {
    waiting: [look === "c" && styles.waitingDim],
    skipped: [styles.skipped],
    failed: [styles.failed],
    running: [
      look === "a" && styles.glowOnce,
      look === "c" && styles.focusRunning,
    ],
    done: [look === "a" && styles.doneLight, look === "b" && styles.doneSolid],
  };
  return [styles.card, ...by[state.kind]];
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

/** A rounded rectangle round a card, from its top's middle clockwise, for an edge that fills. */
const edgeOf = (card: BoardCard) => {
  const left = card.x - CARD_W / 2;
  const right = card.x + CARD_W / 2;
  const top = card.y;
  const bottom = card.y + CARD_H;
  const r = CARD_RADIUS;
  return [
    `M ${String(card.x)} ${String(top)}`,
    `H ${String(right - r)}`,
    `Q ${String(right)} ${String(top)} ${String(right)} ${String(top + r)}`,
    `V ${String(bottom - r)}`,
    `Q ${String(right)} ${String(bottom)} ${String(right - r)} ${String(bottom)}`,
    `H ${String(left + r)}`,
    `Q ${String(left)} ${String(bottom)} ${String(left)} ${String(bottom - r)}`,
    `V ${String(top + r)}`,
    `Q ${String(left)} ${String(top)} ${String(left + r)} ${String(top)}`,
    "Z",
  ].join(" ");
};

/** What a line shows of the run in the light look: the beam on its way, then a faint trail. */
const LightLine = ({ d, share }: { d: string; share: number }) => {
  if (share >= 1) {
    return (
      <path d={d} pathLength={1} {...stylex.props(styles.path, styles.trail)} />
    );
  }
  // The beam runs from just before the line's start to its end, eased out.
  const at = easeOut(share) * (1 + BEAM);
  return (
    <path
      d={d}
      pathLength={1}
      strokeDasharray={`${String(BEAM)} ${String(2)}`}
      strokeDashoffset={BEAM - at}
      {...stylex.props(styles.path, styles.beam)}
    />
  );
};

/** What a line shows of the run in the fill and focus looks: the brand's tone, as far as the run has come. */
const FillLine = ({
  d,
  share,
  look,
}: {
  d: string;
  share: number;
  look: RunLook;
}) => (
  <path
    d={d}
    pathLength={1}
    strokeDasharray="1 1"
    strokeDashoffset={1 - easeOut(share)}
    {...stylex.props(styles.path, look === "c" ? styles.lit : styles.fill)}
  />
);

/** The run drawn over the lines: what moves along them, and the fill look's card edges. */
export const RunLayer = ({
  drawn,
  cards,
  script,
  time,
  look,
}: {
  drawn: { link: Link; d: string }[];
  cards: BoardCard[];
  script: RunScript;
  time: number;
  look: RunLook;
}) => {
  const reduced = still();
  return (
    <svg aria-hidden="true" {...stylex.props(styles.svg)}>
      {drawn.map(({ link, d }) => {
        const at = lineAt(script, link.id, time);
        if (at === null || at.skipped) {
          return null;
        }
        const share = reduced ? 1 : at.share;
        return look === "a" ? (
          <LightLine d={d} key={link.id} share={share} />
        ) : (
          <FillLine d={d} key={link.id} look={look} share={share} />
        );
      })}
      {look === "b"
        ? cards.map((card) => {
            const state = cardAt(script, card.id, time);
            if (state.kind !== "running") {
              return null;
            }
            return (
              <path
                d={edgeOf(card)}
                key={card.id}
                pathLength={1}
                strokeDasharray="1 1"
                strokeDashoffset={1 - (reduced ? 1 : easeOut(state.share))}
                {...stylex.props(styles.path, styles.edge)}
              />
            );
          })
        : null}
    </svg>
  );
};

/** The lines a run fades back: those of a lane it skipped, and in the focus look those it has not reached. */
export const fadedOf = (
  links: Link[],
  script: RunScript | null,
  time: number | null,
  look: RunLook
): Set<string> => {
  const faded = new Set<string>();
  if (script === null || time === null) {
    return faded;
  }
  for (const link of links) {
    const at = lineAt(script, link.id, time);
    if (at?.skipped === true || (look === "c" && at === null)) {
      faded.add(link.id);
    }
  }
  return faded;
};

/** The close of a run in the focus look: how long it took, how many steps ran, how many it skipped. */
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
