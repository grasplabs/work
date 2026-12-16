/**
 * An organization's Monitoring: how its own Grasp runs on Cloudflare, read
 * from Cloudflare's own analytics over the last 24 hours, 7 days or 30
 * days (the deployer's src/clients/monitoring.ts). Composed as the
 * product composes a page, to answer at a glance whether it is healthy,
 * what it uses, what is growing and what goes wrong: the span read and
 * which figures Cloudflare couldn't give, and what is worth a look, each
 * a link to its part; four figures, each with its trend and its change
 * against the period before; what it costs and what each resource is
 * priced on; then a part each for its requests and errors, how fast it
 * answers, its stores (Durable Objects), its databases and its files,
 * each its figures in a small table and one or two charts.
 *
 * Each part stands on what it reads: one Cloudflare couldn't answer says
 * so in its place, and never shows a zero that reads as no use. A count of
 * zero is one Cloudflare answered. The estimate is the period's use at
 * list prices, never carried forward to a month it didn't cover.
 *
 * Damsko's charts draw a series in its value colour. Most charts here
 * draw one thing over time (requests, the share that failed); the speed
 * charts draw core as the value and connect as its peer, in the peer
 * colour and dashed, each named at its end. What splits a total (by
 * Worker, kind, database, bucket or reason) stands in a table or a bar
 * list, with its numbers.
 *
 * Every chart has a point for every bucket of the period, so the days and
 * hours along the bottom are always there; a bucket nothing ran in has no
 * value, never a zero, and its line passes over it.
 */
import type {
  DatabaseRow,
  FileOperationRow,
  MonitoredWorker,
  MonitoringPeriod,
  MonitoringRead,
  SpeedRow,
} from "@grasp-os/shared/deployer/monitoring";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import {
  ChartArea,
  ChartBar,
  ChartBarList,
  ChartContainer,
  ChartGrid,
  ChartLabels,
  ChartLine,
  ChartSparkline,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from "@grasp-os/ui/components/chart";
import { Link } from "@grasp-os/ui/components/link";
import { Progress } from "@grasp-os/ui/components/progress";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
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
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import {
  costOf,
  kindKey,
  lastOf,
  operationClass,
  rowsOf,
  sum,
  usageCostByBucket,
} from "./cloudflare-prices.ts";
import type { CostEstimate, Resource } from "./cloudflare-prices.ts";
import { EmptyPart, PagePart } from "./page-part.tsx";
import {
  byteSize,
  dollars,
  duration,
  formatList,
  formatPercent,
  plural,
  shortCount,
  whole,
} from "./words.ts";

const WIDE = "@media (width >= 64rem)";

const styles = stylex.create({
  page: { display: "flex", flexDirection: "column", gap: space["8"] },
  top: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  // Two charts side by side on a wide window, one under the other below.
  pair: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [WIDE]: "repeat(2, minmax(0, 1fr))",
    },
    columnGap: space["8"],
    rowGap: space["5"],
  },
  part: { display: "flex", flexDirection: "column", gap: space["5"] },
  // A volume chart and the share under it, read as one.
  stacked: { display: "flex", flexDirection: "column", gap: space["2"] },
  block: { display: "flex", flexDirection: "column", gap: space["2"] },
  // What stands out, a line each.
  flags: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: space["4"],
  },
  // A share beside its bar, on one line.
  share: {
    display: "grid",
    gridTemplateColumns: "minmax(4rem, 10rem) 3rem",
    alignItems: "center",
    justifyContent: "end",
    gap: space["3"],
  },
});

/** How each period is offered, and said in a line ("the last 7 days"). */
const periodWords: Readonly<
  Record<MonitoringPeriod, { choice: string; last: string; before: string }>
> = {
  day: {
    choice: "24 hours",
    last: "the last 24 hours",
    before: "the previous 24 hours",
  },
  week: {
    choice: "7 days",
    last: "the last 7 days",
    before: "the previous 7 days",
  },
  month: {
    choice: "30 days",
    last: "the last 30 days",
    before: "the previous 30 days",
  },
};

/** How Cloudflare says a request ended, in plain staff wording. */
const statusWords: Readonly<Record<string, string>> = {
  success: "Succeeded",
  scriptThrewException: "Uncaught exception",
  exceededCpu: "Exceeded CPU limit",
  exceededMemory: "Exceeded memory limit",
  exceededResources: "Exceeded resource limit",
  canceled: "Cancelled",
  clientDisconnected: "Client disconnected",
  responseStreamDisconnected: "Response stream disconnected",
  loadShed: "Load shed by Cloudflare",
  internal: "Cloudflare internal error",
  scriptNotFound: "Worker not found",
};

const workerWords: Readonly<Record<MonitoredWorker, string>> = {
  core: "Core",
  connect: "Connect",
};

const workerOrder: readonly MonitoredWorker[] = ["core", "connect"];

const resourceWords: Readonly<Record<Resource, string>> = {
  workers: "Workers",
  objects: "Durable Objects",
  databases: "Databases",
  files: "Files",
};

/** A Durable Object class in words: `ChatSession` as "Chat session"; one not known as "Other". */
const kindWords = (kind: string): string => {
  if (kind === "") {
    return "Other";
  }
  const words = kind.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, " ").toLowerCase();
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
};

/**
 * Each kind's name in `rows`, by its key: its class in words, with its
 * Worker where a class of that name is on both ("Clock (core)").
 */
const kindNames = (
  rows: readonly { worker: MonitoredWorker; kind: string }[]
): Map<string, string> => {
  const workersOf = Map.groupBy(rows, ({ kind }) => kind);
  return new Map(
    rows.map((row) => [
      kindKey(row),
      new Set((workersOf.get(row.kind) ?? []).map(({ worker }) => worker))
        .size > 1
        ? `${kindWords(row.kind)} (${row.worker})`
        : kindWords(row.kind),
    ])
  );
};

/** A database's or a bucket's name in the release, in words: `grasp-os-audit-archive` as "Audit archive". */
const storeWords = (name: string): string => {
  const words = name.replace(/^grasp-os-/u, "").replaceAll("-", " ");
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
};

const timeFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const dayOfWeek = timeFormat({ weekday: "short", day: "numeric" });
const dayOfMonth = timeFormat({
  weekday: "short",
  day: "numeric",
  month: "short",
});
const hourOfDay = timeFormat({ hour: "2-digit", minute: "2-digit" });

/** A bucket's start, as a date. */
const dateOf = (read: Pick<MonitoringRead, "bucket">, at: string): Date =>
  new Date(read.bucket === "day" ? `${at}T00:00:00Z` : at);

/**
 * A bucket's start as its chart's tooltip and table say it, in UTC:
 * "Fri 5, 13:00" by the hour, "Fri 5 Dec" by the day. The same along the
 * bottom, where only its day ("Fri 5") or its hour ("13:00") is written.
 */
const bucketLabel = (
  read: Pick<MonitoringRead, "bucket">,
  at: string
): string => {
  const date = dateOf(read, at);
  return read.bucket === "day"
    ? dayOfMonth.format(date)
    : `${dayOfWeek.format(date)}, ${hourOfDay.format(date)}`;
};

/**
 * Where the time along the bottom is named, one rule for every chart: a
 * day's start for 7 and 30 days (every day, or every Monday over 30), a
 * round hour for 24 hours (every third), each said as the day or the hour.
 */
export const timeTicks = (
  read: Pick<MonitoringRead, "period" | "bucket" | "buckets">
) => {
  const ticks = read.buckets.filter((at) => {
    const date = dateOf(read, at);
    if (read.period === "day") {
      return date.getUTCHours() % 3 === 0;
    }
    if (read.period === "week") {
      return date.getUTCHours() === 0;
    }
    return date.getUTCDay() === 1;
  });
  return {
    ticks: ticks.map((at) => bucketLabel(read, at)),
    format: (value: string | number) => {
      const label = String(value);
      if (read.period === "day") {
        return label.split(", ")[1] ?? label;
      }
      return read.bucket === "day"
        ? label.split(" ").slice(0, 2).join(" ")
        : (label.split(", ")[0] ?? label);
    },
  };
};

/** The time along the bottom of a chart over the period. */
const TimeAxis = ({ read }: { read: MonitoringRead }) => {
  const { ticks, format } = timeTicks(read);
  return <ChartXAxis ticks={ticks} valueFormatter={format} />;
};

/** The bucket a chart's table names its rows by. */
const bucketHead = (read: MonitoringRead) =>
  read.bucket === "hour" ? "Hour (UTC)" : "Day (UTC)";

/**
 * One row a bucket, every bucket of the period in order, each series
 * summed from `rows` that fall in it: a bucket nothing fell in counts
 * nothing, which Cloudflare answered.
 */
const seriesOf = <Row extends { at: string }>(
  read: MonitoringRead,
  rows: readonly Row[],
  series: Record<string, (row: Row) => number>
): Record<string, string | number>[] => {
  const byBucket = Map.groupBy(rows, (row) => row.at);
  return read.buckets.map((at) => {
    const inIt = byBucket.get(at) ?? [];
    return {
      at: bucketLabel(read, at),
      ...Object.fromEntries(
        Object.entries(series).map(([key, field]) => [key, sum(inIt, field)])
      ),
    };
  });
};

/** A count up a chart's side, as everywhere on the page: "1.2K", "40M". */
const axisCount = (value: string | number): string => shortCount(Number(value));

/** A share, as a rate is read: "0.3%" below 10%, "12%" above. */
const share = (value: number): string =>
  value > 0 && value < 0.1
    ? `${(value * 100).toFixed(1)}%`
    : formatPercent(value);

/** A part that couldn't be read now, in a line. */
const Unread = () => (
  <EmptyPart>
    Cloudflare did not return these metrics right now. Reload to try again.
  </EmptyPart>
);

/** A part's estimate beside its title: its sum, said as an estimate; nothing while none of it was read. */
const PartCost = ({
  estimate,
  resource,
}: {
  estimate: CostEstimate;
  resource: Resource;
}) => {
  const cost = estimate.resources.find((each) => each.resource === resource);
  if (cost?.dollars === null || cost === undefined) {
    return null;
  }
  return (
    <Text as="span" color="muted" size="sm">
      {`Est. ${dollars(cost.dollars)}${cost.partial ? " (partial)" : ""}`}
    </Text>
  );
};

/** One titled part of the page, as the admin's pages set one: its title, one short line, and what it holds. */
const Section = ({
  id,
  title,
  description,
  actions,
  children,
}: {
  id: string;
  title: string;
  description: string;
  actions?: ReactNode;
  children: ReactNode;
}) => (
  <PagePart action={actions} description={description} id={id} title={title}>
    <div {...stylex.props(styles.part)}>{children}</div>
  </PagePart>
);

/** A small table of figures: a head over each column, a row a thing, numbers at the end. */
const Figures = ({
  label,
  heads,
  rows,
  words,
}: {
  label: string;
  heads: readonly string[];
  rows: readonly { key: string; cells: readonly ReactNode[] }[];
  /** The column, by its place, that holds words rather than a figure: its cells wrap, at the start. */
  words?: number;
}) => (
  <Table aria-label={label}>
    <TableHeader>
      <TableRow>
        {heads.map((head, index) => (
          <TableHead
            align={index === 0 || index === words ? "start" : "end"}
            key={head}
          >
            {head}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
    <TableBody>
      {rows.map(({ key, cells }) => (
        <TableRow key={key}>
          {cells.map((cell, index) => (
            <TableCell
              align={index === 0 || index === words ? "start" : "end"}
              wrap={index === words}
              // The cells keep their order: their place names them.
              key={index}
              rowHeader={index === 0}
            >
              {cell}
            </TableCell>
          ))}
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

/** A count over time: an area by the hour, where bars would stand as a comb; bars by the day. */
const Volume = ({ read, dataKey }: { read: MonitoringRead; dataKey: string }) =>
  read.bucket === "hour" ? (
    <ChartArea dataKey={dataKey} />
  ) : (
    <ChartBar dataKey={dataKey} />
  );

/** A chart's own title over it. */
const ChartTitle = ({ children }: { children: ReactNode }) => (
  <Text size="sm" weight="medium">
    {children}
  </Text>
);

// ---- The figures at the top --------------------------------------------------

/** A change, rising or falling, against the period before, in words that say which. */
const changeWords = (
  now: number,
  before: number,
  period: MonitoringPeriod,
  format: (value: number) => string
): string => {
  const against = periodWords[period].before;
  if (before === 0 && now > 0) {
    return `None in ${against}`;
  }
  // Said as it is shown: two figures that read alike are the same.
  if (format(now) === format(before)) {
    return `Same as ${against}`;
  }
  return `${now > before ? "Up" : "Down"} from ${format(before)} in ${against}`;
};

/** Whether a rise from `before` to `now` is one worth a look: more than a tenth up. */
const worse = (now: number, before: number): boolean =>
  before > 0 && now > before * 1.1;

const Sparkline = ({
  label,
  values,
  summary,
}: {
  label: string;
  values: readonly number[];
  summary: string;
}) =>
  values.length > 1 ? (
    <ChartSparkline
      aria-label={label}
      size="lg"
      summary={summary}
      values={values}
    />
  ) : undefined;

const notRead = (label: string) => (
  <Stat key={label} label={label} value="Unavailable" />
);

/** Its requests and errors, bucket by bucket, and in all; null when not read. */
const requestsOf = (read: MonitoringRead) => {
  const workers = rowsOf(read.workers);
  if (workers === null) {
    return null;
  }
  const perBucket = seriesOf(read, workers, {
    requests: (row) => row.requests,
    errors: (row) => row.errors,
  });
  const requests = sum(workers, (row) => row.requests);
  const errors = sum(workers, (row) => row.errors);
  return {
    perBucket,
    requests,
    errors,
    rate: requests === 0 ? 0 : errors / requests,
  };
};

const RequestsFigure = ({ read }: { read: MonitoringRead }) => {
  const counts = requestsOf(read);
  if (counts === null) {
    return notRead("Requests");
  }
  const previous =
    read.previous.state === "read" ? read.previous.value : undefined;
  return (
    <Stat
      chart={
        <Sparkline
          label={`Requests over ${periodWords[read.period].last}`}
          summary={`${whole(counts.requests)} requests`}
          values={counts.perBucket.map((row) => Number(row.requests))}
        />
      }
      change={
        previous === undefined
          ? "Previous period unavailable"
          : changeWords(
              counts.requests,
              previous.requests,
              read.period,
              shortCount
            )
      }
      label="Requests"
      value={shortCount(counts.requests)}
    />
  );
};

const FailedFigure = ({ read }: { read: MonitoringRead }) => {
  const counts = requestsOf(read);
  if (counts === null) {
    return notRead("Failed requests");
  }
  const previous =
    read.previous.state === "read" ? read.previous.value : undefined;
  const before =
    previous === undefined || previous.requests === 0
      ? undefined
      : previous.errors / previous.requests;
  const flagged =
    counts.rate >= 0.01 || (before !== undefined && worse(counts.rate, before));
  return (
    <Stat
      chart={
        <Sparkline
          label={`Error rate over ${periodWords[read.period].last}`}
          summary={`${share(counts.rate)} failed`}
          values={counts.perBucket.map((row) =>
            Number(row.requests) === 0
              ? 0
              : Number(row.errors) / Number(row.requests)
          )}
        />
      }
      change={
        before === undefined
          ? `${shortCount(counts.errors)} of ${shortCount(counts.requests)} requests`
          : changeWords(counts.rate, before, read.period, share)
      }
      label="Failed requests"
      value={counts.errors === 0 ? "None" : share(counts.rate)}
      variant={flagged ? "warning" : "default"}
    />
  );
};

const SpeedFigure = ({ read }: { read: MonitoringRead }) => {
  if (read.workerSpeed.state === "unread") {
    return notRead("Core response time");
  }
  const median = read.workerSpeed.value.find(
    ({ worker }) => worker === "core"
  )?.wallP50;
  if (median === undefined) {
    return (
      <Stat
        change="No requests recorded"
        label="Core response time"
        value="None"
      />
    );
  }
  const before =
    read.previous.state === "read" ? read.previous.value.coreWallP50 : null;
  const speed = rowsOf(read.speed);
  const core = (speed ?? []).filter(({ worker }) => worker === "core");
  return (
    <Stat
      chart={
        // Its hours where core ran something: an hour it didn't is no time at all, not a fast one.
        speed === null ? undefined : (
          <Sparkline
            label={`Core median response time over ${periodWords[read.period].last}`}
            summary={`Median ${duration(median)}`}
            values={core
              .toSorted((one, other) => one.at.localeCompare(other.at))
              .map((row) => row.wallP50)}
          />
        )
      }
      change={
        before === null
          ? "Median (p50)"
          : `Median · ${changeWords(median, before, read.period, duration).toLowerCase()}`
      }
      label="Core response time"
      value={duration(median)}
      variant={before !== null && worse(median, before) ? "warning" : "default"}
    />
  );
};

/** The four figures: requests, the share that failed, core's response time, and the estimate. */
const Summary = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => (
  <StatGroup aria-label="Monitoring summary" columns={4}>
    <RequestsFigure read={read} />
    <FailedFigure read={read} />
    <SpeedFigure read={read} />
    <Stat
      chart={
        // Only while what it used could be read: the trend of the rest is flat.
        read.workers.state === "read" ? (
          <Sparkline
            label={`Estimated usage cost over ${periodWords[read.period].last}`}
            summary={dollars(estimate.total)}
            values={usageCostByBucket(read)}
          />
        ) : undefined
      }
      change={`List prices (USD), before allowances${estimate.partial ? " (partial)" : ""}`}
      label="Estimated cost"
      value={dollars(estimate.total)}
    />
  </StatGroup>
);

// ---- What stands out, and what was read -----------------------------------------

/** Each dataset of a read, in words, as a line of what couldn't be read names it, in the page's order. */
const datasets = [
  ["workers", "Worker requests and errors"],
  ["speed", "hourly response times"],
  ["workerSpeed", "response times by Worker"],
  ["previous", "previous period comparison"],
  ["objects", "Durable Object requests"],
  ["objectUse", "Durable Object active time and rows"],
  ["objectStorage", "Durable Object storage"],
  ["databases", "D1 queries and rows"],
  ["databaseSize", "D1 database sizes"],
  ["fileStorage", "R2 bucket storage"],
  ["fileOperations", "R2 bucket operations"],
] as const;

/** The datasets Cloudflare couldn't give, in words. */
const unreadOf = (read: MonitoringRead): string[] =>
  datasets.flatMap(([key, words]) =>
    read[key].state === "unread" ? [words] : []
  );

/** How Cloudflare says a request ran out of what a Worker may use, in words after a count of requests. */
const limitWords: Readonly<Record<string, string>> = {
  exceededCpu: "exceeded the CPU limit",
  exceededMemory: "exceeded the memory limit",
  exceededResources: "exceeded a resource limit",
};

const spanFormat = timeFormat({
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** One thing worth a look: what it is, and the part it is in. */
interface Flag {
  key: string;
  words: string;
  part: string;
}

/**
 * What stands out in the period, each in a line that leads to its part:
 * a share of failures of 1% or more, or more than a tenth up on the period
 * before; requests that ran out of what a Worker may use; core answering
 * more than a tenth slower than before.
 */
const flagsOf = (read: MonitoringRead): Flag[] => {
  const flags: Flag[] = [];
  const counts = requestsOf(read);
  const previous =
    read.previous.state === "read" ? read.previous.value : undefined;
  if (counts !== null && counts.errors > 0) {
    const before =
      previous === undefined || previous.requests === 0
        ? undefined
        : previous.errors / previous.requests;
    if (
      counts.rate >= 0.01 ||
      (before !== undefined && worse(counts.rate, before))
    ) {
      flags.push({
        key: "failed",
        words: `${share(counts.rate)} of requests failed (${shortCount(counts.errors)} of ${shortCount(counts.requests)})${before === undefined ? "" : `, ${changeWords(counts.rate, before, read.period, share).toLowerCase()}`}.`,
        part: "requests",
      });
    }
  }
  const limited = (rowsOf(read.workers) ?? []).filter(
    ({ status }) => limitWords[status] !== undefined
  );
  if (limited.length > 0) {
    const byStatus = [...Map.groupBy(limited, ({ status }) => status)];
    flags.push({
      key: "limits",
      words: `${byStatus
        .map(
          ([status, rows]) =>
            `${shortCount(sum(rows, (row) => row.requests))} ${plural(
              sum(rows, (row) => row.requests),
              "request",
              "requests"
            )} ${limitWords[status] ?? status}`
        )
        .join(", ")}.`,
      part: "requests",
    });
  }
  const median =
    read.workerSpeed.state === "read"
      ? read.workerSpeed.value.find(({ worker }) => worker === "core")?.wallP50
      : undefined;
  const before = previous?.coreWallP50 ?? null;
  if (median !== undefined && before !== null && worse(median, before)) {
    flags.push({
      key: "speed",
      words: `Core median response time is ${duration(median)}, up from ${duration(before)} in ${periodWords[read.period].before}.`,
      part: "speed",
    });
  }
  return flags;
};

/**
 * Over the figures: the span they cover, in UTC, and which of them
 * Cloudflare couldn't give now; then, when anything stands out, what,
 * each a link to its part.
 */
const ReadNote = ({ read }: { read: MonitoringRead }) => {
  const unread = unreadOf(read);
  const flags = flagsOf(read);
  const total = datasets.length;
  return (
    <div {...stylex.props(styles.block)}>
      <Text color="muted" size="sm">
        {`${spanFormat.format(new Date(read.since))} to ${spanFormat.format(new Date(read.until))} UTC. ${
          unread.length === 0
            ? "All metrics loaded."
            : `Loaded ${total - unread.length} of ${total} metric sets. Unavailable from Cloudflare right now: ${unread.join(", ")}.`
        }`}
      </Text>
      {flags.length === 0 ? null : (
        <Alert variant="warning">
          <AlertTitle>Attention needed</AlertTitle>
          <AlertDescription>
            <ul {...stylex.props(styles.flags)}>
              {flags.map((flag) => (
                <li key={flag.key}>
                  {`${flag.words} `}
                  <Link href={`#${flag.part}`}>
                    {flag.part === "speed"
                      ? "View response times"
                      : "View requests and errors"}
                  </Link>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};

// ---- Estimated Cloudflare cost -------------------------------------------------

const Costs = ({ estimate }: { estimate: CostEstimate }) => {
  const priced = estimate.resources
    .filter(({ dollars: each }) => each !== null)
    .toSorted((one, other) => (other.dollars ?? 0) - (one.dollars ?? 0));
  const missing = estimate.resources.flatMap(({ resource, parts }) =>
    parts.flatMap(({ label, dollars: each, missing: unknown }) => {
      if (each === null) {
        return [`${resourceWords[resource]} ${label.toLowerCase()}`];
      }
      return unknown === undefined
        ? []
        : [
            `${resourceWords[resource]} ${label.toLowerCase()} for ${formatList(unknown.map(storeWords))}`,
          ];
    })
  );
  const total = estimate.total === 0 ? 1 : estimate.total;
  return (
    <Section
      description="Estimated USD cost for the selected period at Cloudflare’s list prices, before account-wide monthly allowances. This is not the actual bill, and excludes logs, traces, and connector isolates."
      id="cost"
      title="Estimated Cloudflare cost"
    >
      <Figures
        heads={["Resource", "Cost breakdown", "Estimate (USD)", "Share"]}
        label="Estimated cost by resource"
        words={1}
        rows={priced.map(({ resource, dollars: each, partial, parts }) => ({
          key: resource,
          cells: [
            `${resourceWords[resource]}${partial ? " (partial)" : ""}`,
            // What it is priced on, the costliest first; a part not read is named below.
            <Text as="span" color="muted" key="parts" size="sm">
              {parts
                .filter((part) => part.dollars !== null)
                .toSorted(
                  (one, other) => (other.dollars ?? 0) - (one.dollars ?? 0)
                )
                .map((part) => `${part.label} ${dollars(part.dollars ?? 0)}`)
                .join(" · ")}
            </Text>,
            dollars(each ?? 0),
            <span key="share" {...stylex.props(styles.share)}>
              <Progress
                aria-label={`${resourceWords[resource]} share of estimated cost`}
                value={Math.round(((each ?? 0) / total) * 100)}
              />
              <span>{formatPercent((each ?? 0) / total)}</span>
            </span>,
          ],
        }))}
      />
      {missing.length === 0 ? null : (
        <Text color="muted" size="sm">
          {`Excluded because Cloudflare did not return metrics right now: ${missing.join(", ")}.`}
        </Text>
      )}
    </Section>
  );
};

// ---- Requests and errors -------------------------------------------------------

const Requests = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => {
  const rows = rowsOf(read.workers);
  const total = rows === null ? 0 : sum(rows, (row) => row.requests);
  const failed = (rows ?? []).filter(({ status }) => status !== "success");
  const byStatus = [...Map.groupBy(failed, ({ status }) => status)].map(
    ([status, each]) => ({
      status: statusWords[status] ?? status,
      requests: sum(each, (row) => row.requests),
    })
  );
  const counts =
    rows === null
      ? []
      : seriesOf(read, rows, {
          requests: (row) => row.requests,
          errors: (row) => row.errors,
        });
  // A bucket nothing ran in has no share, never a share of 0.
  const shares = counts.flatMap((row) =>
    Number(row.requests) === 0
      ? []
      : [
          {
            at: String(row.at),
            failed: Number(row.errors) / Number(row.requests),
          },
        ]
  );
  const rates: Record<string, string | number>[] = counts.map(
    (row) =>
      shares.find(({ at }) => at === String(row.at)) ?? { at: String(row.at) }
  );
  const [worst = { at: "", failed: 0 }] = shares.toSorted(
    (one, other) => other.failed - one.failed
  );
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="workers" />}
      description="Traffic and failures across the Core and Connect Workers."
      id="requests"
      title="Requests and errors"
    >
      {rows === null ? <Unread /> : null}
      {rows !== null && total === 0 ? (
        <EmptyPart>{`No requests in ${periodWords[read.period].last}.`}</EmptyPart>
      ) : null}
      {rows !== null && total > 0 ? (
        <>
          <div {...stylex.props(styles.stacked)}>
            <ChartTitle>Requests</ChartTitle>
            <ChartContainer
              aria-label="Requests"
              config={{ requests: { label: "Requests" } }}
              data={counts}
              height={180}
              summary={`${whole(total)} requests.`}
              xKey="at"
              xLabel={bucketHead(read)}
            >
              <ChartGrid />
              <TimeAxis read={read} />
              <ChartYAxis valueFormatter={axisCount} width={44} />
              <Volume dataKey="requests" read={read} />
              <ChartTooltip valueFormatter={whole} />
            </ChartContainer>
            <ChartTitle>Error rate</ChartTitle>
            {worst.failed === 0 ? (
              <EmptyPart>{`No failed requests in ${periodWords[read.period].last}.`}</EmptyPart>
            ) : (
              <ChartContainer
                aria-label="Request error rate"
                config={{ failed: { label: "Failed" } }}
                data={rates}
                height={120}
                summary={`Peak error rate: ${share(worst.failed)} at ${worst.at}.`}
                xKey="at"
                xLabel={bucketHead(read)}
              >
                <ChartGrid />
                <TimeAxis read={read} />
                <ChartYAxis
                  valueFormatter={(value) => share(Number(value))}
                  width={44}
                />
                <ChartLine dataKey="failed" />
                <ChartTooltip
                  valueFormatter={(value) => `${share(value)} failed`}
                />
              </ChartContainer>
            )}
          </div>
          <div {...stylex.props(styles.pair)}>
            {byStatus.length === 0 ? null : (
              <div {...stylex.props(styles.block)}>
                <ChartTitle>Failure reasons</ChartTitle>
                <ChartBarList
                  aria-label="Failed requests by reason"
                  config={{ requests: { label: "Requests" } }}
                  data={byStatus}
                  nameKey="status"
                  summary={`Most common: ${byStatus.toSorted((one, other) => other.requests - one.requests)[0]?.status ?? ""}.`}
                  valueFormatter={shortCount}
                />
              </div>
            )}
            <div {...stylex.props(styles.block)}>
              <ChartTitle>By Worker</ChartTitle>
              <Figures
                heads={[
                  "Worker",
                  "Requests",
                  "Failed",
                  "CPU time",
                  "Subrequests",
                ]}
                label="Requests by Worker"
                rows={workerOrder.flatMap((worker) => {
                  const own = rows.filter((row) => row.worker === worker);
                  const requests = sum(own, (row) => row.requests);
                  const errors = sum(own, (row) => row.errors);
                  return own.length === 0
                    ? []
                    : [
                        {
                          key: worker,
                          cells: [
                            workerWords[worker],
                            shortCount(requests),
                            `${shortCount(errors)} (${share(requests === 0 ? 0 : errors / requests)})`,
                            duration(sum(own, (row) => row.cpuMs)),
                            shortCount(sum(own, (row) => row.subrequests)),
                          ],
                        },
                      ];
                })}
              />
            </div>
          </div>
        </>
      ) : null}
    </Section>
  );
};

// ---- Speed ---------------------------------------------------------------------

/**
 * One measure of time to answer, bucket by bucket: core's in the value
 * colour, connect's beside it as its peer, the same two everywhere; a
 * Worker that ran nothing in a bucket has no value there.
 */
const SpeedChart = ({
  read,
  rows,
  title,
  field,
}: {
  read: MonitoringRead;
  rows: readonly SpeedRow[];
  title: string;
  field: (row: SpeedRow) => number;
}) => {
  const data = read.buckets.map((at) => ({
    at: bucketLabel(read, at),
    ...Object.fromEntries(
      rows.filter((row) => row.at === at).map((row) => [row.worker, field(row)])
    ),
  }));
  return (
    <div {...stylex.props(styles.block)}>
      <ChartTitle>{title}</ChartTitle>
      <ChartContainer
        aria-label={`Response time, ${title}`}
        config={{
          core: { label: workerWords.core },
          connect: { label: workerWords.connect },
        }}
        data={data}
        height={200}
        summary={`Peak: ${duration(Math.max(...rows.map(field)))}.`}
        xKey="at"
        xLabel={bucketHead(read)}
      >
        <ChartGrid />
        <TimeAxis read={read} />
        <ChartYAxis
          valueFormatter={(value) => duration(Number(value))}
          width={56}
        />
        <ChartLine dataKey="core" />
        <ChartLine dataKey="connect" variant="peer" />
        <ChartTooltip valueFormatter={duration} />
        {/* Named at each line's end, in place of a legend. */}
        <ChartLabels />
      </ChartContainer>
    </div>
  );
};

const Speed = ({ read }: { read: MonitoringRead }) => {
  const rows = rowsOf(read.speed);
  const workers = rowsOf(read.workerSpeed) ?? [];
  return (
    <Section
      description="End-to-end Worker response time including wait time. Connect waits on external services it calls."
      id="speed"
      title="Response times"
    >
      {rows === null ? <Unread /> : null}
      {rows !== null && rows.length === 0 ? (
        <EmptyPart>{`No requests recorded in ${periodWords[read.period].last}.`}</EmptyPart>
      ) : null}
      {rows !== null && rows.length > 0 ? (
        <div {...stylex.props(styles.pair)}>
          <SpeedChart
            field={(row) => row.wallP50}
            read={read}
            rows={rows}
            title="Median (p50)"
          />
          <SpeedChart
            field={(row) => row.wallP99}
            read={read}
            rows={rows}
            title="Slowest 1% (p99)"
          />
        </div>
      ) : null}
      {read.workerSpeed.state === "unread" && rows !== null ? <Unread /> : null}
      {workers.length === 0 ? null : (
        <Figures
          heads={["Worker", "Median (p50)", "Slowest 1% (p99)", "Median CPU"]}
          label="Response time and CPU time by Worker"
          rows={workerOrder.flatMap((worker) => {
            const each = workers.find((row) => row.worker === worker);
            return each === undefined
              ? []
              : [
                  {
                    key: worker,
                    cells: [
                      workerWords[worker],
                      duration(each.wallP50),
                      duration(each.wallP99),
                      duration(each.cpuP50),
                    ],
                  },
                ];
          })}
        />
      )}
    </Section>
  );
};

/** A size as a table says it: "Unavailable" when Cloudflare gave none for the period. */
const sizeOf = (bytes: number | undefined): string =>
  bytes === undefined ? "Unavailable" : byteSize(bytes);

// ---- Durable Objects ---------------------------------------------------------

/** Durable Objects figures: requests, active time, rows and current storage. */
const StoreFigures = ({ read }: { read: MonitoringRead }) => {
  const requests = rowsOf(read.objects);
  const use = rowsOf(read.objectUse);
  const storage = rowsOf(read.objectStorage);
  const total = requests === null ? 0 : sum(requests, (row) => row.requests);
  const storedNow =
    storage === null ? null : sum(lastOf(storage, kindKey), (row) => row.bytes);
  return (
    <StatGroup aria-label="Durable Objects summary" columns={4}>
      {requests === null ? (
        notRead("Requests")
      ) : (
        <Stat label="Requests" value={shortCount(total)} />
      )}
      {use === null ? (
        notRead("Active time")
      ) : (
        <Stat
          label="Active time"
          value={duration(sum(use, (row) => row.activeMs))}
        />
      )}
      {use === null ? (
        notRead("Rows read")
      ) : (
        <Stat
          change={`${shortCount(sum(use, (row) => row.rowsWritten))} written`}
          label="Rows read"
          value={shortCount(sum(use, (row) => row.rowsRead))}
        />
      )}
      {storedNow === null ? (
        notRead("Stored")
      ) : (
        <Stat label="Stored" value={byteSize(storedNow)} />
      )}
    </StatGroup>
  );
};

/**
 * Each kind of store, a row each, the longest awake first: its requests,
 * time awake, rows read and written, and what it holds at the end of the
 * period. A figure Cloudflare couldn't give says so in its cell.
 */
const KindFigures = ({ read }: { read: MonitoringRead }) => {
  const requests = rowsOf(read.objects);
  const use = rowsOf(read.objectUse);
  const storage = rowsOf(read.objectStorage);
  const all = [...(requests ?? []), ...(use ?? []), ...(storage ?? [])];
  if (all.length === 0) {
    return null;
  }
  const named = kindNames(all);
  const heldNow = new Map(
    lastOf(storage ?? [], kindKey).map((row) => [kindKey(row), row.bytes])
  );
  const unreadCell = "Unavailable";
  const rows = [...new Set(all.map(kindKey))].map((key) => {
    const own = (use ?? []).filter((row) => kindKey(row) === key);
    const awake = sum(own, (row) => row.activeMs);
    return {
      key,
      awake,
      cells: [
        named.get(key) ?? "Other",
        requests === null
          ? unreadCell
          : shortCount(
              sum(
                requests.filter((row) => kindKey(row) === key),
                (row) => row.requests
              )
            ),
        use === null ? unreadCell : duration(awake),
        use === null ? unreadCell : shortCount(sum(own, (row) => row.rowsRead)),
        use === null
          ? unreadCell
          : shortCount(sum(own, (row) => row.rowsWritten)),
        storage === null ? unreadCell : sizeOf(heldNow.get(key)),
      ],
    };
  });
  return (
    <Figures
      heads={[
        "Class",
        "Requests",
        "Active time",
        "Rows read",
        "Rows written",
        "Stored",
      ]}
      label="Durable Objects by class"
      rows={rows
        .toSorted((one, other) => other.awake - one.awake)
        .map(({ key, cells }) => ({ key, cells }))}
    />
  );
};

const Stores = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => {
  const requests = rowsOf(read.objects);
  const use = rowsOf(read.objectUse);
  const total = requests === null ? 0 : sum(requests, (row) => row.requests);
  const named = kindNames(use ?? []);
  const byKind = [...Map.groupBy(use ?? [], kindKey)].map(([key, each]) => ({
    kind: named.get(key) ?? "Other",
    hours: sum(each, (row) => row.activeMs) / 3_600_000,
  }));
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="objects" />}
      description="Durable Objects backing this organization’s chats, Brain, Apps, and workflows."
      id="stores"
      title="Durable Objects"
    >
      <StoreFigures read={read} />
      <div {...stylex.props(styles.pair)}>
        <div {...stylex.props(styles.block)}>
          <ChartTitle>Requests</ChartTitle>
          {requests === null ? <Unread /> : null}
          {requests !== null && total === 0 ? (
            <EmptyPart>{`No requests in ${periodWords[read.period].last}.`}</EmptyPart>
          ) : null}
          {requests !== null && total > 0 ? (
            <ChartContainer
              aria-label="Durable Object requests"
              config={{ requests: { label: "Requests" } }}
              data={seriesOf(read, requests, {
                requests: (row) => row.requests,
              })}
              height={200}
              summary={`${whole(total)} requests.`}
              xKey="at"
              xLabel={bucketHead(read)}
            >
              <ChartGrid />
              <TimeAxis read={read} />
              <ChartYAxis valueFormatter={axisCount} width={44} />
              <Volume dataKey="requests" read={read} />
              <ChartTooltip valueFormatter={whole} />
            </ChartContainer>
          ) : null}
        </div>
        <div {...stylex.props(styles.block)}>
          <ChartTitle>Active time by class</ChartTitle>
          {use === null ? <Unread /> : null}
          {use !== null && byKind.every(({ hours }) => hours === 0) ? (
            <EmptyPart>No active time recorded.</EmptyPart>
          ) : null}
          {use !== null && byKind.some(({ hours }) => hours > 0) ? (
            <ChartBarList
              aria-label="Active time by Durable Object class"
              config={{ hours: { label: "Active time" } }}
              data={byKind}
              nameKey="kind"
              summary={`Longest active time: ${byKind.toSorted((one, other) => other.hours - one.hours)[0]?.kind ?? ""}.`}
              valueFormatter={(hours) => duration(hours * 3_600_000)}
            />
          ) : null}
        </div>
      </div>
      <KindFigures read={read} />
    </Section>
  );
};

// ---- Databases ------------------------------------------------------------------

const RowsChart = ({
  read,
  rows,
  title,
  field,
}: {
  read: MonitoringRead;
  rows: readonly DatabaseRow[];
  title: string;
  field: (row: DatabaseRow) => number;
}) => {
  const total = sum(rows, field);
  return (
    <div {...stylex.props(styles.block)}>
      <ChartTitle>{title}</ChartTitle>
      {total === 0 ? (
        <EmptyPart>{`None in ${periodWords[read.period].last}.`}</EmptyPart>
      ) : (
        <ChartContainer
          aria-label={title}
          config={{ rows: { label: title } }}
          data={seriesOf(read, rows, { rows: field })}
          height={200}
          summary={`${shortCount(total)} total.`}
          xKey="at"
          xLabel={bucketHead(read)}
        >
          <ChartGrid />
          <TimeAxis read={read} />
          <ChartYAxis valueFormatter={axisCount} width={44} />
          <Volume dataKey="rows" read={read} />
          <ChartTooltip valueFormatter={whole} />
        </ChartContainer>
      )}
    </div>
  );
};

const Databases = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => {
  const rows = rowsOf(read.databases);
  const sizes = rowsOf(read.databaseSize);
  // What it has is what is provisioned, never whether a read came back.
  const names = read.databaseNames;
  const sizeNow = new Map(
    lastOf(sizes ?? [], (row) => row.database).map((row) => [
      row.database,
      row.bytes,
    ])
  );
  const unreadCell = "Unavailable";
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="databases" />}
      description="D1 databases for this organization: query volume, rows read and written, and current size."
      id="databases"
      title="Databases"
    >
      {names.length === 0 ? (
        <EmptyPart>No D1 databases provisioned.</EmptyPart>
      ) : null}
      {names.length === 0 ? null : (
        <Figures
          heads={["Database", "Size", "Queries", "Rows read", "Rows written"]}
          label="D1 databases"
          rows={names
            .map((name) => {
              const own = (rows ?? []).filter((row) => row.database === name);
              return {
                name,
                read: sum(own, (row) => row.rowsRead),
                cells: [
                  storeWords(name),
                  sizeOf(sizes === null ? undefined : sizeNow.get(name)),
                  rows === null
                    ? unreadCell
                    : shortCount(
                        sum(own, (row) => row.readQueries + row.writeQueries)
                      ),
                  rows === null
                    ? unreadCell
                    : shortCount(sum(own, (row) => row.rowsRead)),
                  rows === null
                    ? unreadCell
                    : shortCount(sum(own, (row) => row.rowsWritten)),
                ],
              };
            })
            .toSorted((one, other) => other.read - one.read)
            .map(({ name, cells }) => ({ key: name, cells }))}
        />
      )}
      {names.length > 0 && rows === null ? <Unread /> : null}
      {names.length === 0 || rows === null ? null : (
        <div {...stylex.props(styles.pair)}>
          <RowsChart
            field={(row) => row.rowsRead}
            read={read}
            rows={rows}
            title="Rows read"
          />
          <RowsChart
            field={(row) => row.rowsWritten}
            read={read}
            rows={rows}
            title="Rows written"
          />
        </div>
      )}
    </Section>
  );
};

// ---- Files ----------------------------------------------------------------------

/** An operation row's requests when it is of class `kind`, else none. */
const ofClass = (kind: "a" | "b" | "free") => (row: FileOperationRow) =>
  operationClass(row.action) === kind ? row.requests : 0;

const Files = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => {
  const storage = rowsOf(read.fileStorage);
  const operations = rowsOf(read.fileOperations);
  const total =
    operations === null ? 0 : sum(operations, (row) => row.requests);
  // What it has is what is provisioned, never whether a read came back.
  const stores = read.storeNames;
  const now = new Map(
    lastOf(storage ?? [], (row) => row.store).map((row) => [row.store, row])
  );
  const unreadCell = "Unavailable";
  const opsOf = (store: string, kind: "a" | "b" | "free") =>
    operations === null
      ? unreadCell
      : shortCount(
          sum(
            operations.filter((row) => row.store === store),
            ofClass(kind)
          )
        );
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="files" />}
      description="R2 buckets for this organization: storage used and operation counts."
      id="files"
      title="Files"
    >
      {stores.length === 0 ? (
        <EmptyPart>No R2 buckets provisioned.</EmptyPart>
      ) : null}
      {stores.length === 0 ? null : (
        <Figures
          heads={["Bucket", "Stored", "Files", "Reads", "Writes", "Deletes"]}
          label="R2 buckets"
          rows={stores.map((store) => {
            const held = now.get(store);
            return {
              key: store,
              cells: [
                storeWords(store),
                sizeOf(held?.bytes),
                held === undefined ? unreadCell : shortCount(held.objects),
                opsOf(store, "b"),
                opsOf(store, "a"),
                opsOf(store, "free"),
              ],
            };
          })}
        />
      )}
      {stores.length === 0 ? null : (
        <div {...stylex.props(styles.pair)}>
          <div {...stylex.props(styles.block)}>
            <ChartTitle>Stored</ChartTitle>
            {storage === null ? <Unread /> : null}
            {storage !== null && storage.length === 0 ? (
              <EmptyPart>{`Cloudflare returned no storage metrics for ${periodWords[read.period].last}.`}</EmptyPart>
            ) : null}
            {storage === null || storage.length === 0 ? null : (
              <ChartContainer
                aria-label="R2 bucket storage over time"
                config={{ bytes: { label: "Stored" } }}
                data={read.buckets.map((at) => {
                  const inIt = storage.filter((row) => row.at === at);
                  return {
                    at: bucketLabel(read, at),
                    ...(inIt.length === 0
                      ? {}
                      : { bytes: sum(inIt, (row) => row.bytes) }),
                  };
                })}
                height={200}
                summary={`Currently stored: ${byteSize(sum([...now.values()], (row) => row.bytes))}.`}
                xKey="at"
                xLabel={bucketHead(read)}
              >
                <ChartGrid />
                <TimeAxis read={read} />
                <ChartYAxis
                  valueFormatter={(value) =>
                    Number(value) === 0 ? "0" : byteSize(Number(value))
                  }
                  width={64}
                />
                <ChartLine dataKey="bytes" />
                <ChartTooltip valueFormatter={byteSize} />
              </ChartContainer>
            )}
          </div>
          <div {...stylex.props(styles.block)}>
            <ChartTitle>Operations</ChartTitle>
            {operations === null ? <Unread /> : null}
            {operations !== null && total === 0 ? (
              <EmptyPart>{`No operations in ${periodWords[read.period].last}.`}</EmptyPart>
            ) : null}
            {operations !== null && total > 0 ? (
              <ChartContainer
                aria-label="R2 bucket operations"
                config={{ operations: { label: "Operations" } }}
                data={seriesOf(read, operations, {
                  operations: (row) => row.requests,
                })}
                height={200}
                summary={`${whole(total)} operations.`}
                xKey="at"
                xLabel={bucketHead(read)}
              >
                <ChartGrid />
                <TimeAxis read={read} />
                <ChartYAxis valueFormatter={axisCount} width={44} />
                <Volume dataKey="operations" read={read} />
                <ChartTooltip valueFormatter={whole} />
              </ChartContainer>
            ) : null}
          </div>
        </div>
      )}
    </Section>
  );
};

// ---- The page ---------------------------------------------------------------------

/** The period's choice, each its own address. */
export const PeriodChoice = ({
  period,
  onChange,
}: {
  period: MonitoringPeriod;
  onChange: (period: MonitoringPeriod) => void;
}) => (
  <ToggleGroup
    aria-label="Period"
    onValueChange={(next) => {
      // A press on the pressed one keeps it: one is always shown.
      const [picked] = next;
      if (picked === "day" || picked === "week" || picked === "month") {
        onChange(picked);
      }
    }}
    size="sm"
    value={[period]}
  >
    {(["day", "week", "month"] as const).map((each) => (
      <ToggleGroupItem key={each} value={each}>
        {periodWords[each].choice}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

/** The line over the page: what the figures are. */
export const monitoringNote =
  "Cloudflare analytics for this organization’s Workers, Durable Objects, databases, and files. Sampled estimates in UTC, delayed by a few minutes.";

/** An organization's Monitoring, once read: null for one with nothing deployed. */
export const Monitoring = ({ read }: { read: MonitoringRead | null }) => {
  if (read === null) {
    return (
      <EmptyPart>
        This organization has not been deployed yet, so there are no metrics to
        show.
      </EmptyPart>
    );
  }
  const estimate = costOf(read);
  return (
    <div {...stylex.props(styles.page)}>
      <ReadNote read={read} />
      <Summary estimate={estimate} read={read} />
      <Costs estimate={estimate} />
      <Requests estimate={estimate} read={read} />
      <Speed read={read} />
      <Stores estimate={estimate} read={read} />
      <Databases estimate={estimate} read={read} />
      <Files estimate={estimate} read={read} />
    </div>
  );
};

/** The top of the page: what the figures are, and the period's choice. */
export const MonitoringTop = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.top)}>
    <Text color="muted" size="sm">
      {monitoringNote}
    </Text>
    {children}
  </div>
);
