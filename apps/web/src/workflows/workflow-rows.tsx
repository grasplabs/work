import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import type { RunActivity, RunActivityDay } from "@grasp-os/shared/workflows";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  ChartArea,
  ChartContainer,
  ChartTooltip,
  ChartValue,
  ChartXAxis,
} from "@grasp-os/ui/components/chart";
import type { ChartConfig } from "@grasp-os/ui/components/chart";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Heading } from "@grasp-os/ui/components/heading";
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
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";

import { ScopeTabs } from "../brain/scope-tabs.tsx";
import type { ScopeTab } from "../brain/scope-tabs.tsx";
import { stateOf } from "./overview.ts";
import type {
  OverviewRow,
  Phase,
  RowTrigger,
  WorkflowState,
} from "./overview.ts";
import { triggerBlockText } from "./trigger-block.ts";

// The Workflows page (C1 Gallery Paper + 7-day rhythm, Ruben's pick of
// 8 December), composed from Damsko's own parts: a Card that holds the
// week's runs (a kicker, a serif figure and one quiet line that follow
// the pointer, beside a smooth area of the days that bleeds off the
// card's end, its peak said, its failures flagged, its days named), then
// the workflows in three Sections (needs you, live, paused and drafts),
// each a plain heading over a Card of Items that open their workflow; the
// filters over them carry each phase's dot of standing. A row's mark is its trigger's icon in the Item's square; what
// it asks of the reader is a status Badge at its end, inside the link and
// never a control of its own. Where core sent no activity the week's card
// is left out, never drawn from made-up numbers.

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

const dayMs = 86_400_000;

/** The start of `day` by the reader's calendar, in milliseconds. */
const midnight = (day: Date): number =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();

/** How many days `date` is from today, by the reader's calendar: -1 yesterday, 1 tomorrow. */
const daysFromToday = (date: Date): number =>
  Math.round((midnight(date) - midnight(new Date())) / dayMs);

/**
 * When something happened or happens, as the overview says it: "Today
 * 11:20", "Yesterday 15:40" or "Tomorrow 08:00", else the day, its date
 * and the time ("Mon 30 Nov, 07:00").
 */
const whenOf = (at: string, i18n: I18n): string => {
  const date = new Date(at);
  const time = new Intl.DateTimeFormat(i18n.locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  const days = daysFromToday(date);
  if (days === 0) {
    return i18n._(msg`Today ${time}`);
  }
  if (days === -1) {
    return i18n._(msg`Yesterday ${time}`);
  }
  if (days === 1) {
    return i18n._(msg`Tomorrow ${time}`);
  }
  return new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year:
      date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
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

/** A day of core's window (`YYYY-MM-DD`, UTC) as a date to write: its noon, so no zone moves it. */
const dateOfDay = (day: string): Date => new Date(`${day}T12:00:00Z`);

/** Every run started that day, however it ended. */
const runsOn = (day: RunActivityDay): number =>
  day.completed + day.failed + day.waiting + day.other;

// The chart's own inset at its end (Damsko's chartInset.right): the drawing reaches this far past
// the card's edge, which clips it, so its level end runs on to the edge itself.
const CHART_END_INSET = "8px";

const rhythm = stylex.create({
  // The card clips the chart that bleeds off its end, in the card's own corner.
  clip: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 1fr)",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    alignItems: "end",
    overflow: "hidden",
    borderRadius: "inherit",
  },
  // Three lines, a kicker, the figure and one quiet line, at the card's inset.
  words: {
    display: "grid",
    alignContent: "center",
    alignSelf: "stretch",
    rowGap: space["1"],
    minWidth: 0,
    padding: space["6"],
    paddingBlockEnd: { default: space["6"], [media.maxSm]: space["2"] },
  },
  // The quiet line keeps its height on a day it has nothing to say, so the figure never jumps.
  line: { minHeight: font.textSmLine },
  // The days' area, from the card's middle to its end, out past the end by the chart's own inset
  // so its level end meets the edge; the names of the days stand under it.
  chart: {
    minWidth: 0,
    marginInlineEnd: `calc(-1 * ${CHART_END_INSET})`,
  },
});

/** The days' area with the names of the days under it, a little taller than the words beside it. */
const CHART_HEIGHT = 168;

/** A share as a whole percent, rounded down so a week with any run by a person never says 100%. */
const percentOf = (part: number, whole: number, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(Math.floor((part / whole) * 100) / 100);

/** How a day's runs ended, in one quiet line; nothing on a day with none. */
const endedOn = (day: RunActivityDay): string =>
  runsOn(day) === 0
    ? ""
    : [
        plural(day.completed, { one: "# completed", other: "# completed" }),
        day.failed > 0
          ? plural(day.failed, { one: "# failed", other: "# failed" })
          : null,
        day.waiting > 0
          ? plural(day.waiting, { one: "# waiting", other: "# waiting" })
          : null,
      ]
        .filter((part) => part !== null)
        .join(" · ");

/**
 * The week's runs: how many started and how they ended, beside a
 * smooth area of the runs started each day from core's activity
 * (`workflows.activity`). Its highest day is said over its point, a
 * day with failures carries a red dot on the line, and every day is
 * named under it. Under the pointer the words beside it say that day
 * (Apple Stocks' readout): its date, its runs and how they ended; as
 * the pointer leaves they say the week again.
 */
const RunRhythm = ({ activity }: { activity: RunActivity }) => {
  const { t, i18n } = useLingui();
  const [active, setActive] = useState<number | null>(null);
  const days = activity.days.slice(-7);

  const dayWords = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const weekdayWords = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    timeZone: "UTC",
  });

  const completed = days.reduce((sum, day) => sum + day.completed, 0);
  const failed = days.reduce((sum, day) => sum + day.failed, 0);
  const total = days.reduce((sum, day) => sum + runsOn(day), 0);
  const withPerson = days.reduce((sum, day) => sum + day.withPerson, 0);

  // A point a day, named by its date: every run it started (the area, so its peak is the figure the
  // words say for that day), then how many completed, and its failures only where there were any,
  // so they are said (and flagged on the line) only then.
  const rows = days.map((day) => ({
    date: dayWords.format(dateOfDay(day.day)),
    runs: runsOn(day),
    completed: day.completed,
    ...(day.failed > 0 ? { failed: day.failed } : {}),
  }));
  // Under the area each day by its weekday alone: the date stays the point's name for the table.
  const weekdays = new Map(
    days.map((day) => [
      dayWords.format(dateOfDay(day.day)),
      weekdayWords.format(dateOfDay(day.day)),
    ])
  );
  const config: ChartConfig = {
    runs: {
      label: t({ message: "Runs", context: "workflow runs started on a day" }),
    },
    completed: { label: t`Completed` },
    ...(failed > 0 ? { failed: { label: t`Failed` } } : {}),
  };

  // The week: its runs completed, its failures where there were any, and how many of its runs
  // asked no one for a decision.
  const alone =
    total > 0 ? percentOf(total - withPerson, total, i18n.locale) : "";
  const summary = [
    plural(completed, { one: "# completed", other: "# completed" }),
    failed > 0 ? plural(failed, { one: "# failed", other: "# failed" }) : null,
    total > 0
      ? t({
          message: `${alone} autonomous`,
          context:
            "the share of a week's runs that asked no one for a decision",
        })
      : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");

  // The day under the pointer, said beside the drawing in the week's place.
  const pointed = active === null ? undefined : days[active];
  const pointedRuns = pointed === undefined ? 0 : runsOn(pointed);
  const kicker =
    pointed === undefined
      ? t`Last 7 days`
      : dayWords.format(dateOfDay(pointed.day));
  const runs = plural(pointed === undefined ? total : pointedRuns, {
    one: "# run",
    other: "# runs",
  });
  const figure =
    pointed !== undefined && pointedRuns === 0
      ? t({ message: "No runs", context: "a day on which no workflow ran" })
      : runs;
  const line = pointed === undefined ? summary : endedOn(pointed);

  return (
    <Card asChild aria-label={t`Last 7 days`} padding="none">
      <section>
        <div {...stylex.props(rhythm.clip)}>
          <div {...stylex.props(rhythm.words)}>
            <Text as="p" color="muted" size="xs">
              {kicker}
            </Text>
            <Heading level={2} size="lg">
              {figure}
            </Heading>
            <Text as="p" color="muted" size="sm" style={rhythm.line}>
              {line}
            </Text>
          </div>
          <ChartContainer
            aria-label={t`Runs a day, the last 7 days`}
            config={config}
            data={rows}
            height={CHART_HEIGHT}
            onActiveChange={setActive}
            style={rhythm.chart}
            summary={summary}
            xKey="date"
            xLabel={t`Day`}
          >
            <ChartXAxis
              highlight="active"
              spread="columns"
              valueFormatter={(value) =>
                weekdays.get(String(value)) ?? String(value)
              }
            />
            <ChartArea
              curve="smooth"
              dataKey="runs"
              fade="start"
              flagKey={failed > 0 ? "failed" : undefined}
              pattern="dither-dots"
              peak
              reach="edges"
            />
            <ChartValue dataKey="completed" />
            {failed > 0 ? <ChartValue dataKey="failed" /> : null}
            <ChartTooltip panel={false} />
          </ChartContainer>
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
      {activity === null || activity.days.length === 0 ? null : (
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
