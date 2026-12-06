/**
 * What the deployer answers of one organization's own resources on
 * Cloudflare, as its Monitoring page shows them (apps/deployer/src/clients/
 * monitoring.ts): Cloudflare's own analytics over a period, bucket by
 * bucket, read from its GraphQL Analytics API, which costs nothing to
 * read. Each resource's datasets are read or not on their own: what
 * Cloudflare couldn't answer says so as `unread`, and the rest still shows. Figures are
 * Cloudflare's adaptive-sampling estimates, a few minutes behind.
 */

/** The periods the page looks back over: the last 24 hours, 7 days or 30 days. */
export const monitoringPeriods = ["day", "week", "month"] as const;
export type MonitoringPeriod = (typeof monitoringPeriods)[number];

/** How many days each period covers. */
export const periodDays: Readonly<Record<MonitoringPeriod, number>> = {
  day: 1,
  week: 7,
  month: 30,
};

/** A dataset as read: its rows, or that Cloudflare couldn't answer it now. */
export type Sampled<Value> =
  | { state: "read"; value: Value }
  | { state: "unread" };

/** An organization's two Workers. */
export type MonitoredWorker = "core" | "connect";

/**
 * Its Workers' requests in one bucket, by Worker and by how each ended
 * (Cloudflare's `status`: `success`, `scriptThrewException`,
 * `exceededCpu`, `exceededMemory`, `canceled`, `clientDisconnected` and
 * so on).
 */
export interface WorkerRow {
  /** The bucket's start (`MonitoringRead.buckets`). */
  at: string;
  worker: MonitoredWorker;
  status: string;
  requests: number;
  /** Of `requests`, those Cloudflare counts as errors. */
  errors: number;
  /** Calls the Worker made out. */
  subrequests: number;
  /** CPU time, all requests together, in milliseconds. */
  cpuMs: number;
}

/**
 * How long one of its Workers' requests took to answer in one bucket,
 * waits included (wall time): the median and the 99th percentile, in
 * milliseconds.
 */
export interface SpeedRow {
  at: string;
  worker: MonitoredWorker;
  wallP50: number;
  wallP99: number;
}

/** How long one Worker's requests took over the whole period, and their median CPU time. */
export interface WorkerSpeed {
  worker: MonitoredWorker;
  wallP50: number;
  wallP99: number;
  cpuP50: number;
}

/** Its Workers' totals over the period before, as long as this one. */
export interface PreviousPeriod {
  requests: number;
  errors: number;
  /** Core's median time to answer then, in milliseconds; null when it ran nothing. */
  coreWallP50: number | null;
}

/**
 * Its Durable Objects of one kind in one bucket: the Worker that binds
 * them and their class (`ChatSession`), and the requests they took. Two
 * Workers may each have a class of one name: they are two kinds.
 */
export interface ObjectRow {
  at: string;
  worker: MonitoredWorker;
  /** Their class; empty when its Worker's settings couldn't be read. */
  kind: string;
  requests: number;
}

/** What its Durable Objects of one kind used in one bucket. */
export interface ObjectUseRow {
  at: string;
  worker: MonitoredWorker;
  kind: string;
  /** Duration as Cloudflare bills it: GB-seconds of memory held while awake. */
  gbSeconds: number;
  /** Time awake, in milliseconds. */
  activeMs: number;
  /** Rows their own SQLite storage read and wrote. */
  rowsRead: number;
  rowsWritten: number;
}

/** What its Durable Objects of one kind store, at one bucket: the most seen in it, in bytes. */
export interface ObjectStorageRow {
  at: string;
  worker: MonitoredWorker;
  kind: string;
  bytes: number;
}

/** One of its D1 databases in one bucket. */
export interface DatabaseRow {
  at: string;
  /** Its name in the release, such as `grasp-os-core`. */
  database: string;
  readQueries: number;
  writeQueries: number;
  rowsRead: number;
  rowsWritten: number;
}

/** One of its databases' size at one bucket, in bytes. */
export interface DatabaseSizeRow {
  at: string;
  database: string;
  bytes: number;
}

/** One of its R2 buckets at one bucket of time: what it stores. */
export interface FileStorageRow {
  at: string;
  /** Its name in the release, such as `grasp-os-files`. */
  store: string;
  bytes: number;
  objects: number;
}

/** Operations on one of its R2 buckets in one bucket of time, by action (`PutObject`, `GetObject`). */
export interface FileOperationRow {
  at: string;
  store: string;
  action: string;
  requests: number;
}

/** One organization's resources on Cloudflare over a period. */
export interface MonitoringRead {
  period: MonitoringPeriod;
  /** The span read, both ends. */
  since: string;
  until: string;
  /** Hourly for a day or a week, daily for a month. */
  bucket: "hour" | "day";
  /** Every bucket's start in the span, oldest first: `2026-12-05T13:00:00Z`, or `2026-12-05` by day. */
  buckets: string[];
  /** Its Workers' scripts, as Workers for Platforms counts them. */
  scripts: number;
  /** Its D1 databases and R2 buckets as provisioned, by their names in the release: whether it has any doesn't hang on a read. */
  databaseNames: string[];
  storeNames: string[];
  workers: Sampled<WorkerRow[]>;
  speed: Sampled<SpeedRow[]>;
  workerSpeed: Sampled<WorkerSpeed[]>;
  previous: Sampled<PreviousPeriod>;
  objects: Sampled<ObjectRow[]>;
  objectUse: Sampled<ObjectUseRow[]>;
  objectStorage: Sampled<ObjectStorageRow[]>;
  databases: Sampled<DatabaseRow[]>;
  databaseSize: Sampled<DatabaseSizeRow[]>;
  fileStorage: Sampled<FileStorageRow[]>;
  fileOperations: Sampled<FileOperationRow[]>;
}
