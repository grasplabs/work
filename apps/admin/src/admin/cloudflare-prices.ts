/**
 * Cloudflare's list prices for what an organization's own Grasp uses, in
 * US dollars as Cloudflare bills, and what an organization's Monitoring
 * read (@grasp-os/shared/deployer/monitoring) comes to at them: the one
 * place both live.
 *
 * Prices read on 5 December 2026 from:
 * - Workers for Platforms (the scripts in a dispatch namespace):
 *   developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/platform/pricing/
 *   (page modified 3 Dec 2026): $0.30 per million requests, $0.02 per
 *   million CPU milliseconds, $0.02 per script a month; its $25 a month
 *   is the account's and belongs to no organization.
 * - Durable Objects and D1: developers.cloudflare.com/workers/platform/pricing/
 *   (modified 3 Dec 2026). Durable Objects: $0.15 per million requests,
 *   $12.50 per million GB-seconds, SQLite storage $0.001 per million rows
 *   read, $1.00 per million rows written, $0.20 per GB-month stored. D1:
 *   $0.001 per million rows read, $1.00 per million rows written, $0.75
 *   per GB-month stored.
 * - R2 Standard storage: developers.cloudflare.com/r2/pricing/ (modified
 *   30 Oct 2026): $0.015 per GB-month, $4.50 per million Class A
 *   operations, $0.36 per million Class B, deletes free.
 * - No fee per database or bucket: both pages include the first 100,000
 *   per account, then $0.10 each a month, and no organization comes near.
 *
 * What it is: its use at those list prices, before each product's monthly
 * allowance (10 million Worker requests, 25 billion rows read, …), which
 * is the account's, shared by every organization. Not the bill: it leaves
 * out logs and traces, the isolates connect loads for connectors, what
 * Cloudflare rounds up, and storage as Cloudflare averages it (the daily
 * peaks over the month); this prices what was held at the end of the
 * period, for the share of a month the period is. A GB is 10^9 bytes.
 */
import { periodDays } from "@grasp-os/shared/deployer/monitoring";
import type {
  MonitoringRead,
  Sampled,
} from "@grasp-os/shared/deployer/monitoring";

const million = 1_000_000;
const gigabyte = 1_000_000_000;
const monthDays = 30;

/** The list prices, each per its unit. */
export const prices = {
  workers: { requests: 0.3, cpuMs: 0.02, scriptMonth: 0.02 },
  objects: {
    requests: 0.15,
    gbSeconds: 12.5,
    rowsRead: 0.001,
    rowsWritten: 1,
    storedGbMonth: 0.2,
  },
  databases: {
    rowsRead: 0.001,
    rowsWritten: 1,
    storedGbMonth: 0.75,
  },
  files: { storedGbMonth: 0.015, classA: 4.5, classB: 0.36 },
} as const;

/** R2's Class A operations: writes and lists. */
const classA: ReadonlySet<string> = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);

/** R2's Class B operations: reads. */
const classB: ReadonlySet<string> = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);

/** R2's free operations. */
const free: ReadonlySet<string> = new Set([
  "DeleteObject",
  "DeleteBucket",
  "AbortMultipartUpload",
]);

/** How R2 bills an operation; one its lists don't name is taken as Class A, the dearer, so an estimate never falls short. */
export const operationClass = (action: string): "a" | "b" | "free" => {
  if (free.has(action)) {
    return "free";
  }
  return classB.has(action) && !classA.has(action) ? "b" : "a";
};

/** A part of a resource's cost; null when what it is priced on couldn't be read. */
export interface CostPart {
  label: string;
  dollars: number | null;
  /** What it has that the read gave no figure for: left out of `dollars`, never priced as nothing. */
  missing?: string[];
}

/** The resources an organization pays for, as the page names them. */
export type Resource = "workers" | "objects" | "databases" | "files";

/** One resource's estimate: its parts, and their sum over those read. */
export interface ResourceCost {
  resource: Resource;
  parts: CostPart[];
  /** The parts read, summed; null when none was. */
  dollars: number | null;
  /** Some part, or something in it, couldn't be read: `dollars` leaves it out. */
  partial: boolean;
}

/** The period's estimate: each resource's, their total over what was read, and that total at a month's pace. */
export interface CostEstimate {
  resources: ResourceCost[];
  total: number;
  perMonth: number;
  /** Some part couldn't be read: the total leaves it out. */
  partial: boolean;
}

/** The rows of a dataset read, or null: one copy, the page's too. */
export const rowsOf = <Row>(sampled: Sampled<Row[]>): Row[] | null =>
  sampled.state === "read" ? sampled.value : null;

/** `rows`' `field` summed. */
export const sum = <Row>(
  rows: readonly Row[],
  field: (row: Row) => number
): number => rows.reduce((total, row) => total + field(row), 0);

/** `rows`' `field` summed, or null when they weren't read. */
const sumOf = <Row>(
  rows: readonly Row[] | null,
  field: (row: Row) => number
): number | null => (rows === null ? null : sum(rows, field));

/** Each thing's (`of`) last row, from rows of what each held bucket by bucket. */
export const lastOf = <Row extends { at: string }>(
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

/** A Durable Object kind's key: two Workers may each have a class of one name. */
export const kindKey = ({ worker, kind }: { worker: string; kind: string }) =>
  `${worker}:${kind}`;

/** What `rows` hold at the end of the period, each thing's last value summed; null when they weren't read. */
const heldAtEnd = <Row extends { at: string }>(
  rows: readonly Row[] | null,
  of: (row: Row) => string,
  bytes: (row: Row) => number
): number | null => (rows === null ? null : sum(lastOf(rows, of), bytes));

/** `count` units at `price` per million; null for one not read. */
const perMillion = (count: number | null, price: number): number | null =>
  count === null ? null : (count / million) * price;

/** What storing `bytes` for `days` costs at `price` per GB-month; null for unread. */
const stored = (
  bytes: number | null,
  price: number,
  days: number
): number | null =>
  bytes === null ? null : (bytes / gigabyte) * price * (days / monthDays);

/**
 * What storing each of `provisioned` costs at `price` per GB-month for
 * `days`, from its last row in `rows`: one with no row is unknown, not
 * free, so it is left out and named as missing; none at all, or `rows`
 * not read, is a part not read.
 */
const storedOf = <Row extends { at: string }>(
  label: string,
  rows: readonly Row[] | null,
  of: (row: Row) => string,
  bytes: (row: Row) => number,
  provisioned: readonly string[],
  price: number,
  days: number
): CostPart => {
  if (rows === null) {
    return { label, dollars: null };
  }
  const last = lastOf(rows, of);
  const held = new Set(last.map(of));
  const missing = provisioned.filter((name) => !held.has(name));
  return provisioned.length > 0 && missing.length === provisioned.length
    ? { label, dollars: null }
    : {
        label,
        dollars: stored(sum(last, bytes), price, days),
        ...(missing.length === 0 ? {} : { missing }),
      };
};

/** `parts` as a resource's cost. */
const resourceOf = (resource: Resource, parts: CostPart[]): ResourceCost => {
  const read = parts.flatMap(({ dollars }) =>
    dollars === null ? [] : [dollars]
  );
  return {
    resource,
    parts,
    dollars: read.length === 0 ? null : sum(read, (each) => each),
    partial:
      read.length < parts.length ||
      parts.some(({ missing }) => missing !== undefined),
  };
};

/** What `read`'s use comes to at Cloudflare's list prices, resource by resource. */
export const costOf = (read: MonitoringRead): CostEstimate => {
  const days = periodDays[read.period];
  const workers = rowsOf(read.workers);
  const objects = rowsOf(read.objects);
  const objectUse = rowsOf(read.objectUse);
  const databases = rowsOf(read.databases);
  const operations = rowsOf(read.fileOperations);
  const operationsOf = (kind: "a" | "b") =>
    sumOf(operations, (row) =>
      operationClass(row.action) === kind ? row.requests : 0
    );
  const resources = [
    resourceOf("workers", [
      {
        label: "Requests",
        dollars: perMillion(
          sumOf(workers, (row) => row.requests),
          prices.workers.requests
        ),
      },
      {
        label: "CPU time",
        dollars: perMillion(
          sumOf(workers, (row) => row.cpuMs),
          prices.workers.cpuMs
        ),
      },
      {
        label: "Scripts",
        dollars: read.scripts * prices.workers.scriptMonth * (days / monthDays),
      },
    ]),
    resourceOf("objects", [
      {
        label: "Requests",
        dollars: perMillion(
          sumOf(objects, (row) => row.requests),
          prices.objects.requests
        ),
      },
      {
        label: "Time awake",
        dollars: perMillion(
          sumOf(objectUse, (row) => row.gbSeconds),
          prices.objects.gbSeconds
        ),
      },
      {
        label: "Rows read",
        dollars: perMillion(
          sumOf(objectUse, (row) => row.rowsRead),
          prices.objects.rowsRead
        ),
      },
      {
        label: "Rows written",
        dollars: perMillion(
          sumOf(objectUse, (row) => row.rowsWritten),
          prices.objects.rowsWritten
        ),
      },
      {
        label: "Storage",
        dollars: stored(
          heldAtEnd(rowsOf(read.objectStorage), kindKey, (row) => row.bytes),
          prices.objects.storedGbMonth,
          days
        ),
      },
    ]),
    resourceOf("databases", [
      {
        label: "Rows read",
        dollars: perMillion(
          sumOf(databases, (row) => row.rowsRead),
          prices.databases.rowsRead
        ),
      },
      {
        label: "Rows written",
        dollars: perMillion(
          sumOf(databases, (row) => row.rowsWritten),
          prices.databases.rowsWritten
        ),
      },
      storedOf(
        "Storage",
        rowsOf(read.databaseSize),
        (row) => row.database,
        (row) => row.bytes,
        read.databaseNames,
        prices.databases.storedGbMonth,
        days
      ),
    ]),
    resourceOf("files", [
      storedOf(
        "Storage",
        rowsOf(read.fileStorage),
        (row) => row.store,
        (row) => row.bytes,
        read.storeNames,
        prices.files.storedGbMonth,
        days
      ),
      {
        label: "Writes and lists",
        dollars: perMillion(operationsOf("a"), prices.files.classA),
      },
      {
        label: "Reads",
        dollars: perMillion(operationsOf("b"), prices.files.classB),
      },
    ]),
  ];
  const total = sum(resources, ({ dollars }) => dollars ?? 0);
  return {
    resources,
    total,
    perMonth: total * (monthDays / days),
    partial: resources.some(({ partial }) => partial),
  };
};

/**
 * What each bucket's use comes to at list price, bucket by bucket: what
 * is priced by use alone (requests, CPU time, time awake, rows,
 * operations), not storage or the monthly charges, which don't move with
 * the hour: the cost's trend, for a sparkline. A dataset not read adds
 * nothing to it.
 */
export const usageCostByBucket = (read: MonitoringRead): number[] => {
  const priced = new Map(read.buckets.map((at) => [at, 0]));
  const add = (at: string, dollars: number) => {
    const sofar = priced.get(at);
    if (sofar !== undefined) {
      priced.set(at, sofar + dollars);
    }
  };
  for (const row of rowsOf(read.workers) ?? []) {
    add(
      row.at,
      (row.requests * prices.workers.requests +
        row.cpuMs * prices.workers.cpuMs) /
        million
    );
  }
  for (const row of rowsOf(read.objects) ?? []) {
    add(row.at, (row.requests * prices.objects.requests) / million);
  }
  for (const row of rowsOf(read.objectUse) ?? []) {
    add(
      row.at,
      (row.gbSeconds * prices.objects.gbSeconds +
        row.rowsRead * prices.objects.rowsRead +
        row.rowsWritten * prices.objects.rowsWritten) /
        million
    );
  }
  for (const row of rowsOf(read.databases) ?? []) {
    add(
      row.at,
      (row.rowsRead * prices.databases.rowsRead +
        row.rowsWritten * prices.databases.rowsWritten) /
        million
    );
  }
  for (const row of rowsOf(read.fileOperations) ?? []) {
    const kind = operationClass(row.action);
    if (kind !== "free") {
      add(
        row.at,
        (row.requests *
          (kind === "a" ? prices.files.classA : prices.files.classB)) /
          million
      );
    }
  }
  return [...priced.values()];
};
