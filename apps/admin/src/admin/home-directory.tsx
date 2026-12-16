/**
 * Home's directory of organizations: every one in a table (cards below
 * 84rem, `DataRows`), found by its name or address, narrowed by a quick
 * filter that says how many each holds, and ordered by what is most
 * pressing, its name or its runs. What is typed and chosen stays on the
 * page alone: never in its address or the browser's storage. A search that
 * finds nothing says so and clears in one press.
 */
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Progress } from "@grasp-os/ui/components/progress";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, SearchIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import type { ClientSummary } from "../clients/summary.ts";
import { Choice } from "./choice.tsx";
import { DataRows } from "./data-rows.tsx";
import type { DataColumn, RowLook } from "./data-rows.tsx";
import {
  Reading,
  WithSpend,
  dollarsOf,
  inView,
  matches,
  missingWords,
  sortWords,
  sorted,
  sorts,
  spendOf,
  viewWords,
  views,
} from "./home-rows.tsx";
import type {
  Activity,
  Row,
  Sort,
  Spend,
  SpendRead,
  View,
} from "./home-rows.tsx";
import { useListFilters } from "./list-filters.tsx";
import { billingUnread, needCount } from "./needs.ts";
import type { OrgNeed } from "./needs.ts";
import { nearLimit } from "./platform-spend-sums.ts";
import {
  phaseOf,
  standingTones,
  standingWords,
  whereWords,
} from "./standing.ts";
import { plural } from "./words.ts";

const SPLIT = "@media (width >= 48rem)";

const styles = stylex.create({
  part: {
    scrollMarginBlockStart: `calc(${size.appShellBar} + ${space["3"]})`,
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  // The search beside the order on a wide window, one over the other on a phone.
  controls: {
    display: "grid",
    gap: space["2"],
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [SPLIT]: "minmax(0, 1fr) minmax(0, 15rem)",
    },
    alignItems: "center",
  },
  compact: { display: { default: "block", [SPLIT]: "none" } },
  wide: { display: { default: "none", [SPLIT]: "block" } },
  // How many are shown, and the way back to all of them.
  tally: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minHeight: space["8"],
  },
  count: { fontVariantNumeric: "tabular-nums" },
  cell: {
    display: "grid",
    minWidth: 0,
    gridTemplateColumns: "minmax(0, 1fr)",
    justifyItems: "start",
    rowGap: space["1"],
  },
  status: { minWidth: "6.5rem" },
  quiet: {
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  failed: { color: colors.destructive },
  meter: { display: "grid", gap: space["1"], minWidth: 0, width: "100%" },
});

/** A need's line, with how many of it where there are more than one. */
export const needText = ({ text, count }: OrgNeed): string =>
  count > 1 ? `${text} (${count})` : text;

/**
 * What is said when nothing is known to wait on Grasp: never that nothing
 * does while Stripe can't be read, which may hide an overdue invoice.
 */
export const noneWaiting = (unsure: boolean): string =>
  unsure ? "Stripe unavailable" : "No action needed";

/** Why its summary isn't read, under how it stands. */
const unreadLines: Readonly<
  Record<Exclude<ClientSummary["state"], "answered">, string>
> = {
  older: "Older release",
  not_deployed: "Not deployed yet",
  unreachable: "Workspace unavailable",
};

/** How it stands: a toned dot and its word, over where it is within it. */
const State = ({ row }: { row: Row }) => (
  <span {...stylex.props(styles.cell, styles.status)}>
    <Badge dot variant={standingTones[row.standing]}>
      {standingWords[row.standing]}
    </Badge>
    <span {...stylex.props(styles.quiet)}>
      {row.entry.state === "answered"
        ? whereWords(row.entry.summary)
        : unreadLines[row.entry.state]}
    </span>
  </span>
);

/** What runs there once live: workflows, Apps and agents. */
const liveWords = ({ workflowsLive, appsLive, agentsOn }: Activity) => ({
  lead: `${workflowsLive} ${plural(workflowsLive, "workflow", "workflows")} live`,
  rest: `${appsLive} ${plural(appsLive, "App", "Apps")}, ${agentsOn} ${plural(agentsOn, "agent", "agents")} on`,
});

/**
 * How far it has come: how much Grasp knows against what it opens at
 * while it onboards; once live, what runs there.
 */
const Progressed = ({ row }: { row: Row }) => {
  const { summary } = row;
  if (summary === null) {
    return <span {...stylex.props(styles.quiet)}>{missingWords(row)}</span>;
  }
  const { known, threshold } = summary.onboarding;
  if (phaseOf(summary.onboarding) !== "live") {
    return (
      <span {...stylex.props(styles.meter)}>
        <Progress
          aria-label={`${row.name}: ${known}% known, opens at ${threshold}%`}
          value={known}
          variant={row.standing === "at_risk" ? "destructive" : "default"}
        />
        <span
          {...stylex.props(styles.quiet)}
        >{`${known}% known · ${threshold}% target`}</span>
      </span>
    );
  }
  if (summary.activity === null) {
    return <span {...stylex.props(styles.quiet)}>{missingWords(row)}</span>;
  }
  const { lead, rest } = liveWords(summary.activity);
  return (
    <span {...stylex.props(styles.cell)}>
      <span>{lead}</span>
      <span {...stylex.props(styles.quiet)}>{rest}</span>
    </span>
  );
};

/** How far it has come, in words, for a card (`Progressed`). */
const progressWords = (row: Row): string => {
  const { summary } = row;
  if (summary === null) {
    return missingWords(row);
  }
  const { known, threshold } = summary.onboarding;
  if (phaseOf(summary.onboarding) !== "live") {
    return `${known}% known · ${threshold}% target`;
  }
  if (summary.activity === null) {
    return missingWords(row);
  }
  const { lead, rest } = liveWords(summary.activity);
  return `${lead}, ${rest}`;
};

/**
 * How many people did something themselves last week (the last whole
 * week, core's next to last), in a line: "8 active last week", "1–4" as
 * core sends 1 to 4, "Nobody"; or that core hasn't counted that week yet.
 */
const peopleLine = (activity: Activity): string => {
  const people = activity.activePeople.at(-2)?.people;
  if (people === undefined) {
    return "Activity pending";
  }
  return `${people === 0 ? "Nobody" : String(people)} active last week`;
};

/**
 * How it is used: its runs of the last seven days, what failed in red,
 * over how many people did something themselves last week.
 */
const Use = ({ row }: { row: Row }) => {
  const activity = row.summary?.activity;
  if (activity === null || activity === undefined || row.week === null) {
    return <span {...stylex.props(styles.quiet)}>{missingWords(row)}</span>;
  }
  const { done, failed } = row.week;
  return (
    <span {...stylex.props(styles.cell)}>
      <span>
        {done + failed === 0
          ? "No finished runs"
          : `${done + failed} ${plural(done + failed, "run", "runs")}`}
        {failed > 0 ? (
          <span {...stylex.props(styles.failed)}>{`, ${failed} failed`}</span>
        ) : null}
      </span>
      <span {...stylex.props(styles.quiet)}>{peopleLine(activity)}</span>
    </span>
  );
};

/** Its use in a line, for a card: runs, what failed, and last week's people. */
const usageWords = (row: Row): string => {
  const activity = row.summary?.activity;
  if (activity === null || activity === undefined || row.week === null) {
    return missingWords(row);
  }
  const { done, failed } = row.week;
  const runs =
    done + failed === 0
      ? "No finished runs"
      : `${done + failed} ${plural(done + failed, "run", "runs")}${failed === 0 ? "" : `, ${failed} failed`}`;
  return `${runs} · ${peopleLine(activity)}`;
};

/** Why organization AI spend isn't there: not set up, its release doesn't report it, or not read. */
const unspentWords = (row: Row, spend: Spend): string => {
  if (row.entry.state === "not_deployed") {
    return missingWords(row);
  }
  return spend?.unreported.some(({ clientId }) => clientId === row.id) === true
    ? "Not reported by its release"
    : "Unavailable";
};

/** Organization AI on Grasp's key this month against its limit, or why that isn't there. */
const Ai = ({ row, spend }: { row: Row; spend: Spend }) => {
  const own = spend === null ? undefined : spendOf(spend, row);
  if (own === undefined) {
    return (
      <span {...stylex.props(styles.quiet)}>{unspentWords(row, spend)}</span>
    );
  }
  const { graspAi } = own;
  // What Grasp's keys cost for it, as the figure adds it up: its own AI on
  // Grasp's key and Grasp's features alike.
  const spent = `${dollarsOf(own.thisMonth)} total`;
  if (graspAi === null || graspAi.limit === 0) {
    // On its own key, or a release that doesn't report the limit.
    return (
      <span {...stylex.props(styles.cell)}>
        <span>{spent}</span>
        <span {...stylex.props(styles.quiet)}>Limit unavailable</span>
      </span>
    );
  }
  const share = Math.min(
    100,
    Math.round((graspAi.spent / graspAi.limit) * 100)
  );
  return (
    <span {...stylex.props(styles.meter)}>
      <span>{spent}</span>
      <Progress
        aria-label={`${row.name}: AI use at ${share}% of its limit`}
        value={share}
        variant={nearLimit(own) ? "warning" : "default"}
      />
      <span
        {...stylex.props(styles.quiet)}
      >{`Requests ${dollarsOf(graspAi.spent)} of ${dollarsOf(graspAi.limit)} budget`}</span>
    </span>
  );
};

/** Organization AI in words, for a card. */
const aiWords = (row: Row, spend: Spend) => {
  const own = spend === null ? undefined : spendOf(spend, row);
  if (own === undefined) {
    return unspentWords(row, spend);
  }
  return (
    <span {...stylex.props(styles.cell)}>
      <span>{dollarsOf(own.thisMonth)} total</span>
      <span {...stylex.props(styles.quiet)}>
        {own.graspAi === null || own.graspAi.limit === 0
          ? "Limit unavailable"
          : `Requests ${dollarsOf(own.graspAi.spent)} of ${dollarsOf(own.graspAi.limit)} budget`}
      </span>
    </span>
  );
};

const Health = ({ row }: { row: Row }) => (
  <span {...stylex.props(styles.cell, styles.status)}>
    <Badge dot variant={row.health.tone}>
      {row.health.words}
    </Badge>
  </span>
);

/** What it waits on first, and how many more. */
const Next = ({ row }: { row: Row }) => {
  const [first] = row.needs;
  if (first === undefined) {
    return (
      <span {...stylex.props(styles.quiet)}>
        {row.summary === null
          ? missingWords(row)
          : noneWaiting(billingUnread(row.entry))}
      </span>
    );
  }
  const more = needCount(row.needs) - first.count;
  return (
    <span {...stylex.props(styles.cell)}>
      <span>{needText(first)}</span>
      {more > 0 ? (
        <span {...stylex.props(styles.quiet)}>{`and ${more} more`}</span>
      ) : null}
    </span>
  );
};

/** What it waits on first, and how many more, in words, for a card (`Next`). */
const nextWords = (row: Row): string => {
  const [first] = row.needs;
  if (first === undefined) {
    return row.summary === null
      ? missingWords(row)
      : noneWaiting(billingUnread(row.entry));
  }
  const more = needCount(row.needs) - first.count;
  return more > 0 ? `${needText(first)}, and ${more} more` : needText(first);
};

/** The table's columns, each the same fact on a card: what Grasp's AI cost fills in apart. */
const columnsOf = (spend: SpendRead): DataColumn<Row>[] => [
  {
    id: "state",
    wrap: true,
    head: "Stage",
    cell: (row) =>
      row.entry.state === "unreachable" ? (
        <span {...stylex.props(styles.quiet)}>Workspace unavailable</span>
      ) : (
        <State row={row} />
      ),
    // Under its name on a card.
    fact: () => null,
  },
  {
    id: "next",
    head: "Next",
    cell: (row) => <Next row={row} />,
    wrap: true,
    fact: (row) =>
      row.summary === null && row.needs.length === 0 ? null : nextWords(row),
  },
  {
    id: "health",
    wrap: true,
    head: "Health",
    cell: (row) => <Health row={row} />,
    fact: (row) =>
      row.health.words === standingWords[row.standing]
        ? null
        : row.health.words,
  },
  {
    id: "progress",
    wrap: true,
    head: "Progress",
    cell: (row) => <Progressed row={row} />,
    fact: (row) => (row.summary === null ? null : progressWords(row)),
  },
  {
    id: "use",
    wrap: true,
    head: "Activity",
    cell: (row) => <Use row={row} />,
    fact: (row) => (row.summary === null ? null : usageWords(row)),
  },
  {
    id: "ai",
    wrap: true,
    head: "AI spend (USD)",
    cell: (row) => (
      <WithSpend fallback={<Reading />} spend={spend}>
        {(read) => <Ai row={row} spend={read} />}
      </WithSpend>
    ),
    fact: (row) => (
      <WithSpend fallback="Loading…" spend={spend}>
        {(read) => aiWords(row, read)}
      </WithSpend>
    ),
  },
];

/** How a row and a card open their organization. */
const organizationLink = (row: Row, look: RowLook) => (
  <Link {...look} params={{ clientId: row.id }} to="/organizations/$clientId" />
);

/** How it stands, under its name on a card. */
const organizationLead = (row: Row) => <State row={row} />;

const organizationName = (row: Row): string => row.name;

const organizationKey = (row: Row): string => row.id;

const sortItems = sorts.map((value) => ({ value, label: sortWords[value] }));

const isView = (value: unknown): value is View =>
  views.some((view) => view === value);

const isSort = (value: string): value is Sort =>
  sorts.some((sort) => sort === value);

const organizationCount = (count: number): string =>
  `${count} ${plural(count, "organization", "organizations")}`;

/** Every organization, found, narrowed and ordered as staff choose. */
export const Directory = ({
  rows,
  spend,
}: {
  rows: readonly Row[];
  spend: SpendRead;
}) => {
  const {
    filters: { query, view, sort },
    change,
  } = useListFilters("home");
  const found = rows.filter((row) => matches(row, query));
  const shown = sorted(
    found.filter((row) => inView(view, row)),
    sort
  );
  // A filter with none is left out, unless it is the one chosen: its way back.
  const offered = views.flatMap((each) => {
    const count = found.filter((row) => inView(each, row)).length;
    return each === "all" || each === view || count > 0
      ? [{ view: each, count }]
      : [];
  });
  const narrowed = query.trim() !== "" || view !== "all";
  const clear = () => {
    change({ query: "", view: "all" });
  };
  return (
    <section
      aria-labelledby="home-organizations"
      {...stylex.props(styles.part)}
    >
      <SectionHeader
        headingLevel={2}
        id="home-organizations"
        size="sm"
        title="Organizations"
        description="Runs cover seven days by UTC start date. Monthly AI totals include platform features. Only organization requests count toward the budget."
        variant="group"
      />
      <div {...stylex.props(styles.controls)}>
        <InputGroup>
          <InputGroupAddon>
            <Icon icon={SearchIcon} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search organizations"
            id="directory-search"
            autoComplete="off"
            onChange={(event) => {
              change({ query: event.target.value });
            }}
            placeholder="Search by name or address"
            type="search"
            value={query}
          />
          {query === "" ? null : <InputGroupClear aria-label="Clear search" />}
        </InputGroup>
        <Choice
          items={sortItems}
          label="Order"
          onValueChange={(value) => {
            if (isSort(value)) {
              change({ sort: value });
            }
          }}
          value={sort}
        />
      </div>
      <div {...stylex.props(styles.compact)}>
        <Choice
          label="Filter organizations"
          items={offered.map((each) => ({
            value: each.view,
            label: `${viewWords[each.view]} (${each.count})`,
          }))}
          onValueChange={(value) => {
            if (isView(value)) {
              change({ view: value });
            }
          }}
          value={view}
        />
      </div>
      <div {...stylex.props(styles.wide)}>
        <ToggleGroup
          aria-label="Show"
          onValueChange={(value) => {
            const [next] = value;
            // Pressing the chosen filter again goes back to all of them.
            change({ view: isView(next) ? next : "all" });
          }}
          size="sm"
          value={[view]}
        >
          {offered.map((each) => (
            <ToggleGroupItem key={each.view} value={each.view}>
              {viewWords[each.view]}{" "}
              <span {...stylex.props(styles.count)}>{each.count}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div {...stylex.props(styles.tally)}>
        <output aria-live="polite" {...stylex.props(styles.quiet)}>
          {narrowed
            ? `${shown.length} of ${organizationCount(rows.length)}`
            : organizationCount(rows.length)}
        </output>
        {narrowed ? (
          <Button onClick={clear} size="xs" variant="ghost">
            <Icon icon={XIcon} />
            Clear filters
          </Button>
        ) : null}
      </div>
      {shown.length === 0 ? (
        <Empty align="start" size="sm">
          <EmptyHeader>
            <EmptyMedia icon={SearchIcon} />
            <EmptyTitle>No organization matches</EmptyTitle>
            <EmptyDescription>
              {query.trim() === ""
                ? `None is under ${viewWords[view]} now.`
                : `None under ${viewWords[view]} has “${query.trim()}” in its name or address.`}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={clear} size="sm" variant="outline">
              Show every organization
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <DataRows
          columns={columnsOf(spend)}
          label="Organizations"
          lead={organizationLead}
          link={organizationLink}
          name={organizationName}
          nameHead="Organization"
          rowKey={organizationKey}
          rows={shown}
        />
      )}
    </section>
  );
};
