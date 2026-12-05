/**
 * An organization's Monitoring: how its own Grasp runs on Cloudflare, read
 * from Cloudflare's own analytics over the last 24 hours, 7 days or 30
 * days (the deployer's src/clients/monitoring.ts). Composed as the
 * product composes a page, to answer at a glance whether it is healthy,
 * what it uses, what is growing and what goes wrong: four figures, each
 * with its trend and its change against the period before; what it costs
 * and which part costs it; then a part each for its requests and errors,
 * how fast it answers, its stores (Durable Objects), its databases and
 * its files, each its figures in a small table and one or two charts.
 *
 * Each part stands on what it reads: one Cloudflare couldn't answer says
 * so in its place, and never shows a zero that reads as no use. A count of
 * zero is one Cloudflare answered.
 *
 * Damsko's charts draw a series in its value colour and tell a second
 * apart by colour and dash at once, a comparison quieter and dashed, never
 * a second hue. So no chart here asks a reader to tell two hues apart:
 * each draws one thing over time (requests, the share that failed), or
 * one Worker's median beside its slowest 1%, the slowest drawn as that
 * comparison; what splits a total (by Worker, database, bucket or kind)
 * stands in a table or a bar list, with its numbers.
 */
import type {
  DatabaseRow,
  FileOperationRow,
  MonitoredWorker,
  MonitoringPeriod,
  MonitoringRead,
  Sampled,
  SpeedRow,
} from "@grasp-os/shared/deployer/monitoring";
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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import { Progress } from "@grasp-os/ui/components/progress";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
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
  operationClass,
  usageCostByBucket,
} from "./cloudflare-prices.ts";
import type { CostEstimate, Resource } from "./cloudflare-prices.ts";
import {
  byteSize,
  computeTime,
  dollars,
  duration,
  formatPercent,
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
    before: "the 24 hours before",
  },
  week: {
    choice: "7 days",
    last: "the last 7 days",
    before: "the 7 days before",
  },
  month: {
    choice: "30 days",
    last: "the last 30 days",
    before: "the 30 days before",
  },
};

/** How Cloudflare says a request ended, in words. */
const statusWords: Readonly<Record<string, string>> = {
  success: "Worked",
  scriptThrewException: "Threw an error",
  exceededCpu: "Ran out of CPU time",
  exceededMemory: "Ran out of memory",
  exceededResources: "Went over a limit",
  canceled: "Cancelled",
  clientDisconnected: "Caller went away",
  responseStreamDisconnected: "Answer cut off",
  loadShed: "Turned away by Cloudflare",
  internal: "Cloudflare’s own error",
  scriptNotFound: "Worker not found",
};

const workerWords: Readonly<Record<MonitoredWorker, string>> = {
  core: "Core",
  connect: "Connect",
};

const workerOrder: readonly MonitoredWorker[] = ["core", "connect"];

const resourceWords: Readonly<Record<Resource, string>> = {
  workers: "Workers",
  objects: "Stores",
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

/** A database's or a bucket's name in the release, in words: `grasp-os-audit-archive` as "Audit archive". */
const storeWords = (name: string): string => {
  const words = name.replace(/^grasp-os-/u, "").replaceAll("-", " ");
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
};

const hourOnly = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const dayAndHour = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const dayOnly = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** A bucket's start as its chart says it, in UTC: "13:00", "Fri 13:00", "5 Dec". */
const bucketLabel = (read: MonitoringRead, at: string): string => {
  if (read.bucket === "day") {
    return dayOnly.format(new Date(`${at}T00:00:00Z`));
  }
  return (read.period === "day" ? hourOnly : dayAndHour).format(new Date(at));
};

/** The bucket a chart's table names its rows by. */
const bucketHead = (read: MonitoringRead) =>
  read.bucket === "hour" ? "Hour (UTC)" : "Day";

/** The rows of a dataset read, or null. */
const rowsOf = <Row,>(sampled: Sampled<Row[]>): Row[] | null =>
  sampled.state === "read" ? sampled.value : null;

const sum = <Row,>(rows: readonly Row[], field: (row: Row) => number) =>
  rows.reduce((total, row) => total + field(row), 0);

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

/** What each thing (`of`) holds at the end, from rows of what each held bucket by bucket. */
const lastOf = <Row extends { at: string }>(
  rows: readonly Row[],
  of: (row: Row) => string
): Row[] => {
  const last = new Map<string, Row>();
  for (const row of rows.toSorted((one, other) =>
    one.at.localeCompare(other.at)
  )) {
    last.set(of(row), row);
  }
  return [...last.values()];
};

/** A count up a chart's side, as everywhere on the page: "1.2K", "40M". */
const axisCount = (value: string | number): string => shortCount(Number(value));

/** A share, as a rate is read: "0.3%" below 10%, "12%" above. */
const share = (value: number): string =>
  value > 0 && value < 0.1
    ? `${(value * 100).toFixed(1)}%`
    : formatPercent(value);

/** A quiet line in a part: nothing there, or nothing read. */
const Quiet = ({ children }: { children: ReactNode }) => (
  <Empty align="start" size="sm">
    <EmptyHeader>
      <EmptyDescription>{children}</EmptyDescription>
    </EmptyHeader>
  </Empty>
);

/** A part that couldn't be read now, in a line. */
const Unread = () => (
  <Quiet>
    Cloudflare couldn’t give these figures now. Reload to try again.
  </Quiet>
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
      {`Estimate ${dollars(cost.dollars)}${cost.partial ? ", in part" : ""}`}
    </Text>
  );
};

/** One titled part of the page: its title, one short line, and what it holds. */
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
  <Part aria-labelledby={id}>
    <SectionHeader
      actions={actions}
      description={description}
      id={id}
      size="sm"
      title={title}
      variant="group"
    />
    <div {...stylex.props(styles.part)}>{children}</div>
  </Part>
);

/** A small table of figures: a head over each column, a row a thing, numbers at the end. */
const Figures = ({
  label,
  heads,
  rows,
}: {
  label: string;
  heads: readonly string[];
  rows: readonly { key: string; cells: readonly ReactNode[] }[];
}) => (
  <Table aria-label={label}>
    <TableHeader>
      <TableRow>
        {heads.map((head, index) => (
          <TableHead align={index === 0 ? "start" : "end"} key={head}>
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
              align={index === 0 ? "start" : "end"}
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
const Volume = ({
  read,
  dataKey,
}: {
  read: MonitoringRead;
  dataKey: string;
}) =>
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
    return `none ${against}`;
  }
  // Said as it is shown: two figures that read alike are the same.
  if (format(now) === format(before)) {
    return `the same as ${against}`;
  }
  return `${now > before ? "up" : "down"} from ${format(before)} ${against}`;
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
  <Stat key={label} label={label} value="Not read" />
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
          ? `${periodWords[read.period].before} not read`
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
    return notRead("Failed");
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
          label={`Share that failed over ${periodWords[read.period].last}`}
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
          ? `${shortCount(counts.errors)} of ${shortCount(counts.requests)}`
          : changeWords(counts.rate, before, read.period, share)
      }
      label="Failed"
      value={counts.errors === 0 ? "None" : share(counts.rate)}
      variant={flagged ? "warning" : "default"}
    />
  );
};

const SpeedFigure = ({ read }: { read: MonitoringRead }) => {
  if (read.workerSpeed.state === "unread") {
    return notRead("Time to answer");
  }
  const median = read.workerSpeed.value.find(
    ({ worker }) => worker === "core"
  )?.wallP50;
  if (median === undefined) {
    return (
      <Stat change="No requests to time" label="Time to answer" value="None" />
    );
  }
  const before =
    read.previous.state === "read" ? read.previous.value.coreWallP50 : null;
  const core = (rowsOf(read.speed) ?? []).filter(
    ({ worker }) => worker === "core"
  );
  return (
    <Stat
      chart={
        <Sparkline
          label={`Core’s median time to answer over ${periodWords[read.period].last}`}
          summary={`Median ${duration(median)}`}
          values={read.buckets.map(
            (at) => core.find((row) => row.at === at)?.wallP50 ?? 0
          )}
        />
      }
      change={
        before === null
          ? "median, core"
          : changeWords(median, before, read.period, duration)
      }
      label="Time to answer"
      value={duration(median)}
      variant={before !== null && worse(median, before) ? "warning" : "default"}
    />
  );
};

/** The four figures: requests, the share that failed, core's time to answer, and the estimate. */
const Summary = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => (
  <StatGroup aria-label="How it runs, in short" columns={4}>
    <RequestsFigure read={read} />
    <FailedFigure read={read} />
    <SpeedFigure read={read} />
    <Stat
      chart={
        // Only while what it used could be read: the trend of the rest is flat.
        read.workers.state === "read" ? (
          <Sparkline
            label={`Estimated cost of what it used over ${periodWords[read.period].last}`}
            summary={dollars(estimate.total)}
            values={usageCostByBucket(read)}
          />
        ) : undefined
      }
      change={`${read.period === "month" ? periodWords.month.last : `about ${dollars(estimate.perMonth)} a month`}${estimate.partial ? ", in part" : ""}`}
      label="Estimated cost"
      value={dollars(estimate.total)}
    />
  </StatGroup>
);

// ---- What it costs -------------------------------------------------------------

const Costs = ({ estimate }: { estimate: CostEstimate }) => {
  const priced = estimate.resources
    .filter(({ dollars: each }) => each !== null)
    .toSorted((one, other) => (other.dollars ?? 0) - (one.dollars ?? 0));
  const missing = estimate.resources.flatMap(({ resource, parts }) =>
    parts
      .filter(({ dollars: each }) => each === null)
      .map(({ label }) => `${resourceWords[resource]}: ${label.toLowerCase()}`)
  );
  const total = estimate.total === 0 ? 1 : estimate.total;
  return (
    <Section
      description="Its use at Cloudflare’s list prices, before the account’s monthly allowances: more than the bill, never less."
      id="cost"
      title="What it costs"
    >
      <Figures
        heads={["Resource", "Estimate", "Share"]}
        label="Estimated cost by resource"
        rows={priced.map(({ resource, dollars: each, partial }) => ({
          key: resource,
          cells: [
            `${resourceWords[resource]}${partial ? " (in part)" : ""}`,
            dollars(each ?? 0),
            <span key="share" {...stylex.props(styles.share)}>
              <Progress
                aria-label={`${resourceWords[resource]}: its share of the estimate`}
                value={Math.round(((each ?? 0) / total) * 100)}
              />
              <span>{formatPercent((each ?? 0) / total)}</span>
            </span>,
          ],
        }))}
      />
      {missing.length === 0 ? null : (
        <Text color="muted" size="sm">
          {`Not included, as Cloudflare couldn’t give it now: ${missing.join("; ")}.`}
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
  const rates = counts.map((row) => ({
    at: String(row.at),
    failed:
      Number(row.requests) === 0
        ? 0
        : Number(row.errors) / Number(row.requests),
  }));
  const [worst = { at: "", failed: 0 }] = rates.toSorted(
    (one, other) => other.failed - one.failed
  );
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="workers" />}
      description="What its two Workers ran, and what failed."
      id="requests"
      title="Requests and errors"
    >
      {rows === null ? <Unread /> : null}
      {rows !== null && total === 0 ? (
        <Quiet>{`No requests in ${periodWords[read.period].last}.`}</Quiet>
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
              <ChartXAxis />
              <ChartYAxis valueFormatter={axisCount} width={44} />
              <Volume dataKey="requests" read={read} />
              <ChartTooltip valueFormatter={whole} />
            </ChartContainer>
            <ChartTitle>Share that failed</ChartTitle>
            {worst.failed === 0 ? (
              <Quiet>{`None failed in ${periodWords[read.period].last}.`}</Quiet>
            ) : (
              <ChartContainer
                aria-label="Share of requests that failed"
                config={{ failed: { label: "Failed" } }}
                data={rates}
                height={120}
                summary={
                  worst.failed === 0
                    ? "None failed."
                    : `At most ${share(worst.failed)}, at ${worst.at}.`
                }
                xKey="at"
                xLabel={bucketHead(read)}
              >
                <ChartGrid />
                <ChartXAxis />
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
            <div {...stylex.props(styles.block)}>
              <ChartTitle>Why requests failed</ChartTitle>
              {byStatus.length === 0 ? (
                <Quiet>None failed.</Quiet>
              ) : (
                <ChartBarList
                  aria-label="Failed requests by why"
                  config={{ requests: { label: "Requests" } }}
                  data={byStatus}
                  nameKey="status"
                  summary={`${byStatus.toSorted((one, other) => other.requests - one.requests)[0]?.status ?? ""} is the most common.`}
                  valueFormatter={shortCount}
                />
              )}
            </div>
            <div {...stylex.props(styles.block)}>
              <ChartTitle>By Worker</ChartTitle>
              <Figures
                heads={["Worker", "Requests", "Failed", "Calls out"]}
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
 * colour, connect's beside it as the quieter dashed line, the same two
 * everywhere; none where neither ran anything.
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
  const data = read.buckets.flatMap((at) => {
    const inIt = rows.filter((row) => row.at === at);
    return inIt.length === 0
      ? []
      : [
          {
            at: bucketLabel(read, at),
            ...Object.fromEntries(inIt.map((row) => [row.worker, field(row)])),
          },
        ];
  });
  return (
    <div {...stylex.props(styles.block)}>
      <ChartTitle>{title}</ChartTitle>
      <ChartContainer
        aria-label={`Time to answer, ${title.toLowerCase()}`}
        config={{
          core: { label: workerWords.core },
          connect: { label: workerWords.connect },
        }}
        data={data}
        height={200}
        summary={`Up to ${duration(Math.max(...rows.map(field)))}.`}
        xKey="at"
        xLabel={bucketHead(read)}
      >
        <ChartGrid />
        <ChartXAxis />
        <ChartYAxis
          valueFormatter={(value) => duration(Number(value))}
          width={56}
        />
        <ChartLine dataKey="core" />
        <ChartLine dataKey="connect" variant="muted" />
        <ChartTooltip valueFormatter={duration} />
        {/* Named at each line's end: the legend's swatch can't show the quieter dashed line. */}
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
      description="Time to answer, waits included: connect waits on the services it calls."
      id="speed"
      title="How fast it answers"
    >
      {rows === null ? <Unread /> : null}
      {rows !== null && rows.length === 0 ? (
        <Quiet>{`No requests to time in ${periodWords[read.period].last}.`}</Quiet>
      ) : null}
      {rows !== null && rows.length > 0 ? (
        <div {...stylex.props(styles.pair)}>
          <SpeedChart
            field={(row) => row.wallP50}
            read={read}
            rows={rows}
            title="Median"
          />
          <SpeedChart
            field={(row) => row.wallP99}
            read={read}
            rows={rows}
            title="Slowest 1%"
          />
        </div>
      ) : null}
      {workers.length === 0 ? null : (
        <Figures
          heads={["Worker", "Median", "Slowest 1%", "CPU, median"]}
          label="Time to answer and CPU time by Worker"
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

// ---- Stores (Durable Objects) ------------------------------------------------

const Stores = ({
  read,
  estimate,
}: {
  read: MonitoringRead;
  estimate: CostEstimate;
}) => {
  const requests = rowsOf(read.objects);
  const use = rowsOf(read.objectUse);
  const storage = rowsOf(read.objectStorage);
  const total = requests === null ? 0 : sum(requests, (row) => row.requests);
  const byKind = [...Map.groupBy(use ?? [], ({ kind }) => kind)].map(
    ([kind, each]) => ({
      kind: kindWords(kind),
      hours: sum(each, (row) => row.activeMs) / 3_600_000,
    })
  );
  const storedNow =
    storage === null
      ? null
      : sum(
          lastOf(storage, (row) => row.kind),
          (row) => row.bytes
        );
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="objects" />}
      description="The Durable Objects behind its chats, Brain, Apps and workflows."
      id="stores"
      title="Chats, Brain and other stores"
    >
      <StatGroup aria-label="Its stores, in short" columns={4}>
        {requests === null ? (
          notRead("Requests")
        ) : (
          <Stat label="Requests" value={shortCount(total)} />
        )}
        {use === null ? (
          notRead("Time awake")
        ) : (
          <Stat
            label="Time awake"
            value={computeTime(sum(use, (row) => row.activeMs))}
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
          notRead("Stored now")
        ) : (
          <Stat label="Stored now" value={byteSize(storedNow)} />
        )}
      </StatGroup>
      <div {...stylex.props(styles.pair)}>
        <div {...stylex.props(styles.block)}>
          <ChartTitle>Requests</ChartTitle>
          {requests === null ? <Unread /> : null}
          {requests !== null && total === 0 ? (
            <Quiet>{`None in ${periodWords[read.period].last}.`}</Quiet>
          ) : null}
          {requests !== null && total > 0 ? (
            <ChartContainer
              aria-label="Requests to its stores"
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
              <ChartXAxis />
              <ChartYAxis valueFormatter={axisCount} width={44} />
              <Volume dataKey="requests" read={read} />
              <ChartTooltip valueFormatter={whole} />
            </ChartContainer>
          ) : null}
        </div>
        <div {...stylex.props(styles.block)}>
          <ChartTitle>Time awake, by kind</ChartTitle>
          {use === null ? <Unread /> : null}
          {use !== null && byKind.every(({ hours }) => hours === 0) ? (
            <Quiet>None stayed awake.</Quiet>
          ) : null}
          {use !== null && byKind.some(({ hours }) => hours > 0) ? (
            <ChartBarList
              aria-label="Time awake by kind"
              config={{ hours: { label: "Time awake" } }}
              data={byKind}
              nameKey="kind"
              summary={`${byKind.toSorted((one, other) => other.hours - one.hours)[0]?.kind ?? ""} stays awake the longest.`}
              valueFormatter={(hours) => computeTime(hours * 3_600_000)}
            />
          ) : null}
        </div>
      </div>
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
        <Quiet>{`None in ${periodWords[read.period].last}.`}</Quiet>
      ) : (
        <ChartContainer
          aria-label={title}
          config={{ rows: { label: title } }}
          data={seriesOf(read, rows, { rows: field })}
          height={200}
          summary={`${shortCount(total)} in all.`}
          xKey="at"
          xLabel={bucketHead(read)}
        >
          <ChartGrid />
          <ChartXAxis />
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
  const names = [
    ...new Set([
      ...(rows ?? []).map(({ database }) => database),
      ...(sizes ?? []).map(({ database }) => database),
    ]),
  ];
  const sizeNow = new Map(
    lastOf(sizes ?? [], (row) => row.database).map((row) => [
      row.database,
      row.bytes,
    ])
  );
  const unreadCell = "Not read";
  return (
    <Section
      actions={<PartCost estimate={estimate} resource="databases" />}
      description="Its D1 databases: the rows its queries read and wrote, and their size."
      id="databases"
      title="Databases"
    >
      {names.length === 0 && rows !== null && sizes !== null ? (
        <Quiet>It has no database.</Quiet>
      ) : null}
      {names.length === 0 ? null : (
        <Figures
          heads={["Database", "Size", "Queries", "Read", "Written"]}
          label="Its databases"
          rows={names
            .map((name) => {
              const own = (rows ?? []).filter((row) => row.database === name);
              return {
                name,
                read: sum(own, (row) => row.rowsRead),
                cells: [
                  storeWords(name),
                  sizes === null
                    ? unreadCell
                    : byteSize(sizeNow.get(name) ?? 0),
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
      {rows === null ? (
        <Unread />
      ) : (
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
  const stores = [
    ...new Set([
      ...(storage ?? []).map(({ store }) => store),
      ...(operations ?? []).map(({ store }) => store),
    ]),
  ];
  const now = new Map(
    lastOf(storage ?? [], (row) => row.store).map((row) => [row.store, row])
  );
  const unreadCell = "Not read";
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
      description="Its R2 buckets: what they hold, and how often they are used."
      id="files"
      title="Files"
    >
      {stores.length === 0 && storage !== null && operations !== null ? (
        <Quiet>It has no bucket.</Quiet>
      ) : null}
      {stores.length === 0 ? null : (
        <Figures
          heads={["Bucket", "Stored", "Files", "Reads", "Writes", "Deletes"]}
          label="Its buckets"
          rows={stores.map((store) => {
            const held = now.get(store);
            return {
              key: store,
              cells: [
                storeWords(store),
                storage === null ? unreadCell : byteSize(held?.bytes ?? 0),
                storage === null ? unreadCell : shortCount(held?.objects ?? 0),
                opsOf(store, "b"),
                opsOf(store, "a"),
                opsOf(store, "free"),
              ],
            };
          })}
        />
      )}
      <div {...stylex.props(styles.pair)}>
        <div {...stylex.props(styles.block)}>
          <ChartTitle>Stored</ChartTitle>
          {storage === null ? (
            <Unread />
          ) : (
            <ChartContainer
              aria-label="What its buckets hold"
              config={{ bytes: { label: "Stored" } }}
              data={read.buckets.flatMap((at) => {
                const inIt = storage.filter((row) => row.at === at);
                return inIt.length === 0
                  ? []
                  : [
                      {
                        at: bucketLabel(read, at),
                        bytes: sum(inIt, (row) => row.bytes),
                      },
                    ];
              })}
              height={200}
              summary={`${byteSize(sum([...now.values()], (row) => row.bytes))} now.`}
              xKey="at"
              xLabel={bucketHead(read)}
            >
              <ChartGrid />
              <ChartXAxis />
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
            <Quiet>{`None in ${periodWords[read.period].last}.`}</Quiet>
          ) : null}
          {operations !== null && total > 0 ? (
            <ChartContainer
              aria-label="Operations on its buckets"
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
              <ChartXAxis />
              <ChartYAxis valueFormatter={axisCount} width={44} />
              <Volume dataKey="operations" read={read} />
              <ChartTooltip valueFormatter={whole} />
            </ChartContainer>
          ) : null}
        </div>
      </div>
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
  "Cloudflare’s own figures for its Workers, Durable Objects, databases and files: estimates from samples, a few minutes behind, in UTC.";

/** An organization's Monitoring, once read: null for one with nothing deployed. */
export const Monitoring = ({ read }: { read: MonitoringRead | null }) => {
  if (read === null) {
    return (
      <Quiet>
        Nothing of it is deployed yet, so there is nothing to measure.
      </Quiet>
    );
  }
  const estimate = costOf(read);
  return (
    <div {...stylex.props(styles.page)}>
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
