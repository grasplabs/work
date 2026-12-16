/**
 * Home's organizations as rows: each one's summary, how it stands, how its
 * platform runs and where that is fixed, what needs Grasp there, and its
 * runs of the last seven days; how the directory narrows, searches and
 * orders them; and what Grasp's AI cost, which fills in apart once every
 * core is read. Counts and dates only, as the summaries hold them.
 */
import type { AdminSummary } from "@grasp-os/shared/admin-summary";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Suspense } from "react";
import type { ReactElement } from "react";

import type { ClientSummary } from "../clients/summary.ts";
import { needCount, summaryNeedsOf } from "./needs.ts";
import type { OrgNeed } from "./needs.ts";
import { microsPerDollar } from "./platform-spend-sums.ts";
import type {
  OrganizationSpend,
  PlatformSpend,
} from "./platform-spend-sums.ts";
import type { OrgSection } from "./sections.ts";
import { useSettled } from "./settled.tsx";
import type { Deferred } from "./settled.tsx";
import { standingOf } from "./standing.ts";
import type { Standing } from "./standing.ts";
import { dollarsWhole, plural } from "./words.ts";

const styles = stylex.create({
  quiet: {
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
});

/** The days of runs the directory counts, today's included. */
export const weekDays = 7;

/** How a company uses Grasp, while its summary shares it. */
export type Activity = NonNullable<AdminSummary["activity"]>;

/** Runs over some days: done and failed. */
export interface RunCount {
  done: number;
  failed: number;
}

/** How its platform runs, in a toned word, and the section where it is looked at or fixed. */
export interface Health {
  tone: BadgeVariant;
  words: string;
  section: OrgSection;
}

/** One organization as Home says it. */
export interface Row {
  entry: ClientSummary;
  id: string;
  name: string;
  /** `<id>.<domain>`, which a search finds it by too. */
  hostname: string | null;
  standing: Standing;
  /** Its summary, while its core answers one. */
  summary: AdminSummary | null;
  needs: OrgNeed[];
  health: Health;
  /** Its runs of the last seven days; null while it doesn't share them. */
  week: RunCount | null;
}

/** Runs of the last `days` days in `activity`, today's included. */
export const runsOver = (activity: Activity, days: number): RunCount => {
  const last = activity.runs.slice(-days);
  return {
    done: last.reduce((sum, day) => sum + day.done, 0),
    failed: last.reduce((sum, day) => sum + day.failed, 0),
  };
};

/** How its platform runs: what blocks it in red, what to look at in amber. */
const healthOf = (
  entry: ClientSummary,
  summary: AdminSummary | null
): Health => {
  const { client } = entry;
  if (entry.state === "unreachable") {
    return {
      tone: "destructive",
      words: "Unreachable",
      section: "monitoring",
    };
  }
  if (entry.state === "not_deployed") {
    return client.setup?.state === "needs_attention"
      ? {
          tone: "destructive",
          words: "Setup needs attention",
          section: "setup",
        }
      : { tone: "default", words: "Provisioning", section: "setup" };
  }
  if (client.rollout.failed !== null) {
    return {
      tone: "destructive",
      words: "Last deploy failed",
      section: "setup",
    };
  }
  const connectors = summary?.connectors;
  if (connectors === null) {
    // Connect didn't answer its core.
    return {
      tone: "warning",
      words: "Connectors unavailable",
      section: "integrations",
    };
  }
  if (connectors !== undefined && connectors.again > 0) {
    return {
      tone: "warning",
      words: `${connectors.again} ${plural(connectors.again, "connector needs", "connectors need")} sign-in`,
      section: "integrations",
    };
  }
  if (client.rollout.behind > 0) {
    return {
      tone: "warning",
      words: `${client.rollout.behind} ${plural(client.rollout.behind, "release", "releases")} behind`,
      section: "setup",
    };
  }
  return { tone: "success", words: "Running", section: "overview" };
};

export const rowOf = (entry: ClientSummary): Row => {
  const summary = entry.state === "answered" ? entry.summary : null;
  const activity = summary?.activity ?? null;
  return {
    entry,
    id: entry.client.id,
    name: entry.client.name,
    hostname: entry.client.hostname,
    standing: standingOf(entry),
    summary,
    needs: summaryNeedsOf(entry),
    health: healthOf(entry, summary),
    week: activity === null ? null : runsOver(activity, weekDays),
  };
};

/** Its platform can't run as it should: a person at Grasp has to step in. */
export const isBlocked = (row: Row): boolean =>
  row.health.tone === "destructive";

/** Standings on the way to working in Grasp, its platform's setup included. */
const onboardingStandings: ReadonlySet<Standing> = new Set([
  "not_deployed",
  "setting_up",
  "interviews",
  "waiting",
  "at_risk",
]);

/** It is on its way to working in Grasp. */
export const isOnboarding = (row: Row): boolean =>
  onboardingStandings.has(row.standing);

/** Its core didn't answer, or its release is too old to say how it stands. */
export const isUnread = (row: Row): boolean =>
  row.standing === "unreachable" || row.standing === "older";

/** The directory's quick filters, in the order they stand. */
export const views = [
  "all",
  "needs",
  "blocked",
  "at_risk",
  "onboarding",
  "live",
  "unread",
] as const;
export type View = (typeof views)[number];

export const viewWords: Readonly<Record<View, string>> = {
  all: "All",
  needs: "Needs attention",
  blocked: "Workspace issues",
  at_risk: "At risk",
  onboarding: "Onboarding",
  live: "Live",
  unread: "Unavailable",
};

/** Whether `row` is under `view`. */
export const inView = (view: View, row: Row): boolean => {
  switch (view) {
    case "all": {
      return true;
    }
    case "needs": {
      return row.needs.length > 0;
    }
    case "blocked": {
      return isBlocked(row);
    }
    case "at_risk": {
      return row.standing === "at_risk";
    }
    case "onboarding": {
      return isOnboarding(row);
    }
    case "live": {
      return row.standing === "live";
    }
    case "unread": {
      return isUnread(row);
    }
    default: {
      return view satisfies never;
    }
  }
};

/** Whether `row` is found by what was typed: its name, its id or its address, any case. */
export const matches = (row: Row, query: string): boolean => {
  const words = query.trim().toLocaleLowerCase("en");
  return (
    words === "" ||
    [row.name, row.id, row.hostname ?? ""].some((field) =>
      field.toLocaleLowerCase("en").includes(words)
    )
  );
};

/** The orders the directory lists them in. */
export const sorts = ["pressing", "name", "runs", "failed"] as const;
export type Sort = (typeof sorts)[number];

export const sortWords: Readonly<Record<Sort, string>> = {
  pressing: "Most urgent first",
  name: "Name, A to Z",
  runs: "Most finished runs (7 days)",
  failed: "Most failed runs (7 days)",
};

/** What goes wrong or waits on Grasp first, live last. */
const standingOrder: Readonly<Record<Standing, number>> = {
  at_risk: 0,
  unreachable: 1,
  waiting: 2,
  older: 3,
  interviews: 4,
  setting_up: 5,
  not_deployed: 6,
  live: 7,
};

const byName = (one: Row, other: Row): number =>
  one.name.localeCompare(other.name, "en");

/** A count to order by, most first; a row without it after every row with it. */
const mostFirst = (one: number | null, other: number | null): number =>
  (other ?? -1) - (one ?? -1);

const comparers: Readonly<Record<Sort, (one: Row, other: Row) => number>> = {
  pressing: (one, other) =>
    Number(isBlocked(other)) - Number(isBlocked(one)) ||
    standingOrder[one.standing] - standingOrder[other.standing] ||
    needCount(other.needs) - needCount(one.needs) ||
    byName(one, other),
  name: byName,
  runs: (one, other) =>
    mostFirst(
      one.week === null ? null : one.week.done + one.week.failed,
      other.week === null ? null : other.week.done + other.week.failed
    ) || byName(one, other),
  failed: (one, other) =>
    mostFirst(one.week?.failed ?? null, other.week?.failed ?? null) ||
    byName(one, other),
};

/** `rows` in the order `sort` says. */
export const sorted = (rows: readonly Row[], sort: Sort): Row[] =>
  rows.toSorted(comparers[sort]);

/** Why a figure of a row isn't there, in words: never a bare dash. */
export const missingWords = (row: Row): string => {
  switch (row.entry.state) {
    case "older": {
      return "Update required";
    }
    case "not_deployed": {
      return "Not deployed yet";
    }
    case "unreachable": {
      return "Unavailable";
    }
    case "answered": {
      // Its summary is in, without how it uses Grasp: it turned Grasp
      // staff access off, or, a core of a release before the switch, says
      // nothing of it.
      return row.summary?.staffAccess === "off"
        ? "Staff access off"
        : "Not reported";
    }
    default: {
      return row.entry satisfies never;
    }
  }
};

/** What Grasp's AI cost, once read: each organization's, or null when it couldn't be. */
export type Spend = PlatformSpend | null;

/** What Grasp's AI cost as Home's loader has it: undefined while it isn't asked yet (a preload). */
export type SpendRead = Deferred<Spend> | undefined;

export const dollarsOf = (micros: number): string =>
  dollarsWhole(micros / microsPerDollar);

/** Organization `row`'s AI spend, as its core reported it, if it did. */
export const spendOf = (
  spend: PlatformSpend,
  row: Row
): OrganizationSpend | undefined =>
  spend.byOrganization.find(({ clientId }) => clientId === row.id);

/** What a cell of spend says until it is read. */
export const Reading = () => (
  <span {...stylex.props(styles.quiet)}>Loading…</span>
);

const SpendSettled = ({
  spend,
  children,
}: {
  spend: Deferred<Spend>;
  children: (spend: Spend) => ReactElement | string;
}) => children(useSettled(spend));

/**
 * What Grasp's AI cost, in its own place once read: every core is asked,
 * so the rest of Home never waits on it. `fallback` until then.
 */
export const WithSpend = ({
  spend,
  fallback,
  children,
}: {
  spend: SpendRead;
  fallback: ReactElement | string;
  children: (spend: Spend) => ReactElement | string;
}) =>
  spend === undefined ? (
    fallback
  ) : (
    <Suspense fallback={fallback}>
      <SpendSettled spend={spend}>{children}</SpendSettled>
    </Suspense>
  );
