import type {
  ModelDaySpend,
  ModelMonthSpend,
  ModelSettings,
  SpendingWorkflow,
} from "@grasp-os/shared/models";
import {
  ChartArea,
  ChartContainer,
  ChartGrid,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from "@grasp-os/ui/components/chart";
import { Stat } from "@grasp-os/ui/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { i18n as active } from "@lingui/core";
import type { I18n } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatDollars, formatShare } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useMinute } from "../use-minute.ts";
import { monthEnd } from "./money.ts";
import { RowAlert, SettingsGroup } from "./section.tsx";

// Settings › Organization AI, its last card: what the models cost this month
// on the organization's keys (core's `models.spend()` and the Apps' model
// bindings from `models.settings()`). The month's total as the key figure,
// with where it ends at this pace; the month so far as one area, day by
// day; then the breakdown, where it went (chat, each workflow and each
// App), ranked: what each cost and its share of the month, a thin line
// under its name showing it against the first. All at list prices, which a
// custom endpoint has none of: the card says so, as its $0.00 isn't free.
// Read-only: nothing in Grasp
// limits what an organization spends on its own keys.

const styles = stylex.create({
  // The figure and the chart, at the inset of the rows under them.
  summary: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["4"],
    paddingBlock: space["4"],
    paddingInline: space.tableCellInline,
  },
  chart: { width: "100%" },
  // The name takes the room the figures leave, and gives way on a phone, so
  // the figures stay in view.
  name: { width: "100%", minWidth: "6rem" },
  bar: {
    display: "block",
    height: 3,
    marginBlockStart: space["2"],
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.chart1,
      [media.forcedColors]: "CanvasText",
    },
  },
  // As long as its part of the largest; the smallest still a mark.
  length: (part: number) => ({
    width: `max(3px, ${String(part * 100)}%)`,
  }),
  notes: {
    display: "grid",
    gap: space["1"],
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
});

/** The chart's height: lower than its width asks for, as the figure over it says the total. */
const chartHeight = 200;

/** The value axis's width: room for its longest label, "$0.075" (Grasp UI's spend card). */
const axisWidth = 56;

/** Dollars short enough for the chart's value axis: cents under a dollar, then compact. */
const axisDollars = (value: string | number): string => {
  const amount = Number(value);
  return new Intl.NumberFormat(active.locale, {
    style: "currency",
    currency: "USD",
    notation: amount < 1 ? "standard" : "compact",
    // Under a dollar a quarter step keeps its third decimal ($0.025): the
    // axis is wide enough for it (`axisWidth`).
    minimumFractionDigits: amount < 1 ? 2 : 0,
    maximumFractionDigits: amount < 1 ? 3 : 1,
  }).format(amount);
};

/** The days named under the chart: the first, then one a week. */
const weekly = (points: readonly { day: string }[]): string[] =>
  points.filter((_, at) => at % 7 === 0).map(({ day }) => day);

/** A workflow's name, with its App's for an App's workflow. */
const workflowName = (of: SpendingWorkflow, i18n: I18n): string => {
  const workflow = of.name ?? of.workflowId;
  if (of.appId === null) {
    return workflow;
  }
  const app = of.appName ?? of.appId;
  return i18n._(msg`${workflow} in ${ph({ app })}`);
};

/**
 * Less than this many dollars reads as $0.00: nothing to chart or break
 * down, such as the tiny call that tests a key as it is connected. Drawn,
 * it would be a rising line over an axis of $0.00s.
 */
const centMin = 0.005;

/** Less than this many dollars is nothing left over: sums of floats round. */
const leftOverMin = 0.0001;

/** One place the month's spend went. */
interface SpendRow {
  key: string;
  name: string;
  spend: number;
}

/**
 * Where the month's spend went: chat, each workflow, each App, and, where
 * those lists are whole, the rest under `names.other` (the Brain, whatever
 * else calls a model on the organization's key); none that spent nothing.
 */
const whereItWent = (
  spend: ModelMonthSpend,
  settings: ModelSettings | undefined,
  i18n: I18n,
  names: { chat: string; other: string }
): SpendRow[] => {
  const rows = [
    { key: "chat", name: names.chat, spend: spend.chat },
    ...spend.workflows.map((workflow) => ({
      key: `workflow/${workflow.appId ?? ""}/${workflow.workflowId}`,
      name: workflowName(workflow, i18n),
      spend: workflow.amount,
    })),
    ...(settings?.bindings.listed ?? []).map((binding) => ({
      key: `app/${binding.appId}/${binding.alias}`,
      name: binding.appName,
      spend: binding.thisMonth,
    })),
  ];
  // Only from whole lists: with some left out, the rest isn't known.
  const whole =
    settings !== undefined && !spend.more && !settings.bindings.more;
  const left = spend.total - rows.reduce((sum, row) => sum + row.spend, 0);
  return [
    ...rows,
    ...(whole && left > leftOverMin
      ? [{ key: "other", name: names.other, spend: left }]
      : []),
  ]
    .filter((row) => row.spend > 0)
    .toSorted((a, b) => b.spend - a.spend);
};

/**
 * The month so far as a running total, day by day: one calm line that
 * ends at the key figure above it, never a spike for a busy day. Each day
 * is named by its number; a company's day in the month before or after
 * (its time zone's month is cut at the UTC month's edges) by its month and
 * day, so no two days read alike.
 */
const runningTotal = (
  days: readonly ModelDaySpend[],
  month: string,
  locale: string
): { day: string; spend: number }[] => {
  const outside = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const points: { day: string; spend: number }[] = [];
  let sofar = 0;
  for (const { date, amount } of days) {
    sofar += amount;
    points.push({
      day: date.startsWith(month)
        ? String(Number(date.slice(8)))
        : outside.format(new Date(`${date}T00:00:00Z`)),
      spend: sofar,
    });
  }
  return points;
};

/**
 * The month's spend at a glance: the total, where it ends at this pace,
 * and the month so far as one area, day by day; the total alone while
 * it is under a cent. The Spend card shows it over where it went.
 */
const SpendSummary = ({ spend }: { spend: ModelMonthSpend }) => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  const end = monthEnd(spend.total, spend.month, now);
  const ending = end === null ? null : formatDollars(end);
  const total = formatDollars(spend.total);
  const points = runningTotal(spend.days, spend.month, i18n.locale);
  return (
    <div {...stylex.props(styles.summary)}>
      {/* Bare: the figure at the card's start edge. */}
      {/* Nothing spent yet: the figure says it, with no pace to tell. */}
      <Stat
        change={
          ending === null || spend.total < centMin
            ? ""
            : t`About ${ending} by the end of the month`
        }
        label={t`Estimated spend this month`}
        unstyled
        value={total}
      />
      {/* One day is a dot, not a line: the figure says it better. */}
      {spend.total < centMin || points.length < 2 ? null : (
        <ChartContainer
          aria-label={t`Spend so far this month, day by day`}
          config={{ spend: { label: t`Spend` } }}
          data={points}
          height={chartHeight}
          style={styles.chart}
          summary={t`${total} so far this month.`}
          xKey="day"
          xLabel={t`Day`}
        >
          <ChartGrid />
          <ChartXAxis ticks={weekly(points)} />
          <ChartYAxis valueFormatter={axisDollars} width={axisWidth} />
          <ChartArea dataKey="spend" />
          <ChartTooltip valueFormatter={formatDollars} />
        </ChartContainer>
      )}
    </div>
  );
};

/** Where the month's spend went, the most first: its place, its name over a thin line, its cost and its share. */
const Breakdown = ({
  rows,
  total,
}: {
  /** Ranked already, each more than nothing. */
  rows: readonly SpendRow[];
  /** The month's whole spend, which each share is of. */
  total: number;
}) => {
  const { t } = useLingui();
  const most = rows[0]?.spend ?? 0;
  return (
    <Table aria-label={t`Where it went this month`} density="comfortable">
      <TableHeader>
        <TableRow>
          <TableHead>#</TableHead>
          <TableHead>{t`Breakdown`}</TableHead>
          <TableHead align="end">{t`Cost`}</TableHead>
          <TableHead align="end">
            {t({ message: "Share", context: "a part of the month's spend" })}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, at) => (
          <TableRow key={row.key}>
            <TableCell>
              <Text as="span" color="muted" size="sm">
                {at + 1}
              </Text>
            </TableCell>
            <TableCell rowHeader style={styles.name}>
              {row.name}
              <span
                aria-hidden="true"
                {...stylex.props(styles.bar, styles.length(row.spend / most))}
              />
            </TableCell>
            <TableCell align="end">{formatDollars(row.spend)}</TableCell>
            <TableCell align="end">
              <Text as="span" color="muted" size="sm">
                {formatShare(row.spend / total)}
              </Text>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

/** The month's spend: the total, each day's, and where it went. */
export const SpendCard = ({
  spend,
  settings,
}: {
  spend: Loaded<ModelMonthSpend>;
  settings: Loaded<ModelSettings>;
}) => {
  const { t, i18n } = useLingui();
  if (spend.state !== "ready") {
    return (
      <SettingsGroup title={t`Spend`}>
        <NotLoadedState heading="h3" page={spend} />
      </SettingsGroup>
    );
  }
  const month = spend.data;
  const bound = settings.state === "ready" ? settings.data : undefined;
  const rows = whereItWent(month, bound, i18n, {
    chat: t`Chat`,
    other: t`Other`,
  });
  const moreApps = bound?.bindings.more === true;
  // An App's binding whose target can't be read serves nothing: worth a look.
  const unreadable = (bound?.bindings.listed ?? []).filter(
    ({ model }) => model === null
  );
  // The Apps' part couldn't be read: said, so it never reads as nothing spent.
  const appsMissing =
    settings.state === "ready"
      ? undefined
      : (notLoadedText(settings, i18n) ?? "");
  return (
    <SettingsGroup
      description={t`Estimated from list prices, so your invoice may differ. OpenAI Compatible endpoints are not included. Their provider bills you separately.`}
      flush
      title={t`Spend`}
    >
      <div>
        <SpendSummary spend={month} />
        {month.total < centMin ? null : (
          <>
            {rows.length === 0 ? null : (
              <Breakdown rows={rows} total={month.total} />
            )}
            {month.more || moreApps ? (
              <div {...stylex.props(styles.notes)}>
                {month.more ? (
                  <Text size="xs" color="muted">
                    {t`More workflows spent less.`}
                  </Text>
                ) : null}
                {moreApps ? (
                  <Text size="xs" color="muted">
                    {t`More Apps have models of their own.`}
                  </Text>
                ) : null}
              </div>
            ) : null}
          </>
        )}
        {appsMissing === undefined ? null : (
          <RowAlert variant="warning">
            {t`What Apps spent couldn't be loaded, so it's left out here. ${appsMissing}`}
          </RowAlert>
        )}
        {unreadable.map((binding) => {
          const app = binding.appName;
          return (
            <RowAlert
              key={`${binding.appId}/${binding.alias}`}
              variant="warning"
            >
              {t`Grasp can't read which AI model ${app} uses, so its AI requests get no answer. Choose its model again in the App's settings.`}
            </RowAlert>
          );
        })}
      </div>
    </SettingsGroup>
  );
};
