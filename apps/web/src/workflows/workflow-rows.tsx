import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import type { RunActivity } from "@grasp-os/shared/workflows";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Section, SectionHeader } from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronRightIcon,
  ClockIcon,
  Icon,
  LinkIcon,
  MailIcon,
  PauseIcon,
  PencilIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";

import { ScopeTabs } from "../brain/scope-tabs.tsx";
import type { ScopeTab } from "../brain/scope-tabs.tsx";
import { stateOf } from "./overview.ts";
import type {
  OverviewRow,
  Phase,
  RowTrigger,
  WorkflowState,
} from "./overview.ts";
import { RunsDitherChart, useDayPick } from "./runs-dither-chart.tsx";
import { slotAt } from "./runs-dither-layout.ts";
import { useChartDays, WeekReadout } from "./runs-week.tsx";
import { triggerBlockText } from "./trigger-block.ts";
import { whenOf } from "./when-words.ts";

// The Workflows page (C1 Gallery Paper + 7-day rhythm, Ruben's pick of
// 8 December), composed from Damsko's own parts: a Card that holds the
// week's runs (one line that says them, "53 runs in the last 7 days",
// with All runs at its end, the dots of how they ended under it, then a
// dithered column a day across the card, its failures a crimson cap, its
// busiest day counted, its days named; the whole card opens every run),
// then the workflows in three Sections (needs you, live, paused
// and drafts), each a plain heading over a Card of Items that open their
// workflow; the filters over them carry each phase's dot of standing. A
// row's mark is its trigger's icon in the Item's square; what it asks of
// the reader is a status Badge at its end, inside the link and never a
// control of its own. Where core sent no activity the week's card is left
// out, never drawn from made-up numbers, and the way to every run stands
// alone.

/** What starts a workflow, where no time or address says it. */
const startWords: Readonly<Record<TriggerKind, MessageDescriptor>> = {
  schedule: msg({
    message: "On a schedule",
    context: "what starts a workflow",
  }),
  connector: msg({
    message: "On each event",
    context: "what starts a workflow",
  }),
  email: msg({ message: "On each email", context: "what starts a workflow" }),
  webhook: msg({
    message: "On each webhook call",
    context: "what starts a workflow",
  }),
};

/** What starts a trigger's run: its next time, the address it reads, or its kind. */
const triggerWords = (trigger: RowTrigger, i18n: I18n): string => {
  const { name, nextAt } = trigger;
  if (nextAt !== null) {
    return whenOf(nextAt, i18n);
  }
  // By its name: its address, a code nobody can guess, says nothing.
  if (name !== null) {
    return i18n._(msg`On each email to ${name}`);
  }
  return i18n._(startWords[trigger.kind]);
};

/**
 * What starts a live workflow next, from its triggers that can start it;
 * undefined where nothing does (paused, blocked, not live yet).
 */
const nextOf = (row: OverviewRow, i18n: I18n): string | undefined => {
  const { triggers } = row;
  if (row.paused || row.blocked !== null) {
    return undefined;
  }
  if (row.version === null || triggers === null) {
    return undefined;
  }
  const starting = triggers.filter(({ blocked }) => blocked === null);
  const [first] = starting.toSorted((one, other) =>
    (one.nextAt ?? "~").localeCompare(other.nextAt ?? "~")
  );
  if (first === undefined) {
    return i18n._(
      msg({ message: "By hand", context: "what starts a workflow" })
    );
  }
  const words = triggerWords(first, i18n);
  const more = starting.length - 1;
  return more > 0
    ? i18n._(
        msg`${plural(more, {
          one: `${words}, and # more`,
          other: `${words}, and # more`,
        })}`
      )
    : words;
};

/** The row's mark: what starts it, or that it is paused or still being made. */
const iconOf = (row: OverviewRow, state: WorkflowState): IconData => {
  if (state === "paused") {
    return PauseIcon;
  }
  if (state === "building") {
    return PencilIcon;
  }
  const primary =
    row.triggers?.find((trigger) => trigger.blocked === null) ??
    row.triggers?.[0];
  const kind = primary?.kind ?? row.blocked?.kind;
  if (kind === "email") {
    return MailIcon;
  }
  if (kind === "schedule") {
    return ClockIcon;
  }
  if (kind === "webhook") {
    return LinkIcon;
  }
  if (kind === "connector") {
    return ZapIcon;
  }
  return WorkflowIcon;
};

// ---- The week's runs -----------------------------------------------------------------------

const rhythm = stylex.create({
  // The head, then the chart across the card's whole width. The whole card opens the runs, so
  // under the pointer it tints, as a linked card does.
  card: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["6"],
    padding: space["6"],
    borderRadius: "inherit",
    backgroundColor: {
      default: null,
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // What the week says, and All runs at the end of its first line.
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: space["4"],
  },
  // All runs: the link to every run, as tall as the head's first line so it stands level with
  // it, its press stretched over the whole card, the chart too. Darker while the card is
  // pointed at, as the card is all its press.
  more: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: space["1"],
    minHeight: font.headingLgLine,
    borderRadius: radius.sm,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    textDecoration: "none",
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
    },
    transitionProperty: "color",
    transitionDuration: duration.hover,
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      zIndex: 1,
    },
  },
  // Where core sent no week, the way to every run stands alone over the workflows.
  alone: { justifySelf: "start" },
});

/** The way to every run, where core sent no week: the Runs page. */
const RunsLink = ({ style }: { style: LayoutStyle }) => {
  const { t } = useLingui();
  return (
    <Button asChild size="sm" style={style} variant="outline">
      <Link to="/workflows/runs">{t`Runs`}</Link>
    </Button>
  );
};

/**
 * The week's runs: how many started and how they ended, over a dithered
 * column a day across the card from core's activity (`workflows.activity`,
 * runs-dither-chart.tsx): the runs that didn't fail in evergreen, the
 * failures a crimson cap on top. The whole card opens every run (Workflows
 * › Runs), by All runs at the end of its head. Pointing at a day's column,
 * or focusing its button and pressing it, makes the head say that day
 * (Apple Stocks' readout); as it lets go it says the week again.
 */
const RunRhythm = ({ activity }: { activity: RunActivity }) => {
  const { t } = useLingui();
  const pick = useDayPick();
  const chartRef = useRef<HTMLFieldSetElement>(null);
  const days = activity.days.slice(-7);
  const chartDays = useChartDays(days);
  // The day in hand, said in the week's place.
  const held = pick.active === undefined ? undefined : days[pick.active];
  return (
    <Card asChild aria-label={t`Last 7 days`} padding="none">
      <section>
        {/* All runs' press covers the chart, so the card finds the day under the pointer. */}
        <div
          onPointerLeave={() => {
            pick.point();
          }}
          onPointerMove={(event) => {
            const chart = chartRef.current;
            if (chart === null) {
              return;
            }
            const { left, top, width, height } = chart.getBoundingClientRect();
            pick.point(
              event.clientY < top || event.clientY >= top + height
                ? undefined
                : slotAt(event.clientX - left, width, days.length)
            );
          }}
          {...stylex.props(rhythm.card)}
        >
          <div {...stylex.props(rhythm.head)}>
            <WeekReadout days={days} held={held} />
            <Link
              to="/workflows/runs"
              {...stylex.props(rhythm.more, focusRing)}
            >
              {t`All runs`}
              <Icon icon={ChevronRightIcon} />
            </Link>
          </div>
          <RunsDitherChart
            days={chartDays}
            label={t`Runs a day, the last 7 days`}
            pick={pick}
            ref={chartRef}
          />
        </div>
      </section>
    </Card>
  );
};

// ---- The workflows -------------------------------------------------------------------------

/** What a row asks of the reader, as the status Badge at its end. */
interface Ask {
  words: string;
  variant: BadgeVariant;
}

const rowLook = stylex.create({
  // The row's end: its ask, or its runs and when it last ran. Plain words under the row's
  // stretched link, so a press on them opens the workflow too.
  end: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    columnGap: space["4"],
  },
  // On a phone the count gives way: the last run says enough.
  count: { display: { default: null, [media.maxSm]: "none" } },
});

/** What a row asks of the reader first, in the phase that needs them; nothing elsewhere. */
const askOf = (
  row: OverviewRow,
  state: WorkflowState,
  admin: boolean,
  i18n: I18n
): Ask | undefined => {
  if (row.phase !== "needsYou") {
    return undefined;
  }
  if (state === "failing") {
    return { words: i18n._(msg`Inspect`), variant: "destructive" };
  }
  if (state === "blocked" && row.blocked?.why === "waiting" && admin) {
    return { words: i18n._(msg`Allow`), variant: "warning" };
  }
  return { words: i18n._(msg`Review`), variant: "warning" };
};

/** How a row stands, where that is news: its failures, its decisions, its block, a pause, a draft. */
const standingOf = (
  row: OverviewRow,
  state: WorkflowState,
  done: string,
  i18n: I18n
): string[] => {
  if (state === "failing") {
    return [plural(row.failed, { one: "# failed", other: "# failed" }), done];
  }
  if (state === "waiting") {
    const waiting = plural(row.waiting, {
      one: "# waiting for a decision",
      other: "# waiting for a decision",
    });
    return (row.runs ?? 0) > 0 ? [waiting, done] : [waiting];
  }
  if (state === "blocked" && row.blocked !== null) {
    return [triggerBlockText(row.blocked, i18n)];
  }
  if (state === "paused") {
    return [
      i18n._(msg({ message: "Paused", context: "a workflow someone paused" })),
    ];
  }
  if (state === "building") {
    return [
      i18n._(
        msg({ message: "Not live yet", context: "how a workflow stands" })
      ),
    ];
  }
  return [];
};

/** A row's one line: how it stands, then what starts it, then whose it is. */
const aboutOf = (
  row: OverviewRow,
  state: WorkflowState,
  done: string,
  i18n: I18n
): string => {
  const next = nextOf(row, i18n);
  const never =
    next === undefined && state === "live" && row.lastRun === null
      ? i18n._(
          msg({
            message: "On, not used yet",
            context: "how a workflow stands: live, never run",
          })
        )
      : undefined;
  return [...standingOf(row, state, done, i18n), next ?? never, row.owner]
    .filter((part) => part !== undefined && part !== null)
    .join(" · ");
};

/** A row's end: its ask, else its runs and when it last ran, else that it never ran. */
const RowEnd = ({
  row,
  state,
  ask,
  done,
}: {
  row: OverviewRow;
  state: WorkflowState;
  ask: Ask | undefined;
  done: string;
}) => {
  const { t, i18n } = useLingui();
  if (ask !== undefined) {
    return (
      <Badge size="sm" variant={ask.variant}>
        {ask.words}
      </Badge>
    );
  }
  if (row.lastRun === null) {
    return (
      <Text as="span" color="subtle" size="xs">
        {state === "building" ? t`Draft` : t`No runs yet`}
      </Text>
    );
  }
  return (
    <>
      {row.phase === "running" ? (
        <Text as="span" color="secondary" size="xs" style={rowLook.count}>
          {done}
        </Text>
      ) : null}
      <Text as="span" color="subtle" size="xs">
        {whenOf(row.lastRun, i18n)}
      </Text>
    </>
  );
};

/** One workflow: its mark, its name, one line about it, and its ask or its runs. Opens it. */
const WorkflowItem = ({ row, admin }: { row: OverviewRow; admin: boolean }) => {
  const { i18n } = useLingui();
  const state = stateOf(row);
  const runs = row.runs ?? 0;
  const done =
    row.role === "user"
      ? plural(runs, { one: "# of yours done", other: "# of yours done" })
      : plural(runs, { one: "# done", other: "# done" });
  return (
    <Item asChild showChevron={false} size="sm">
      <Link
        data-workflow-row={row.id}
        params={{ workflow: row.id }}
        to="/workflows/$workflow"
      >
        <ItemMedia variant="icon">
          <Icon icon={iconOf(row, state)} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{row.name}</ItemTitle>
          <ItemDescription>{aboutOf(row, state, done, i18n)}</ItemDescription>
        </ItemContent>
        <span {...stylex.props(rowLook.end)}>
          <RowEnd
            ask={askOf(row, state, admin, i18n)}
            done={done}
            row={row}
            state={state}
          />
        </span>
      </Link>
    </Item>
  );
};

/** The phases as the page shows them, with the filter that keeps one. */
type Filter = "all" | Phase;

const filterDot = stylex.create({
  // A phase's standing as a small dot before its filter's name; in forced colours the text's own.
  dot: {
    flexShrink: 0,
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: "50%",
    forcedColorAdjust: "none",
  },
  needsYou: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  running: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "CanvasText",
    },
  },
  building: {
    backgroundColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
  },
});

/** A phase's workflows: its heading in plain words over a Card of their rows. */
const PhaseSection = ({
  phase,
  label,
  rows,
  admin,
}: {
  phase: Phase;
  label: string;
  rows: readonly OverviewRow[];
  admin: boolean;
}) => {
  const id = useId();
  // Paused and drafts: the card's edge alone, no lift.
  const quiet = phase === "building";
  return (
    <Section aria-labelledby={id}>
      <SectionHeader id={id} title={label} variant="group" />
      <Card padding="none" variant={quiet ? "outline" : "default"}>
        <ItemGroup separated>
          {rows.map((row) => (
            <WorkflowItem admin={admin} key={row.id} row={row} />
          ))}
        </ItemGroup>
      </Card>
    </Section>
  );
};

const page = stylex.create({
  stack: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["8"],
  },
  sections: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["8"],
  },
  // The filters sit close over what they filter.
  filters: { marginBlockEnd: space["4"] },
});

/**
 * Every workflow the person can open: the week's runs, then the
 * workflows by what they need (overview.ts's phases), filtered to one
 * phase where there are several.
 */
export const WorkflowRows = ({
  rows,
  builds,
  admin,
  activity = null,
}: {
  /** Whether the reader may make a workflow; else they are told who does. */
  builds: boolean;
  /** Whether the reader is an admin, who allows a trigger. */
  admin: boolean;
  /** In the order of their phases (overview.ts). */
  rows: readonly OverviewRow[];
  /** The runs of the last days from core (`workflows.activity`); null where it wasn't read. */
  activity?: RunActivity | null;
}) => {
  const { t } = useLingui();
  const [filter, setFilter] = useState<Filter>("all");

  if (rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia icon={WorkflowIcon} />
          <EmptyTitle>{t`No workflows yet`}</EmptyTitle>
          <EmptyDescription>
            {builds
              ? t`Workflows are made in chat: describe what should run on its own, and Grasp builds it.`
              : t`A workflow does routine work on its own, such as reading the invoices that arrive by email. Your admin or Grasp sets them up; one shared with you shows here.`}
          </EmptyDescription>
        </EmptyHeader>
        {builds ? (
          <EmptyContent>
            <Button asChild variant="outline">
              <Link search={{}} to="/">
                {t`Open Chat`}
              </Link>
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  const groups = [
    {
      phase: "needsYou" as const,
      label: t`Needs your attention`,
      filter: t({ message: "Needs you", context: "a filter of workflows" }),
    },
    {
      phase: "running" as const,
      label: t({ message: "Live", context: "workflows that are on" }),
      filter: t({ message: "Live", context: "a filter of workflows" }),
    },
    {
      phase: "building" as const,
      label: t`Paused & drafts`,
      filter: t({ message: "Paused", context: "a filter of workflows" }),
    },
  ]
    .map((group) => ({
      ...group,
      rows: rows.filter((row) => row.phase === group.phase),
    }))
    .filter((group) => group.rows.length > 0);

  // A filter that no longer matches a group (its last workflow left it) shows them all.
  const kept = groups.some((group) => group.phase === filter) ? filter : "all";
  const sections = (
    <div {...stylex.props(page.sections)}>
      {groups
        .filter((group) => kept === "all" || group.phase === kept)
        .map((group) => (
          <PhaseSection
            admin={admin}
            key={group.phase}
            label={group.label}
            phase={group.phase}
            rows={group.rows}
          />
        ))}
    </div>
  );

  const filters: ScopeTab<Filter>[] = [
    {
      value: "all",
      label: t({ message: "All", context: "a filter of workflows" }),
    },
    ...groups.map((group): ScopeTab<Filter> => ({
      value: group.phase,
      label: group.filter,
      leading: (
        <span
          aria-hidden="true"
          {...stylex.props(filterDot.dot, filterDot[group.phase])}
        />
      ),
    })),
  ];

  return (
    <div {...stylex.props(page.stack)}>
      {activity === null || activity.days.length === 0 ? (
        <RunsLink style={rhythm.alone} />
      ) : (
        <RunRhythm activity={activity} />
      )}
      {groups.length > 1 ? (
        <div>
          <ScopeTabs
            label={t`Filter workflows`}
            onChange={setFilter}
            style={page.filters}
            tabs={filters}
            value={kept}
          >
            {sections}
          </ScopeTabs>
        </div>
      ) : (
        sections
      )}
    </div>
  );
};
