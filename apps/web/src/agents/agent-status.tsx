import type { Agent, AgentWake } from "@grasp-os/shared/agents";
import type { Member } from "@grasp-os/shared/members";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import { Link } from "@grasp-os/ui/components/link";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  Icon,
  PauseIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { nextWakeAt, wakesOn } from "./agent-facts.tsx";
import type { AgentTab } from "./tabs.tsx";

const styles = stylex.create({
  status: {
    fontSize: font.textSm,
    color: colors.mutedForeground,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
  },
  state: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
  },
  stateWord: { color: colors.foreground, fontWeight: font.weightMedium },
  dot: {
    flexShrink: 0,
    alignSelf: "center",
    width: space["2"],
    height: space["2"],
    borderRadius: radius.circle,
  },
  success: { backgroundColor: colors.success },
  neutral: { backgroundColor: colors.mutedForeground },
  danger: { backgroundColor: colors.destructive },
  date: {
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  ok: { color: colors.success, display: "inline-flex" },
  failed: { color: colors.destructive, display: "inline-flex" },
  // Didn't run, for nothing wrong with the agent: paused, or busy.
  quiet: { color: colors.mutedForeground, display: "inline-flex" },
  history: { display: "grid", gap: space["2"] },
  runs: { display: "grid", margin: 0, padding: 0, listStyle: "none" },
  // A run's mark, its title and its date: the date keeps its line, and
  // the title gives way (DAMS-4: Item wraps a trailing date under the
  // title at phone width).
  run: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
    paddingBlock: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  runWords: { display: "grid", minWidth: 0 },
  // Which schedule ran, when there are several: what it is asked, on one line.
  runOpening: {
    overflow: "hidden",
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  runTitle: {
    minWidth: 0,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
});

/** Why a wake-up didn't run, as core says it (agent-wakes.ts). */
type Outcome =
  | "started"
  | "agent.paused"
  | "agent.not_for_you"
  | "permission.person_inactive"
  | "model.no_provider"
  | "agent.busy"
  | "other";

const outcomeOf = (code: string): Outcome =>
  code === "started" ||
  code === "agent.paused" ||
  code === "agent.not_for_you" ||
  code === "permission.person_inactive" ||
  code === "model.no_provider" ||
  code === "agent.busy"
    ? code
    : "other";

/** A run core keeps: each wake-up's last, with how it went. */
interface Run {
  wake: AgentWake;
  at: string;
  outcome: Outcome;
}

/** Each wake-up's last run, the latest first. */
export const runsOf = (wakes: readonly AgentWake[]): Run[] =>
  wakes
    .flatMap((wake) =>
      wake.lastAt === null || wake.lastOutcome === null
        ? []
        : [{ wake, at: wake.lastAt, outcome: outcomeOf(wake.lastOutcome) }]
    )
    .toSorted((a, b) => b.at.localeCompare(a.at));

/** How a run's row marks how it went: ran, didn't for a harmless reason, or failed. */
const markOf = {
  started: { icon: CircleCheckIcon, look: styles.ok },
  "agent.paused": { icon: PauseIcon, look: styles.quiet },
  "agent.busy": { icon: ClockIcon, look: styles.quiet },
  "agent.not_for_you": { icon: CircleAlertIcon, look: styles.failed },
  "permission.person_inactive": { icon: CircleAlertIcon, look: styles.failed },
  "model.no_provider": { icon: CircleAlertIcon, look: styles.failed },
  other: { icon: CircleAlertIcon, look: styles.failed },
} as const;

/** Outcomes that say nothing is wrong with the agent: it ran, was paused, or was still busy. */
const fine = new Set<Outcome>(["started", "agent.paused", "agent.busy"]);

/**
 * The run that makes the agent failing, while it is on: the latest of its
 * schedules' last runs that didn't start for a reason of its own. One
 * schedule that ran since doesn't hide another that failed.
 */
export const failingRun = (
  agent: Agent,
  wakes: readonly AgentWake[]
): Run | undefined =>
  agent.state === "on"
    ? runsOf(wakes.filter(({ state }) => state === "on")).find(
        ({ outcome }) => !fine.has(outcome)
      )
    : undefined;

/** Dates and times as this page writes them. */
const useDates = () => {
  const { i18n } = useLingui();
  const moment = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  const day = new Intl.DateTimeFormat(i18n.locale, {
    day: "numeric",
    month: "short",
  });
  return {
    moment: (iso: string): string => moment.format(new Date(iso)),
    day: (iso: string): string => day.format(new Date(iso)),
  };
};

/** The address of one of the agent's tabs. */
const TabLink = ({
  agentId,
  tab,
  children,
}: {
  agentId: string;
  tab: AgentTab;
  children: string;
}) => (
  <Link asChild>
    <RouterLink
      params={{ agent: agentId }}
      search={{ tab }}
      to="/agents/$agent"
    >
      {children}
    </RouterLink>
  </Link>
);

/** How the agent stands, on the left; who last changed it and when, on the right. */
export const StatusLine = ({
  agent,
  wakes,
  failing,
  people,
  userId,
}: {
  agent: Agent;
  wakes: readonly AgentWake[];
  failing: Run | undefined;
  people: readonly Member[];
  userId: string;
}) => {
  const { t } = useLingui();
  const { moment, day } = useDates();
  const next = nextWakeAt(wakes);
  const ran = wakes.some(({ lastAt }) => lastAt !== null);
  let tone: "success" | "neutral" | "danger" = "success";
  let word = t`On`;
  let detail: string | undefined;
  if (agent.state === "paused") {
    tone = "neutral";
    word = t`Paused`;
  } else if (failing !== undefined) {
    const when = moment(failing.at);
    tone = "danger";
    word = t`Failing`;
    detail = t`Didn't run ${when}`;
  } else if (agent.ownerId !== null) {
    detail = t`Just for you`;
  } else if (wakes.length > 0 && wakesOn(wakes).length === 0) {
    detail = t`Its schedule is paused`;
  } else if (next === undefined) {
    detail = t`Runs when asked`;
  } else {
    const when = moment(next);
    detail = ran ? t`Next run ${when}` : t`First run ${when}`;
  }
  const changedAt = agent.changedAt === null ? undefined : day(agent.changedAt);
  const changedBy = people.find(
    ({ userId: id }) => id === agent.changedBy
  )?.name;
  let changed: string | undefined;
  if (changedAt === undefined) {
    changed = undefined;
  } else if (agent.changedBy === userId) {
    changed = t`Last updated by you · ${changedAt}`;
  } else if (changedBy === undefined) {
    changed = t`Last updated ${changedAt}`;
  } else {
    changed = t`Last updated by ${changedBy} · ${changedAt}`;
  }
  return (
    <span {...stylex.props(styles.status)}>
      <span {...stylex.props(styles.state)}>
        <span aria-hidden="true" {...stylex.props(styles.dot, styles[tone])} />
        <span {...stylex.props(styles.stateWord)}>{word}</span>
        {detail === undefined ? null : <span>· {detail}</span>}
      </span>
      {changed === undefined ? null : <span>{changed}</span>}
    </span>
  );
};

export const RunHistory = ({
  agent,
  wakes,
}: {
  agent: Agent;
  wakes: readonly AgentWake[];
}) => {
  const { t } = useLingui();
  const { moment } = useDates();
  const runs = runsOf(wakes);
  // A paused agent keeps its schedules' times, but runs at none of them.
  const next = agent.state === "on" ? nextWakeAt(wakes) : undefined;
  const titles: Record<Outcome, string> = {
    started: t`Ran on its schedule`,
    "agent.paused": t`Didn't run: the agent was paused`,
    "agent.not_for_you": t`Didn't run: it isn't set up for the person it works for`,
    "permission.person_inactive": t`Didn't run: this person is no longer in the company`,
    "model.no_provider": t`Didn't run: no AI provider is connected`,
    "agent.busy": t`Didn't run: it was still busy`,
    other: t`Didn't run: something went wrong`,
  };
  let empty = t`No runs yet.`;
  if (next !== undefined) {
    const when = moment(next);
    empty = t`No runs yet; the first is ${when}.`;
  }
  return (
    <section {...stylex.props(styles.history)}>
      <SectionHeader title={t`Run history`} variant="group" />
      {runs.length === 0 ? (
        <Empty align="start" size="sm">
          <EmptyHeader>
            <EmptyDescription>{empty}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul {...stylex.props(styles.runs)}>
          {runs.map(({ wake, at, outcome }) => (
            <li key={wake.id} {...stylex.props(styles.run)}>
              <span {...stylex.props(markOf[outcome].look)}>
                <Icon icon={markOf[outcome].icon} />
              </span>
              <span {...stylex.props(styles.runWords)}>
                <span {...stylex.props(styles.runTitle)}>
                  {titles[outcome]}
                </span>
                {runs.length > 1 ? (
                  <span {...stylex.props(styles.runOpening)}>
                    {wake.opening}
                  </span>
                ) : null}
              </span>
              <span {...stylex.props(styles.date)}>{moment(at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** Why it is failing, and the next step where there is one. */
export const FailingAlert = ({
  agent,
  run,
  editable,
}: {
  agent: Agent;
  run: Run;
  editable: boolean;
}) => {
  const { t } = useLingui();
  const { moment } = useDates();
  const when = moment(run.at);
  const why: Record<
    Exclude<Outcome, "started" | "agent.paused" | "agent.busy">,
    string
  > = {
    "agent.not_for_you": t`It isn't set up to answer the person its schedule works for.`,
    "permission.person_inactive": t`The person its schedule works for is no longer in the company.`,
    "model.no_provider": t`No AI provider is connected.`,
    other: t`Something went wrong. It tries again at its next run.`,
  };
  const outcome =
    run.outcome === "started" ||
    run.outcome === "agent.paused" ||
    run.outcome === "agent.busy"
      ? "other"
      : run.outcome;
  let action: ReactNode;
  if (editable && outcome === "agent.not_for_you") {
    action = (
      <TabLink agentId={agent.id} tab="access">
        {t`Edit access`}
      </TabLink>
    );
  } else if (editable && outcome === "permission.person_inactive") {
    action = (
      <TabLink agentId={agent.id} tab="schedule">
        {t`Edit schedule`}
      </TabLink>
    );
  } else if (editable && outcome === "model.no_provider") {
    action = (
      <Link asChild>
        <RouterLink to="/settings/ai-providers">{t`Connect a provider`}</RouterLink>
      </Link>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertTitle>{t`It didn't run on ${when}`}</AlertTitle>
      <AlertDescription>
        {why[outcome]} {action}
      </AlertDescription>
    </Alert>
  );
};
