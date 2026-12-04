import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, PlayIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import {
  GmailLogo,
  GraspLogo,
  MicrosoftLogo,
  MistralLogo,
} from "../../connections/brand-logos.ts";
import type { NodeEntry } from "./node-entry.ts";
import { StepHead } from "./step-head.tsx";

// A running workflow (concept/workflow-nodes only): one card for a run as it
// goes, after the person's reference. Its steps down a rail: a done step a
// check, the line after it lit; the step it is on a spinner, with what it is
// doing in a word that shimmers and what it has done so far on a branch the
// rail bends out to and back from; a step to come an open ring; a step that waits for a person a
// dashed ring and an Approval badge. Each step carries its app's own logo
// (the canvas shows real logos) and how long it took. The run plays itself
// on a loop here, a step a beat, so the studio shows it moving.

// The rail's geometry, in px, for the curves drawn in SVG: the mark's column
// is Damsko's small control (32px), so the rail runs down its middle; a
// branch bends out under the step's logo tile (the column's 32px, the 12px
// gap, half the 24px tile) in a curve as tall as space-5, and each of its
// lines is as tall as space-7.
const RAIL = 16;
const BRANCH = 56;
const BEND = 20;
const LINE = 28;

// The light: one short stretch of the path, lit, travelling its length
// (pathLength 100) on Damsko's stepper travel time. Still under reduced
// motion: the line is lit, nothing moves.
const travel = stylex.keyframes({
  from: { strokeDashoffset: 116 },
  to: { strokeDashoffset: 0 },
});

const styles = stylex.create({
  steps: { display: "flex", flexDirection: "column" },
  step: {
    display: "grid",
    gridTemplateColumns: `${size.controlSm} minmax(0, 1fr)`,
    columnGap: space["3"],
  },
  // The rail: the mark, then the line down to the next step's mark.
  rail: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  },
  mark: {
    display: "grid",
    placeItems: "center",
    width: size.controlSm,
    height: size.controlSm,
    flexShrink: 0,
  },
  done: {
    width: space["5"],
    height: space["5"],
    borderRadius: radius.full,
    backgroundColor: colors.mintDeep,
    color: colors.primaryForegroundOnColor,
  },
  ring: {
    width: space["4"],
    height: space["4"],
    borderRadius: radius.full,
    borderWidth: size.ringWidth,
    borderStyle: "solid",
    borderColor: colors.borderStrongColor,
  },
  waiting: { borderStyle: "dashed", borderColor: colors.warning },
  // A stretch of rail: a straight drawn line, as tall as the step.
  lineBox: {
    flexGrow: 1,
    flexBasis: 0,
    height: 0,
    width: space["2"],
    minHeight: space["3"],
    overflow: "visible",
  },
  // How a drawn line looks: round, as thick as the stepper's line and half
  // again, quiet until the step before it is done.
  stroke: {
    fill: "none",
    stroke: colors.border,
    strokeWidth: `calc(1.5 * ${size.stepperLine})`,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  lit: { stroke: colors.mintDeep },
  light: {
    // A near-white glint reads as light on the lit line in both themes.
    stroke: colors.primaryForegroundOnColor,
    strokeDasharray: "16 100",
    animationName: {
      default: travel,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: duration.stepperTravel,
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    opacity: { default: 0.85, "@media (prefers-reduced-motion: reduce)": 0 },
  },
  // The step's row: logo, name, then its state and time at the end.
  body: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    paddingBlockEnd: space["2"],
  },
  bodyTight: { paddingBlockEnd: 0 },
  // Its state and time: one line, never squeezed.
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    whiteSpace: "nowrap",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: size.controlSm,
    minWidth: 0,
  },
  name: { flexGrow: 1, minWidth: 0 },
  // The running step's branch: the rail bends out under its logo, runs past
  // what it has done so far, and bends back to the next step.
  branch: (count: number) => ({
    position: "relative",
    gridColumn: "1 / -1",
    height: `${2 * BEND + count * LINE}px`,
  }),
  branchDraw: {
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: 0,
    width: `${BRANCH + 8}px`,
    height: "100%",
    overflow: "visible",
  },
  branchLines: {
    position: "absolute",
    insetBlockStart: `${BEND}px`,
    insetInlineStart: `${BRANCH + 16}px`,
    insetInlineEnd: 0,
    display: "flex",
    flexDirection: "column",
  },
  branchLine: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    height: `${LINE}px`,
    minWidth: 0,
  },
  dot: { fill: colors.card, stroke: colors.mintDeep, strokeWidth: 2 },
  dotNow: { fill: colors.mintDeep },
  dotHalo: {
    fill: "none",
    stroke: colors.mintDeep,
    strokeWidth: 1.5,
    opacity: 0.4,
  },
});

type State = "done" | "running" | "waiting" | "pending";

interface Step {
  id: string;
  name: string;
  app: { name: string; logo?: IconData };
  state: State;
  /** How long it took, or has taken so far. */
  took?: string;
  /** What it is doing, in a word, while it runs. */
  doing?: string;
  /** What it has done so far, while it runs. */
  lines?: readonly { title: string; detail: string; running: boolean }[];
}

/** How many beats one loop of the run takes, and how long a beat is. */
const beats = 12;
const beat = 1200;

/** The run at one beat: five steps, the fourth working, then a person's turn. */
const useRun = (at: number): { steps: Step[]; done: number } => {
  const { t } = useLingui();
  const exact = { name: "Exact" };
  const outlook = { name: "Microsoft", logo: MicrosoftLogo };
  // Booking works for eight beats, a line every two or three, then waits.
  const booked = at >= 8;
  const shown = Math.min(3, Math.floor(at / 3) + 1);
  const lineCount = 5;
  const all = [
    { title: t`Found Drukkerij Delta`, detail: t`Relation 20114` },
    { title: t`Matched order PO-2291`, detail: "€1.240" },
    {
      title: t`Added the invoice lines`,
      detail: t`${lineCount} of ${lineCount}`,
    },
  ];
  const words = [t`Finding`, t`Matching`, t`Booking`];
  const inSeconds = (seconds: number) => t`${seconds} s`;
  const inMinutes = (minutes: number) => t`${minutes} min`;
  const seconds = 3 + Math.min(at, 8);
  const steps: Step[] = [
    {
      id: "in",
      name: t`Invoice comes in`,
      app: { name: "Gmail", logo: GmailLogo },
      state: "done",
      took: inSeconds(1),
    },
    {
      id: "read",
      name: t`Read the invoice`,
      app: { name: "Mistral", logo: MistralLogo },
      state: "done",
      took: inSeconds(2),
    },
    {
      id: "lead",
      name: t`Ask the team lead`,
      app: outlook,
      state: "done",
      took: inMinutes(4),
    },
    {
      id: "book",
      name: t`Book the invoice in Exact`,
      app: exact,
      state: booked ? "done" : "running",
      took: inSeconds(seconds),
      doing: words[shown - 1],
      lines: booked
        ? undefined
        : all.slice(0, shown).map((line, index) => ({
            ...line,
            running: index === shown - 1,
          })),
    },
    {
      id: "vat",
      name: t`Finance checks the VAT`,
      app: outlook,
      state: booked ? "waiting" : "pending",
    },
  ];
  return {
    steps,
    done: steps.filter((step) => step.state === "done").length,
  };
};

/** The run's beat, a loop: it starts over once the person's turn has shown. */
const useBeat = () => {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setAt((now) => (now + 1) % beats);
    }, beat);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return at;
};

/** A step's mark on the rail. */
const Mark = ({ state }: { state: State }) => {
  const { t } = useLingui();
  if (state === "done") {
    return (
      <span {...stylex.props(styles.mark, styles.done)}>
        <Icon icon={CheckIcon} />
      </span>
    );
  }
  if (state === "running") {
    return (
      <span {...stylex.props(styles.mark)}>
        <Spinner aria-label={t`Working`} />
      </span>
    );
  }
  return (
    <span {...stylex.props(styles.mark)}>
      <span
        {...stylex.props(styles.ring, state === "waiting" && styles.waiting)}
      />
    </span>
  );
};

/**
 * A straight stretch of rail, lit once the step before it is done. Light runs
 * only along the stretch into the step the run is at, so it points there.
 */
const RailLine = ({ lit, flowing }: { lit: boolean; flowing: boolean }) => (
  <svg
    aria-hidden="true"
    preserveAspectRatio="none"
    viewBox="0 0 8 100"
    {...stylex.props(styles.lineBox)}
  >
    <path
      d="M4 0 V100"
      pathLength={100}
      vectorEffect="non-scaling-stroke"
      {...stylex.props(styles.stroke, lit && styles.lit)}
    />
    {flowing ? (
      <path
        d="M4 0 V100"
        pathLength={100}
        vectorEffect="non-scaling-stroke"
        {...stylex.props(styles.stroke, styles.light)}
      />
    ) : null}
  </svg>
);

/** The running step's branch: out under its logo, past each line, back. */
const Branch = ({
  lines,
}: {
  lines: readonly { title: string; detail: string; running: boolean }[];
}) => {
  const height = 2 * BEND + lines.length * LINE;
  const r = BEND / 2;
  // Down from the mark, a curve out to the branch, down past the lines, a
  // curve back to the rail: each curve two quarter turns, as in the reference.
  // Lit up to the line it is working on, quiet after it: the light runs
  // only where the run has been.
  const running = lines.findIndex((line) => line.running);
  const now = running === -1 ? lines.length - 1 : running;
  const nowY = BEND + now * LINE + LINE / 2;
  const lit = [
    `M${RAIL} 0`,
    `Q${RAIL} ${r} ${(RAIL + BRANCH) / 2} ${r}`,
    `Q${BRANCH} ${r} ${BRANCH} ${BEND}`,
    `V${nowY}`,
  ].join(" ");
  const rest = [
    `M${BRANCH} ${nowY}`,
    `V${height - BEND}`,
    `Q${BRANCH} ${height - r} ${(RAIL + BRANCH) / 2} ${height - r}`,
    `Q${RAIL} ${height - r} ${RAIL} ${height}`,
  ].join(" ");
  return (
    <div {...stylex.props(styles.branch(lines.length))}>
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${BRANCH + 8} ${height}`}
        {...stylex.props(styles.branchDraw)}
      >
        <path d={rest} {...stylex.props(styles.stroke)} />
        <path d={lit} {...stylex.props(styles.stroke, styles.lit)} />
        <path
          d={lit}
          pathLength={100}
          {...stylex.props(styles.stroke, styles.light)}
        />
        {lines.map((line, index) => {
          const y = BEND + index * LINE + LINE / 2;
          return line.running ? (
            <g key={line.title}>
              <circle
                cx={BRANCH}
                cy={y}
                r={7}
                {...stylex.props(styles.dotHalo)}
              />
              <circle
                cx={BRANCH}
                cy={y}
                r={4}
                {...stylex.props(styles.dotNow)}
              />
            </g>
          ) : (
            <circle
              cx={BRANCH}
              cy={y}
              key={line.title}
              r={3}
              {...stylex.props(styles.dot)}
            />
          );
        })}
      </svg>
      <ol {...stylex.props(styles.branchLines)}>
        {lines.map((line) => (
          <li key={line.title} {...stylex.props(styles.branchLine)}>
            <Text
              as="span"
              color={line.running ? "default" : "muted"}
              size="sm"
              style={styles.name}
              truncate
            >
              {line.running ? <Shimmer>{line.title}</Shimmer> : line.title}
            </Text>
            <Text as="span" color="muted" size="sm">
              {line.detail}
            </Text>
          </li>
        ))}
      </ol>
    </div>
  );
};

/** The steps down their rail. */
const RunSteps = ({ steps }: { steps: readonly Step[] }) => {
  const { t } = useLingui();
  return (
    <ol {...stylex.props(styles.steps)}>
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        const branched = step.lines !== undefined;
        return (
          <li key={step.id} {...stylex.props(styles.step)}>
            <span {...stylex.props(styles.rail)}>
              <Mark state={step.state} />
              {last || branched ? null : (
                <RailLine
                  flowing={
                    step.state === "done" && steps[index + 1]?.state !== "done"
                  }
                  lit={step.state === "done"}
                />
              )}
            </span>
            <div {...stylex.props(styles.body, branched && styles.bodyTight)}>
              <div {...stylex.props(styles.row)}>
                <BrandIcon
                  decorative
                  logo={step.app.logo}
                  name={step.app.name}
                  size="xs"
                  tile
                />
                <Text
                  as="span"
                  color={step.state === "pending" ? "muted" : "default"}
                  size="sm"
                  style={styles.name}
                  truncate
                  weight={step.state === "running" ? "medium" : "normal"}
                >
                  {step.name}
                </Text>
                <span {...stylex.props(styles.end)}>
                  {step.state === "running" && step.doing !== undefined ? (
                    <Text as="span" size="sm">
                      <Shimmer>{step.doing}</Shimmer>
                    </Text>
                  ) : null}
                  {step.state === "waiting" ? (
                    <Badge size="sm" variant="warning">{t`Approval`}</Badge>
                  ) : null}
                  {step.took === undefined ||
                  step.state === "waiting" ? null : (
                    <Text as="span" color="muted" size="sm">
                      {step.took}
                    </Text>
                  )}
                </span>
              </div>
            </div>
            {step.lines === undefined ? null : <Branch lines={step.lines} />}
          </li>
        );
      })}
    </ol>
  );
};

/** The run's card: its workflow, how far it is, its steps as they go. */
const RunCard = () => {
  const { t } = useLingui();
  const run = useRun(useBeat());
  const { done } = run;
  const total = run.steps.length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t`Book incoming invoices`}</CardTitle>
        <CardAction>
          <Text as="span" color="muted" size="sm">
            {t`${done} of ${total}`}
          </Text>
        </CardAction>
      </CardHeader>
      <CardContent>
        <RunSteps steps={run.steps} />
      </CardContent>
    </Card>
  );
};

/** The run opened: the same steps in the panel, under the run's head. */
const RunPanel = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const run = useRun(useBeat());
  const waiting = run.steps.some((step) => step.state === "waiting");
  return (
    <SidePanel aria-label={t`Run`} framed>
      <SidePanelContent>
        <StepHead
          line={t`Run 320 · factuur-0412.pdf`}
          mark={
            <BrandIcon
              decorative
              logo={GraspLogo}
              name="Grasp"
              size="sm"
              tile
            />
          }
          name={t`Book incoming invoices`}
          onClose={onClose}
          state={
            waiting ? (
              <Badge size="sm" variant="warning">{t`Waits for you`}</Badge>
            ) : (
              <Badge size="sm" variant="info">{t`Running`}</Badge>
            )
          }
        />
        <SidePanelSection card={false} title={t`Steps`}>
          <RunSteps steps={run.steps} />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

export const runNode: NodeEntry = {
  id: "run",
  icon: PlayIcon,
  name: msg`A running workflow`,
  sdk: "today",
  directions: [
    {
      id: "a",
      name: msg`Live card`,
      idea: msg`One card for a run as it goes: each step on a rail with its app's logo and time, the step it is on saying what it does, and a person's turn marked.`,
      card: () => <RunCard />,
      panel: ({ onClose }) => <RunPanel onClose={onClose} />,
    },
  ],
};
