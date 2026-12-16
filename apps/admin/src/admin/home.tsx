/**
 * The admin's Home, ordered as staff act on it: what is blocked first, each
 * a link to where it is fixed; four figures that say how Grasp is doing,
 * each against what it counts out of; what needs Grasp next, as rows that
 * open where each is settled, beside where every organization is on its
 * way to working in Grasp; how workflows ran over the last 7 or 30 days,
 * and where most failed; then every organization in a directory that
 * searches, filters and sorts (home-directory.tsx). Drawn from each
 * organization's summary alone (counts and dates, which no core audits)
 * and what Grasp's AI cost on its keys: no person, nothing anyone wrote,
 * and no organization's snapshot read.
 */
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { ChartBarList } from "@grasp-os/ui/components/chart";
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
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CircleCheckIcon,
  Icon,
  InboxIcon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import type { ClientSummary } from "../clients/summary.ts";
import { LoadingLines } from "./failure.tsx";
import { LoadingFigure } from "./figures.tsx";
import { Directory, needText } from "./home-directory.tsx";
import {
  WithSpend,
  dollarsOf,
  isBlocked,
  isOnboarding,
  isUnread,
  rowOf,
  runsOver,
  sorted,
  spendOf,
} from "./home-rows.tsx";
import type { Row, Spend, SpendRead } from "./home-rows.tsx";
import { useListFilters } from "./list-filters.tsx";
import { needsCoverage, needCount } from "./needs.ts";
import { nearLimit } from "./platform-spend-sums.ts";
import { RunCharts } from "./run-charts.tsx";
import { sectionTo } from "./sections.ts";
import { phaseOf, phases, standingWords } from "./standing.ts";
import type { Phase } from "./standing.ts";
import { formatDay, plural, whole } from "./words.ts";

const WIDE = "@media (width >= 64rem)";

const styles = stylex.create({
  // Home's parts, a step further apart than the lines within each.
  body: { display: "flex", flexDirection: "column", gap: space["10"] },
  // Two parts side by side on a wide window, the first the wider.
  pair: {
    display: "grid",
    gap: space["6"],
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [WIDE]: "minmax(0, 3fr) minmax(0, 2fr)",
    },
    alignItems: "start",
  },
  part: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  quiet: {
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // The blocked organizations, a line each.
  blocked: {
    display: "grid",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["4"],
  },
});

/** At most this many of what needs Grasp on Home: the rest is in the inbox. */
const needsShown = 6;

/** At most this many organizations under where runs failed most. */
const failingShown = 3;

/** The periods the runs can be seen over, in days: the summary holds 30. */
const periods = ["7", "30"] as const;
type Period = (typeof periods)[number];

const isPeriod = (value: unknown): value is Period =>
  periods.some((period) => period === value);

const organizationCount = (count: number): string =>
  `${count} ${plural(count, "organization", "organizations")}`;

/**
 * Every organization whose platform can't run as it should, each a link
 * to where that is looked at or fixed. Nothing when none is.
 */
const Blocked = ({ rows }: { rows: readonly Row[] }) => {
  const blocked = rows.filter(isBlocked);
  if (blocked.length === 0) {
    return null;
  }
  return (
    <Alert live="off" variant="destructive">
      <AlertTitle>
        {`Platform issues at ${organizationCount(blocked.length)}`}
      </AlertTitle>
      <AlertDescription>
        <ul
          aria-label="Organizations with platform issues"
          {...stylex.props(styles.blocked)}
        >
          {blocked.map((row) => (
            <li key={row.id}>
              <TextLink asChild>
                <Link
                  params={{ clientId: row.id }}
                  to={sectionTo[row.health.section]}
                >
                  {`${row.name}: ${row.health.words}`}
                </Link>
              </TextLink>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
};

/**
 * Grasp's AI this month so far, beside last month's, and how many
 * organizations are near their limit; those whose core didn't report it
 * aren't in it, and it says how many.
 */
const AiFigure = ({ rows, spend }: { rows: readonly Row[]; spend: Spend }) => {
  if (spend === null) {
    return (
      <Stat
        change="Couldn’t load spend data"
        label="AI spend (USD, month to date)"
        value="Unavailable"
      />
    );
  }
  const near = rows.filter((row) => nearLimit(spendOf(spend, row))).length;
  const unread = spend.unread.length + spend.unreported.length;
  if (spend.byOrganization.length === 0 && unread > 0) {
    return (
      <Stat
        change={`${unread} not counted`}
        label="AI spend (USD, month to date)"
        value="Unavailable"
      />
    );
  }
  return (
    <Stat
      // Last month in full beside this month so far: never a share of a
      // month against a whole one.
      change={[
        `${dollarsOf(spend.lastMonth.micros)} last month`,
        near > 0 ? `${near} near limit` : null,
        unread > 0 ? `${unread} not counted` : null,
      ]
        .filter((part) => part !== null)
        .join(" · ")}
      label="AI spend (USD, month to date)"
      value={dollarsOf(spend.thisMonth.micros)}
      {...(near > 0 ? { variant: "warning" as const } : {})}
    />
  );
};

/**
 * Live, onboarding and not read make up every organization, so each
 * figure stands against the whole and the gap is said, not hidden.
 */
const Figures = ({
  rows,
  spend,
  partial,
}: {
  partial: boolean;
  rows: readonly Row[];
  spend: SpendRead;
}) => {
  const live = rows.filter(({ standing }) => standing === "live").length;
  const onboarding = rows.filter(isOnboarding);
  const risky = onboarding.filter(
    ({ standing }) => standing === "at_risk"
  ).length;
  const unread = rows.filter(isUnread).length;
  const needing = rows.filter(({ needs }) => needs.length > 0);
  const needs = needing.reduce((sum, row) => sum + needCount(row.needs), 0);
  const scope =
    needing.length === 0
      ? "No action needed"
      : `across ${needing.length} of ${organizationCount(rows.length)}`;
  return (
    <StatGroup aria-label="Organization summary" columns={4}>
      <Stat
        change={[
          `of ${organizationCount(rows.length)}`,
          unread > 0 ? `${unread} unavailable` : null,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
        label="Live"
        value={String(live)}
      />
      <Stat
        change={risky === 0 ? "None at risk" : `${risky} at risk`}
        label="Onboarding"
        value={String(onboarding.length)}
        {...(risky > 0 ? { variant: "destructive" as const } : {})}
      />
      <Stat
        change={
          partial
            ? `Partial count · ${organizationCount(needing.length)} affected`
            : scope
        }
        label="Needs attention"
        value={String(needs)}
        {...(needs > 0 ? { variant: "warning" as const } : {})}
      />
      <WithSpend
        fallback={<LoadingFigure label="AI spend (USD, month to date)" />}
        spend={spend}
      >
        {(read) => <AiFigure rows={rows} spend={read} />}
      </WithSpend>
    </StatGroup>
  );
};

/** The inbox, where everything that needs Grasp is listed. */
const OpenInbox = () => (
  <Button asChild size="xs" variant="outline">
    <Link to="/inbox">
      <Icon icon={InboxIcon} />
      Open inbox
    </Link>
  </Button>
);

const NeedsGrasp = ({ rows, note }: { rows: readonly Row[]; note: string }) => {
  const unsure = note !== "";
  // The organizations in the order that presses most, each one's most
  // pressing first, then each one's next, in turn, so the first few can't
  // fill the list before the rest are heard.
  const ordered = sorted(rows, "pressing");
  const deepest = Math.max(0, ...ordered.map(({ needs }) => needs.length));
  const all = Array.from({ length: deepest }, (_, rank) =>
    ordered.flatMap((row) => {
      const need = row.needs[rank];
      return need === undefined ? [] : [{ row, need }];
    })
  ).flat();
  const more = all.length - needsShown;
  return (
    <section aria-labelledby="home-needs" {...stylex.props(styles.part)}>
      <SectionHeader
        actions={<OpenInbox />}
        headingLevel={2}
        description={unsure && all.length > 0 ? note : undefined}
        id="home-needs"
        size="sm"
        title="Needs attention"
        variant="group"
      />
      {all.length === 0 ? (
        <Empty align="start" size="sm">
          <EmptyHeader>
            {unsure ? null : <EmptyMedia icon={CircleCheckIcon} />}
            <EmptyTitle>
              {unsure
                ? "No items in the available summaries"
                : "Nothing needs attention"}
            </EmptyTitle>
            <EmptyDescription>
              {unsure
                ? note
                : "Open items across organizations appear here and in the inbox."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup aria-label="Needs attention" separated>
          {all.slice(0, needsShown).map(({ row, need }, at) => (
            // The same line can stand twice at one older core, for two teams.
            <Item asChild key={`${row.id}-${String(at)}`} size="sm">
              <Link
                params={{ clientId: row.id }}
                search={need.search}
                to={sectionTo[need.section]}
              >
                <ItemContent>
                  <ItemTitle>{needText(need)}</ItemTitle>
                  <ItemDescription>{row.name}</ItemDescription>
                </ItemContent>
              </Link>
            </Item>
          ))}
        </ItemGroup>
      )}
      {more > 0 ? (
        <span {...stylex.props(styles.quiet)}>
          {`${more} more in the inbox.`}
        </span>
      ) : null}
    </section>
  );
};

const phaseWords: Readonly<Record<Phase, string>> = {
  setting_up: standingWords.setting_up,
  interviews: standingWords.interviews,
  waiting: standingWords.waiting,
  live: standingWords.live,
};

const Funnel = ({ rows }: { rows: readonly Row[] }) => {
  const read = rows.flatMap(({ summary }) =>
    summary === null ? [] : [phaseOf(summary.onboarding)]
  );
  const data = phases.map((phase) => ({
    phase: phaseWords[phase],
    organizations: read.filter((each) => each === phase).length,
  }));
  const unread = rows.length - read.length;
  return (
    <section aria-labelledby="home-funnel" {...stylex.props(styles.part)}>
      <SectionHeader
        headingLevel={2}
        id="home-funnel"
        size="sm"
        title="Organizations by stage"
        variant="group"
      />
      <ChartBarList
        aria-label="Organizations by stage"
        config={{ organizations: { label: "Organizations" } }}
        data={data}
        nameKey="phase"
        pattern="dither-dots"
        sortOrder="none"
        summary={`${read.length} of ${organizationCount(rows.length)}, from setting up to live.`}
      />
      {unread > 0 ? (
        <span {...stylex.props(styles.quiet)}>
          {`${unread} not counted: not deployed, unreachable, or on an older release.`}
        </span>
      ) : null}
    </section>
  );
};

/** Every organization's runs, day by day, over the last `days` days: those that share them. */
const runsByDay = (rows: readonly Row[], days: number) => {
  const byDay = new Map<
    string,
    { day: string; done: number; failed: number }
  >();
  for (const { summary } of rows) {
    for (const { day, done, failed } of summary?.activity?.runs.slice(-days) ??
      []) {
      const at = byDay.get(day) ?? { day, done: 0, failed: 0 };
      byDay.set(day, { day, done: at.done + done, failed: at.failed + failed });
    }
  }
  return [...byDay.values()]
    .toSorted((one, other) => one.day.localeCompare(other.day))
    .slice(-days)
    .map((each) => ({ ...each, day: formatDay(each.day) }));
};

/** What the runs part says over its chart: how many, out of what, or why there are none. */
const runsLine = ({
  sharing,
  total,
  done,
  failed,
  days,
}: {
  sharing: number;
  total: number;
  done: number;
  failed: number;
  days: number;
}): string => {
  if (sharing === 0) {
    return "No organizations share run data.";
  }
  const counted = `Based on ${sharing} of ${organizationCount(total)} sharing run data.`;
  if (done + failed === 0) {
    return `No workflow runs in the last ${days} days. ${counted}`;
  }
  const share = Math.round((failed / (done + failed)) * 1000) / 10;
  return `${whole(done)} completed, ${whole(failed)} failed (${share}%) in the last ${days} days. ${counted}`;
};

/** The organizations whose runs failed most over the period, each opening its page. */
const Failing = ({ rows, days }: { rows: readonly Row[]; days: number }) => {
  const failing = rows
    .flatMap((row) => {
      const activity = row.summary?.activity;
      if (activity === null || activity === undefined) {
        return [];
      }
      const runs = runsOver(activity, days);
      return runs.failed > 0 ? [{ row, ...runs }] : [];
    })
    .toSorted(
      (one, other) =>
        other.failed - one.failed || one.row.name.localeCompare(other.row.name)
    )
    .slice(0, failingShown);
  if (failing.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="home-failing" {...stylex.props(styles.part)}>
      <SectionHeader
        headingLevel={3}
        id="home-failing"
        size="sm"
        title="Most failed runs"
        variant="group"
      />
      <ItemGroup aria-label="Most failed runs" separated>
        {failing.map(({ row, done, failed }) => (
          <Item asChild key={row.id} size="sm">
            <Link
              hash={row.standing === "live" ? "runs" : undefined}
              hashScrollIntoView={false}
              search={
                row.standing === "live" && days === 7 ? { runDays: 7 } : {}
              }
              params={{ clientId: row.id }}
              to="/organizations/$clientId"
            >
              <ItemContent>
                <ItemTitle>{row.name}</ItemTitle>
                <ItemDescription>
                  {`${whole(failed)} of ${whole(done + failed)} ${plural(done + failed, "run", "runs")} failed`}
                </ItemDescription>
              </ItemContent>
            </Link>
          </Item>
        ))}
      </ItemGroup>
    </section>
  );
};

const Runs = ({ rows }: { rows: readonly Row[] }) => {
  const {
    filters: { period },
    change,
  } = useListFilters("home");
  const days = Number(period);
  const data = runsByDay(rows, days);
  const sharing = rows.filter(
    ({ summary }) =>
      summary?.activity !== null && summary?.activity !== undefined
  ).length;
  const done = data.reduce((sum, day) => sum + day.done, 0);
  const failed = data.reduce((sum, day) => sum + day.failed, 0);
  return (
    <section aria-labelledby="home-runs" {...stylex.props(styles.part)}>
      <SectionHeader
        actions={
          sharing === 0 ? null : (
            <ToggleGroup
              aria-label="Period"
              onValueChange={(value) => {
                const [next] = value;
                if (isPeriod(next)) {
                  change({ period: next });
                }
              }}
              value={[period]}
            >
              {periods.map((each) => (
                <ToggleGroupItem key={each} value={each}>
                  {`${each} days`}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )
        }
        description={runsLine({
          sharing,
          total: rows.length,
          done,
          failed,
          days,
        })}
        headingLevel={2}
        id="home-runs"
        size="sm"
        title="Workflow runs"
        variant="group"
      />
      {done + failed === 0 ? null : (
        <div {...stylex.props(styles.pair)}>
          <RunCharts data={data} />
          <Failing days={days} rows={rows} />
        </div>
      )}
    </section>
  );
};

/** Home's one action. */
export const NewOrganization = () => (
  <Button asChild size="sm">
    <Link to="/new-organization">
      <Icon icon={PlusIcon} />
      New organization
    </Link>
  </Button>
);

/** Home while the summaries are read: its figures' places, then lines. */
export const HomeLoading = () => (
  <div {...stylex.props(styles.body)}>
    <StatGroup aria-label="Organization summary" columns={4}>
      {[
        "Live",
        "Onboarding",
        "Needs attention",
        "AI spend (USD, month to date)",
      ].map((label) => (
        <LoadingFigure key={label} label={label} />
      ))}
    </StatGroup>
    <LoadingLines lines={6} />
  </div>
);

/** Everything Home shows below its heading, once the summaries are in. */
export const HomeBody = ({
  summaries,
  spend,
}: {
  summaries: readonly ClientSummary[];
  /** Read from every core apart: each part that shows it fills in once it is in. */
  spend: SpendRead;
}) => {
  const rows = summaries.map(rowOf);
  const { partial, note } = needsCoverage(summaries);
  if (rows.length === 0) {
    return (
      <Empty size="lg">
        <EmptyHeader>
          <EmptyMedia icon={PlusIcon} />
          <EmptyTitle>No organizations yet</EmptyTitle>
          <EmptyDescription>
            Add your first organization to provision its workspace and start
            onboarding.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <NewOrganization />
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <div {...stylex.props(styles.body)}>
      <Blocked rows={sorted(rows, "name")} />
      <Figures partial={partial} rows={rows} spend={spend} />
      <div {...stylex.props(styles.pair)}>
        <NeedsGrasp note={note} rows={rows} />
        <Funnel rows={rows} />
      </div>
      <Runs rows={rows} />
      <Directory rows={rows} spend={spend} />
    </div>
  );
};
