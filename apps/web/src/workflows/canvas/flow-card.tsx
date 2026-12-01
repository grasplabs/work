import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Item, ItemContent, ItemTitle } from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, UsersIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import {
  GoogleLogo,
  HubSpotLogo,
  MicrosoftLogo,
} from "../../connections/brand-logos.ts";
import { formatDuration } from "../../format.ts";
import { wordsOf } from "./sample-lab.ts";
import type { AgentSpec, StepDetail } from "./sample-lab.ts";
import type { StepRun } from "./sample-runs.ts";
import { kindOf } from "./step-kinds.ts";

// A step's card on the canvas (concept/workflow-canvas only), read in
// one look: its kind as a small tag over it, in its kind's colour; its
// name with one status beside it where there is one worth saying (not
// connected, how many ways, how many apps, or how the run looked at went);
// one line of what it does; and a quiet foot with what it works through:
// its app, an agent's apps and model, a condition's ways, who approves.
// The start and the end are their own: the start a card under a Start
// tag, the end a small pill. Every part is Damsko's: Badge, IconTile,
// Item with its footer, Avatar, BrandIcon, and its tokens.

const styles = stylex.create({
  // The tag over the card, the card under it, as tall as the slot.
  slot: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: space["1"],
    width: "100%",
  },
  card: { display: "flex", width: "100%" },
  // A step a run failed at or waits on, ringed in its status's colour
  // round the card's corner (as Damsko's Attachment rings a failed file).
  ring: { borderRadius: radius.xl, cornerShape: radius.shape },
  ringFailed: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.destructiveBorder}`,
  },
  ringRunning: { boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}` },
  ringWaiting: {
    boxShadow: `0 0 0 ${size.ringWidth} color-mix(in oklab, ${colors.warning} 60%, transparent)`,
  },
  // Its tag at the start, its status at the end.
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // Its kind's icon before its name.
  title: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    color: colors.foreground,
  },
  // The quiet foot: a hairline over it, what it works through, and its last run at the end.
  // Calm by default: the foot shows on a card pointed at, focused or
  // open, and on every card in the Technical view.
  footBand: {
    display: {
      default: "none",
      [stylex.when.ancestor(":hover")]: "flex",
      [stylex.when.ancestor(":focus-within")]: "flex",
    },
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    marginBlockStart: space["1"],
    paddingBlockStart: space["2"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    minWidth: 0,
  },
  footShown: { display: "flex" },
  // The foot's words where they are a value rather than a sentence.
  mono: {
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    flexGrow: 1,
  },
  // The end: a pill on the line.
  endSlot: { display: "flex", justifyContent: "center", width: "100%" },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    color: colors.foreground,
  },
});

/** Each kind's tag colour: the start and the agent stand out, decisions warn, a stop is red, the rest quiet. */
const tagOf: Readonly<Record<string, BadgeVariant>> = {
  agent: "info",
  if: "warning",
  forEach: "warning",
  decide: "secondary",
  raise: "destructive",
  generate: "secondary",
};

const logos = {
  microsoft: MicrosoftLogo,
  hubspot: HubSpotLogo,
  google: GoogleLogo,
} as const;

/** What a card is given. */
export interface FlowCardProps {
  task: DiagramTask;
  detail: StepDetail | undefined;
  /** What it is set to, in the page's language. */
  settings: Readonly<Record<string, string>> | undefined;
  agent: AgentSpec | undefined;
  /** A condition's rule as one sentence. */
  rule: string | undefined;
  /** A condition's ways: each one's name and the step it goes to first. */
  ways: readonly { name: string; to: string }[];
  /** How it went in the run looked at, or none. */
  run: StepRun | undefined;
  /** How long it took the last time it ran, for edit mode's foot. */
  lastMs: number | undefined;
  /** The Technical view: every card's foot shown, not only the one pointed at or open. */
  technical: boolean;
  selected: boolean;
  onSelect: (task: DiagramTask) => void;
}

/** How long a step took, as its status says it: under a second in ms. */
const took = (ms: number, locale: string): string =>
  ms < 1000
    ? new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "short",
      }).format(ms)
    : formatDuration(ms);

/** The one status beside the name: the run's, else what is worth saying of it. */
const useStatus = () => {
  const { t, i18n } = useLingui();
  return (
    props: FlowCardProps
  ): { word: string; variant: BadgeVariant } | undefined => {
    const { run, task, detail } = props;
    if (run !== undefined) {
      if (run.total !== undefined) {
        const done = run.done ?? 0;
        const { total } = run;
        return { word: t`${done} of ${total}`, variant: "success" };
      }
      if (run.state === "reached") {
        const time = run.ms === undefined ? "" : took(run.ms, i18n.locale);
        return { word: t`✓ ${time}`, variant: "success" };
      }
      if (run.state === "running") {
        return { word: t`Running`, variant: "info" };
      }
      if (run.state === "waiting") {
        return { word: t`Waiting`, variant: "warning" };
      }
      if (run.state === "failed") {
        return { word: t`Failed`, variant: "destructive" };
      }
      return { word: t`Skipped`, variant: "default" };
    }
    if (detail?.missing === true) {
      return { word: t`Not connected`, variant: "warning" };
    }
    if (task.scopes.length > 1) {
      const ways = task.scopes.length;
      return { word: t`${ways} ways`, variant: "default" };
    }
    if (task.kind === "agent" && (detail?.uses?.length ?? 0) > 0) {
      const apps = detail?.uses?.length ?? 0;
      return {
        word: plural(apps, { one: "# app", other: "# apps" }),
        variant: "default",
      };
    }
    return undefined;
  };
};

/** The one line of what it does, from what it is set to. */
const lineOf = (props: FlowCardProps): string | undefined => {
  const { task, settings, rule, detail } = props;
  if (task.kind === "if") {
    return rule ?? settings?.condition;
  }
  if (task.kind === "forEach") {
    return (
      settings?.items ??
      (detail?.over === undefined ? undefined : wordsOf(detail.over))
    );
  }
  return (
    settings?.action ??
    settings?.question ??
    settings?.event ??
    settings?.reason ??
    settings?.instructions
  );
};

/** The quiet foot: what it works through, and how long it took last. */
const Foot = (props: FlowCardProps) => {
  const { t, i18n } = useLingui();
  const { task, detail, agent, ways, lastMs, technical, selected } = props;
  let left: ReactNode = null;
  if (task.kind === "agent") {
    left = (
      <>
        {(detail?.uses ?? []).map((app) => (
          <Badge key={app} size="sm" variant="secondary">
            {app}
          </Badge>
        ))}
        {agent === undefined ? null : (
          <span {...stylex.props(styles.mono)}>{agent.model}</span>
        )}
      </>
    );
  } else if (task.kind === "if" && ways.length > 0) {
    const said = ways.map((way) => `${way.name} → ${way.to}`).join(" · ");
    left = <span {...stylex.props(styles.mono)}>{said}</span>;
  } else if (detail?.who !== undefined) {
    const who = wordsOf(detail.who);
    left = (
      <>
        <Icon icon={UsersIcon} />
        <Text color="muted" size="sm" truncate>
          {who}
        </Text>
      </>
    );
  } else if (detail?.app !== undefined) {
    const { app } = detail;
    left = (
      <>
        <BrandIcon
          decorative
          logo={app.brand === null ? undefined : logos[app.brand]}
          name={app.name}
          size="xs"
          tile={false}
        />
        <span {...stylex.props(styles.mono)}>{app.name}</span>
      </>
    );
  } else if (detail?.waits !== undefined) {
    const waits = wordsOf(detail.waits);
    left = <span {...stylex.props(styles.mono)}>{t`up to ${waits}`}</span>;
  }
  const lastTime = lastMs === undefined ? "" : took(lastMs, i18n.locale);
  const last =
    lastMs === undefined ? null : (
      <span {...stylex.props(styles.mono)}>{t`Last run ${lastTime}`}</span>
    );
  if (left === null && last === null) {
    return null;
  }
  return (
    <span
      {...stylex.props(
        styles.footBand,
        (technical || selected) && styles.footShown
      )}
    >
      <span {...stylex.props(styles.foot)}>{left}</span>
      {last}
    </span>
  );
};

/** A step's card: its kind's tag and its status, its name, one line, its foot. */
export const FlowCard = (props: FlowCardProps) => {
  const { i18n } = useLingui();
  const statusOf = useStatus();
  const { task, selected, onSelect } = props;
  const kind = kindOf(task);
  const status = statusOf(props);
  const line = lineOf(props);
  return (
    <span
      data-node={task.id}
      {...stylex.props(
        stylex.defaultMarker(),
        styles.card,
        styles.ring,
        props.run?.state === "failed" && styles.ringFailed,
        props.run?.state === "waiting" && styles.ringWaiting,
        props.run?.state === "running" && styles.ringRunning
      )}
    >
      <Item
        active={selected}
        onClick={() => {
          onSelect(task);
        }}
        size="sm"
        variant="outline"
      >
        <ItemContent>
          {/* Its kind and its status at the top, on one line. */}
          <span {...stylex.props(styles.row)}>
            <Badge size="sm" variant={tagOf[task.kind] ?? "outline"}>
              {i18n._(kind.word)}
            </Badge>
            {status === undefined ? null : (
              <Badge size="sm" variant={status.variant}>
                {status.word}
              </Badge>
            )}
          </span>
          {/* Its name is the card's press (Damsko's ItemTitle carries it). */}
          <span {...stylex.props(styles.title)}>
            <Icon icon={kind.icon} />
            <ItemTitle>{task.label ?? i18n._(kind.word)}</ItemTitle>
          </span>
          {line === undefined ? null : (
            <Text color="muted" size="sm" truncate>
              {line}
            </Text>
          )}
          <Foot {...props} />
        </ItemContent>
      </Item>
    </span>
  );
};

/** Where the workflow starts: a card with a Start tag, what starts it as its name. */
export const StartCard = ({
  title,
  kind,
}: {
  title: ReactNode;
  kind: string;
}) => {
  const { t } = useLingui();
  return (
    <span data-node="start" {...stylex.props(styles.card)}>
      <Item size="sm" variant="outline">
        <ItemContent>
          <span {...stylex.props(styles.row)}>
            <Badge size="sm" variant="success">
              {t({ message: "Start", context: "a workflow's trigger" })}
            </Badge>
          </span>
          <span {...stylex.props(styles.title)}>
            <Icon icon={ZapIcon} />
            <Text size="sm" truncate weight="medium">
              {title}
            </Text>
          </span>
          <Text color="muted" size="sm" truncate>
            {kind}
          </Text>
        </ItemContent>
      </Item>
    </span>
  );
};

/** Where it ends: a small pill on the line. */
export const EndPill = ({ title }: { title: ReactNode }) => (
  <span {...stylex.props(styles.endSlot)}>
    <span data-node="end" {...stylex.props(styles.pill)}>
      <Icon icon={CheckIcon} />
      <Text size="sm" weight="medium">
        {title}
      </Text>
    </span>
  </span>
);
