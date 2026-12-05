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
 *   per GB-month stored, $0.10 per database a month.
 * - R2 Standard storage: developers.cloudflare.com/r2/pricing/ (modified
 *   30 Oct 2026): $0.015 per GB-month, $4.50 per million Class A
 *   operations, $0.36 per million Class B, deletes free.
 *
 * Each product's monthly allowance (10 million Worker requests, 25
 * billion rows read, …) is the account's, shared by every organization,
 * so none is taken off here: an organization's estimate is its use at list
 * price, and the sum over organizations is an upper bound on the bill, not
 * the bill. Storage is the most it held at the end of the period, priced
 * for the share of a month the period is. A GB is 10^9 bytes.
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
    databaseMonth: 0.1,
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
}

/** The resources an organization pays for, as the page names them. */
export type Resource = "workers" | "objects" | "databases" | "files";

/** One resource's estimate: its parts, and their sum over those read. */
export interface ResourceCost {
  resource: Resource;
  parts: CostPart[];
  /** The parts read, summed; null when none was. */
  dollars: number | null;
  /** Some part couldn't be read: `dollars` leaves it out. */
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

/** The rows of a dataset read, or null. */
const rowsOf = <Row>(sampled: Sampled<Row[]>): Row[] | null =>
  sampled.state === "read" ? sampled.value : null;

/** `rows`' `field` summed, or null when they weren't read. */
const sumOf = <Row>(
  rows: Row[] | null,
  field: (row: Row) => number
): number | null =>
  rows === null ? null : rows.reduce((total, row) => total + field(row), 0);

/**
 * What `rows` hold at the end of the period: each thing's (`of`) last
 * value, summed; null when they weren't read.
 */
const heldAtEnd = <Row extends { at: string }>(
  rows: Row[] | null,
  of: (row: Row) => string,
  bytes: (row: Row) => number
): number | null => {
  if (rows === null) {
    return null;
  }
  const last = new Map<string, Row>();
  for (const row of rows.toSorted((one, other) =>
    one.at.localeCompare(other.at)
  )) {
    last.set(of(row), row);
  }
  return [...last.values()].reduce((total, row) => total + bytes(row), 0);
};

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

/** `parts` as a resource's cost. */
const resourceOf = (resource: Resource, parts: CostPart[]): ResourceCost => {
  const read = parts.flatMap(({ dollars }) =>
    dollars === null ? [] : [dollars]
  );
  return {
    resource,
    parts,
    dollars:
      read.length === 0 ? null : read.reduce((sum, each) => sum + each, 0),
    partial: read.length < parts.length,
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
          heldAtEnd(
            rowsOf(read.objectStorage),
            (row) => row.kind,
            (row) => row.bytes
          ),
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
      {
        label: "Storage",
        dollars: stored(
          heldAtEnd(
            rowsOf(read.databaseSize),
            (row) => row.database,
            (row) => row.bytes
          ),
          prices.databases.storedGbMonth,
          days
        ),
      },
      {
        label: "Databases",
        dollars:
          read.databaseCount *
          prices.databases.databaseMonth *
          (days / monthDays),
      },
    ]),
    resourceOf("files", [
      {
        label: "Storage",
        dollars: stored(
          heldAtEnd(
            rowsOf(read.fileStorage),
            (row) => row.store,
            (row) => row.bytes
          ),
          prices.files.storedGbMonth,
          days
        ),
      },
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
  const total = resources.reduce((sum, { dollars }) => sum + (dollars ?? 0), 0);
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
