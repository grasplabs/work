/**
 * One organization's resources on Cloudflare over a period, for its
 * Monitoring page (@grasp-os/shared/deployer/monitoring): its two Workers'
 * requests, how they ended and how long they took; its Durable Objects'
 * requests, time awake, rows and storage; its D1 databases' rows, query
 * time and size; and its R2 buckets' storage and operations. Bucket by
 * bucket, from Cloudflare's GraphQL Analytics API, which is read under
 * the deployer's token (Account Analytics: Read) and costs nothing to
 * read: nothing is turned on, written or stored for it.
 *
 * One query asks every dataset side by side, after one lookup per Worker
 * of its settings, for the ids of its Durable Object namespaces, which
 * the deployer doesn't record and which Cloudflare's Durable Object
 * datasets are keyed by. A dataset is asked only when there is something
 * to ask of it (a list of ids is never empty), and each is read or not on
 * its own: one Cloudflare can't answer is `unread`, never a zero, and the
 * rest still read. The span has both ends, and stays a minute inside the
 * 30 days a dataset answers.
 */
import type {
  MonitoredWorker,
  MonitoringPeriod,
  MonitoringRead,
  Sampled,
} from "@grasp-os/shared/deployer/monitoring";
import { periodDays } from "@grasp-os/shared/deployer/monitoring";
import { log } from "@grasp-os/shared/log";
import {
  clientsNamespace,
  platformAccountId,
  stageNamed,
} from "@grasp-os/shared/names";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { targetSettings } from "../cloudflare/workers.ts";
import { adminDatabase } from "../db/act.ts";
import { clientResources, clientWorkers } from "../db/schema.ts";
import { deployerApi } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";

/** How long the reads may take together: Cloudflare sums up to a month of samples. */
const readTimeoutMs = 15_000;

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** Every span is a minute short of its days, so 30 days stays inside the longest span a dataset answers. */
const marginMs = 60_000;

/** The last second of a span that ends where a bucket begins, as `datetime_leq` takes both ends in. */
const lastSecondMs = 1000;

/** The most groups a dataset answers with: a month of hours for every kind, well past one organization's. */
const groupLimit = 10_000;

/** What the query asks: the datasets with something to ask of them. */
interface Asked {
  bucket: "hour" | "day";
  objects: boolean;
  databases: boolean;
  files: boolean;
}

/**
 * The query: each dataset under an alias, its bucket (`at`) the hour or
 * the day, each filtered to the span (`$since` to `$until`) and to this
 * organization's own scripts, Durable Object namespaces, databases or
 * buckets. Workers by script in the stage's namespace; their speed by
 * bucket and, over the period, by script; the period before as one total.
 */
const monitoringQuery = ({
  bucket,
  objects,
  databases,
  files,
}: Asked): string => {
  const at = bucket === "hour" ? "at: datetimeHour" : "at: date";
  const span = "datetime_geq: $since, datetime_leq: $until";
  const workers = `dispatchNamespaceName: $namespace, scriptName_in: $scripts`;
  const speed = "quantiles { cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99 }";
  const each = (alias: string, dataset: string, filter: string, body: string) =>
    `      ${alias}: ${dataset}(limit: ${groupLimit}, filter: { ${filter} }) { ${body} }`;
  const variables = [
    "$account: string!",
    "$namespace: string!",
    "$scripts: [string!]!",
    objects ? "$objectNamespaces: [string!]!" : null,
    databases ? "$databases: [string!]!" : null,
    files ? "$stores: [string!]!" : null,
    "$since: Time!",
    "$until: Time!",
    "$previousSince: Time!",
    "$previousUntil: Time!",
  ].filter((variable) => variable !== null);
  const datasets = [
    each(
      "workers",
      "workersInvocationsAdaptive",
      `${workers}, ${span}`,
      `dimensions { ${at} scriptName status } sum { requests errors subrequests cpuTimeUs }`
    ),
    each(
      "speed",
      "workersInvocationsAdaptive",
      `${workers}, ${span}`,
      `dimensions { ${at} scriptName } ${speed}`
    ),
    each(
      "workerSpeed",
      "workersInvocationsAdaptive",
      `${workers}, ${span}`,
      `dimensions { scriptName } ${speed}`
    ),
    each(
      "previous",
      "workersInvocationsAdaptive",
      `${workers}, datetime_geq: $previousSince, datetime_leq: $previousUntil`,
      "dimensions { scriptName } sum { requests errors cpuTimeUs } quantiles { wallTimeP50 }"
    ),
    each(
      "objects",
      "durableObjectsInvocationsAdaptiveGroups",
      `scriptName_in: $scripts, ${span}`,
      `dimensions { ${at} namespaceId } sum { requests errors }`
    ),
    ...(objects
      ? [
          each(
            "objectUse",
            "durableObjectsPeriodicGroups",
            `namespaceId_in: $objectNamespaces, ${span}`,
            `dimensions { ${at} namespaceId } sum { duration activeTime rowsRead rowsWritten }`
          ),
          each(
            "objectStorage",
            "durableObjectsSqlStorageGroups",
            `namespaceId_in: $objectNamespaces, ${span}`,
            `dimensions { ${at} namespaceId } max { storedBytes }`
          ),
        ]
      : []),
    ...(databases
      ? [
          each(
            "databases",
            "d1AnalyticsAdaptiveGroups",
            `databaseId_in: $databases, ${span}`,
            `dimensions { ${at} databaseId } sum { readQueries writeQueries rowsRead rowsWritten } quantiles { queryBatchTimeMsP50 queryBatchTimeMsP90 }`
          ),
          each(
            "databaseSize",
            "d1StorageAdaptiveGroups",
            `databaseId_in: $databases, ${span}`,
            `dimensions { ${at} databaseId } max { databaseSizeBytes }`
          ),
        ]
      : []),
    ...(files
      ? [
          each(
            "fileStorage",
            "r2StorageAdaptiveGroups",
            `bucketName_in: $stores, ${span}`,
            `dimensions { ${at} bucketName } max { payloadSize metadataSize objectCount }`
          ),
          each(
            "fileOperations",
            "r2OperationsAdaptiveGroups",
            `bucketName_in: $stores, ${span}`,
            `dimensions { ${at} bucketName actionType } sum { requests }`
          ),
        ]
      : []),
  ];
  return `query OrganizationMonitoring(${variables.join(", ")}) {
  viewer {
    accounts(filter: { accountTag: $account }) {
${datasets.join("\n")}
    }
  }
}`;
};

/** A dataset as answered: its groups, or null when it failed or wasn't asked. */
const groups = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.array(z.object(shape)).nullish();

const quantiles = z.object({
  cpuTimeP50: z.number(),
  cpuTimeP99: z.number(),
  wallTimeP50: z.number(),
  wallTimeP99: z.number(),
});

const bucketField = z.string();

const answerSchema = z.object({
  viewer: z.object({
    accounts: z.tuple([
      z.object({
        workers: groups({
          dimensions: z.object({
            at: bucketField,
            scriptName: z.string(),
            status: z.string(),
          }),
          sum: z.object({
            requests: z.number(),
            errors: z.number(),
            subrequests: z.number(),
            cpuTimeUs: z.number(),
          }),
        }),
        speed: groups({
          dimensions: z.object({ at: bucketField, scriptName: z.string() }),
          quantiles,
        }),
        workerSpeed: groups({
          dimensions: z.object({ scriptName: z.string() }),
          quantiles,
        }),
        previous: groups({
          dimensions: z.object({ scriptName: z.string() }),
          quantiles: z.object({ wallTimeP50: z.number() }),
          sum: z.object({
            requests: z.number(),
            errors: z.number(),
            cpuTimeUs: z.number(),
          }),
        }),
        objects: groups({
          dimensions: z.object({ at: bucketField, namespaceId: z.string() }),
          sum: z.object({ requests: z.number(), errors: z.number() }),
        }),
        objectUse: groups({
          dimensions: z.object({ at: bucketField, namespaceId: z.string() }),
          sum: z.object({
            duration: z.number(),
            activeTime: z.number(),
            rowsRead: z.number(),
            rowsWritten: z.number(),
          }),
        }),
        objectStorage: groups({
          dimensions: z.object({ at: bucketField, namespaceId: z.string() }),
          max: z.object({ storedBytes: z.number() }),
        }),
        databases: groups({
          dimensions: z.object({ at: bucketField, databaseId: z.string() }),
          sum: z.object({
            readQueries: z.number(),
            writeQueries: z.number(),
            rowsRead: z.number(),
            rowsWritten: z.number(),
          }),
          quantiles: z.object({
            queryBatchTimeMsP50: z.number(),
            queryBatchTimeMsP90: z.number(),
          }),
        }),
        databaseSize: groups({
          dimensions: z.object({ at: bucketField, databaseId: z.string() }),
          max: z.object({ databaseSizeBytes: z.number() }),
        }),
        fileStorage: groups({
          dimensions: z.object({ at: bucketField, bucketName: z.string() }),
          max: z.object({
            payloadSize: z.number(),
            metadataSize: z.number(),
            objectCount: z.number(),
          }),
        }),
        fileOperations: groups({
          dimensions: z.object({
            at: bucketField,
            bucketName: z.string(),
            actionType: z.string(),
          }),
          sum: z.object({ requests: z.number() }),
        }),
      }),
    ]),
  }),
});
type Datasets = z.infer<typeof answerSchema>["viewer"]["accounts"][0];

const unread = { state: "unread" } as const;

/** A speed's quantiles, from microseconds to milliseconds. */
const speedOf = ({
  cpuTimeP50,
  cpuTimeP99,
  wallTimeP50,
  wallTimeP99,
}: z.infer<typeof quantiles>) => ({
  cpuP50: cpuTimeP50 / 1000,
  cpuP99: cpuTimeP99 / 1000,
  wallP50: wallTimeP50 / 1000,
  wallP99: wallTimeP99 / 1000,
});

/** A bucket's start as the page keys it: the hour in ISO, or the day. */
const bucketKey = (bucket: "hour" | "day", value: string): string =>
  bucket === "hour"
    ? `${new Date(value).toISOString().slice(0, 13)}:00:00Z`
    : value.slice(0, 10);

/** Every bucket's start from `since` to `until`, oldest first. */
const bucketsOf = (bucket: "hour" | "day", since: Date, until: Date) => {
  const step = bucket === "hour" ? hourMs : dayMs;
  const first = Math.floor(since.getTime() / step) * step;
  const keys: string[] = [];
  for (let at = first; at <= until.getTime(); at += step) {
    keys.push(bucketKey(bucket, new Date(at).toISOString()));
  }
  return keys;
};

/** A Durable Object binding as a script's settings read it back. */
const objectBinding = z.object({
  type: z.literal("durable_object_namespace"),
  class_name: z.string(),
  namespace_id: z.string(),
  // One bound from another script names it: that script's own.
  script_name: z.string().nullish(),
});

/**
 * Organization `clientId`'s resources over `period` up to `now`; null for
 * no such organization, or one with no Worker deployed and still there.
 */
export const organizationMonitoring = async (
  env: Env,
  clientId: string,
  period: MonitoringPeriod,
  now = new Date()
): Promise<MonitoringRead | null> => {
  const db = adminDatabase(env.DB);
  // Its Workers while their scripts are there: deployed, and not deleted.
  const [workers, resources] = await Promise.all([
    db
      .select({
        worker: clientWorkers.worker,
        scriptName: clientWorkers.scriptName,
      })
      .from(clientWorkers)
      .innerJoin(
        clientResources,
        and(
          eq(clientResources.clientId, clientWorkers.clientId),
          eq(clientResources.kind, "worker_script"),
          eq(clientResources.physicalName, clientWorkers.scriptName),
          isNull(clientResources.deletedAt)
        )
      )
      .where(eq(clientWorkers.clientId, clientId)),
    db
      .select({
        kind: clientResources.kind,
        role: clientResources.role,
        physicalName: clientResources.physicalName,
        providerId: clientResources.providerId,
      })
      .from(clientResources)
      .where(
        and(
          eq(clientResources.clientId, clientId),
          inArray(clientResources.kind, ["d1_database", "r2_bucket"]),
          isNull(clientResources.deletedAt)
        )
      ),
  ]);
  if (workers.length === 0) {
    return null;
  }
  const stage = stageNamed(env.STAGE);
  const bucket = period === "month" ? "day" : "hour";
  // Whole buckets only, up to the one under way, which would read as a
  // drop: the span ends where the current hour or day began.
  const step = bucket === "hour" ? hourMs : dayMs;
  const end = Math.floor(now.getTime() / step) * step;
  const until = new Date(end - lastSecondMs);
  const since = new Date(end - periodDays[period] * dayMs + marginMs);
  const spanMs = until.getTime() - since.getTime();
  const previousSince = new Date(since.getTime() - spanMs - lastSecondMs);
  const previousUntil = new Date(since.getTime() - lastSecondMs);
  const databases = new Map(
    resources.flatMap(({ kind, role, providerId }) =>
      kind === "d1_database" && providerId !== null
        ? [[providerId, role.replace(/^d1:/u, "")]]
        : []
    )
  );
  const stores = new Map(
    resources.flatMap(({ kind, role, physicalName }) =>
      kind === "r2_bucket" ? [[physicalName, role.replace(/^r2:/u, "")]] : []
    )
  );
  const workerOf = new Map(
    workers.map(({ worker, scriptName }) => [scriptName, worker])
  );
  const read: MonitoringRead = {
    period,
    since: since.toISOString(),
    until: until.toISOString(),
    bucket,
    buckets: bucketsOf(bucket, since, until),
    scripts: workers.length,
    databaseCount: databases.size,
    workers: unread,
    speed: unread,
    workerSpeed: unread,
    previous: unread,
    objects: unread,
    objectUse: unread,
    objectStorage: unread,
    databases: unread,
    databaseSize: unread,
    fileStorage: unread,
    fileOperations: unread,
  };
  if (stage === undefined) {
    return read;
  }
  const namespace = clientsNamespace(stage);
  const stop = AbortSignal.timeout(readTimeoutMs);
  let datasets: Datasets;
  let failed: ReadonlySet<string>;
  let kinds: Map<string, string> | null;
  try {
    const api = await deployerApi(env, { signal: stop });
    // Its Durable Object namespaces, from each Worker's own bindings; an
    // organization's Durable Objects aren't read without them.
    kinds = await (async () => {
      try {
        const settings = await Promise.all(
          workers.map(
            async ({ scriptName }) =>
              await targetSettings(api, {
                accountId: platformAccountId,
                namespace,
                scriptName,
              })
          )
        );
        return new Map(
          settings.flatMap(({ bindings }) =>
            bindings.flatMap((binding) => {
              const bound = objectBinding.safeParse(binding);
              return bound.success &&
                (bound.data.script_name === null ||
                  bound.data.script_name === undefined)
                ? [[bound.data.namespace_id, bound.data.class_name]]
                : [];
            })
          )
        );
      } catch (error) {
        log.warn("monitoring.settings_unread", { error: errorCode(error) });
        return null;
      }
    })();
    const asked: Asked = {
      bucket,
      objects: kinds !== null && kinds.size > 0,
      databases: databases.size > 0,
      files: stores.size > 0,
    };
    const answer = await api.graphql(
      monitoringQuery(asked),
      {
        account: platformAccountId,
        namespace,
        scripts: [...workerOf.keys()],
        ...(asked.objects
          ? { objectNamespaces: [...(kinds?.keys() ?? [])] }
          : {}),
        ...(asked.databases ? { databases: [...databases.keys()] } : {}),
        ...(asked.files ? { stores: [...stores.keys()] } : {}),
        since: since.toISOString(),
        until: until.toISOString(),
        previousSince: previousSince.toISOString(),
        previousUntil: previousUntil.toISOString(),
      },
      answerSchema
    );
    ({ failed } = answer);
    [datasets] = answer.data.viewer.accounts;
    // A dataset with nothing to ask is read, and holds nothing; one not
    // asked for want of its namespaces' ids is not.
    if (kinds !== null && kinds.size === 0) {
      datasets = { ...datasets, objectUse: [], objectStorage: [] };
    }
    if (!asked.databases) {
      datasets = { ...datasets, databases: [], databaseSize: [] };
    }
    if (!asked.files) {
      datasets = { ...datasets, fileStorage: [], fileOperations: [] };
    }
  } catch (error) {
    log.warn("monitoring.unread", { clientId, error: errorCode(error) });
    return read;
  }

  /** Dataset `name` mapped by `map`, or unread when it failed or wasn't answered. */
  const sampled = <Name extends keyof Datasets, Value>(
    name: Name,
    map: (rows: NonNullable<Datasets[Name]>) => Value
  ): Sampled<Value> => {
    const rows = datasets[name];
    return rows === null || rows === undefined || failed.has(name)
      ? unread
      : { state: "read", value: map(rows) };
  };
  const key = (value: string) => bucketKey(bucket, value);
  const kindOf = (namespaceId: string) => kinds?.get(namespaceId) ?? "";
  const workerNamed = (scriptName: string): MonitoredWorker | undefined =>
    workerOf.get(scriptName);

  return {
    ...read,
    workers: sampled("workers", (rows) =>
      rows.flatMap(({ dimensions, sum }) => {
        const worker = workerNamed(dimensions.scriptName);
        return worker === undefined
          ? []
          : [
              {
                at: key(dimensions.at),
                worker,
                status: dimensions.status,
                requests: sum.requests,
                errors: sum.errors,
                subrequests: sum.subrequests,
                cpuMs: sum.cpuTimeUs / 1000,
              },
            ];
      })
    ),
    speed: sampled("speed", (rows) =>
      rows.flatMap(({ dimensions, quantiles: each }) => {
        const worker = workerNamed(dimensions.scriptName);
        return worker === undefined
          ? []
          : [{ at: key(dimensions.at), worker, ...speedOf(each) }];
      })
    ),
    workerSpeed: sampled("workerSpeed", (rows) =>
      rows.flatMap(({ dimensions, quantiles: each }) => {
        const worker = workerNamed(dimensions.scriptName);
        return worker === undefined ? [] : [{ worker, ...speedOf(each) }];
      })
    ),
    previous: sampled("previous", (rows) => {
      const core = rows.find(
        ({ dimensions }) => workerNamed(dimensions.scriptName) === "core"
      );
      return {
        requests: rows.reduce((total, { sum }) => total + sum.requests, 0),
        errors: rows.reduce((total, { sum }) => total + sum.errors, 0),
        cpuMs: rows.reduce((total, { sum }) => total + sum.cpuTimeUs, 0) / 1000,
        coreWallP50:
          core === undefined ? null : core.quantiles.wallTimeP50 / 1000,
      };
    }),
    objects: sampled("objects", (rows) =>
      rows.map(({ dimensions, sum }) => ({
        at: key(dimensions.at),
        kind: kindOf(dimensions.namespaceId),
        requests: sum.requests,
        errors: sum.errors,
      }))
    ),
    objectUse: sampled("objectUse", (rows) =>
      rows.map(({ dimensions, sum }) => ({
        at: key(dimensions.at),
        kind: kindOf(dimensions.namespaceId),
        gbSeconds: sum.duration,
        activeMs: sum.activeTime / 1000,
        rowsRead: sum.rowsRead,
        rowsWritten: sum.rowsWritten,
      }))
    ),
    objectStorage: sampled("objectStorage", (rows) =>
      rows.map(({ dimensions, max }) => ({
        at: key(dimensions.at),
        kind: kindOf(dimensions.namespaceId),
        bytes: max.storedBytes,
      }))
    ),
    databases: sampled("databases", (rows) =>
      rows.map(({ dimensions, sum, quantiles: each }) => ({
        at: key(dimensions.at),
        database: databases.get(dimensions.databaseId) ?? "",
        readQueries: sum.readQueries,
        writeQueries: sum.writeQueries,
        rowsRead: sum.rowsRead,
        rowsWritten: sum.rowsWritten,
        p50: each.queryBatchTimeMsP50,
        p90: each.queryBatchTimeMsP90,
      }))
    ),
    databaseSize: sampled("databaseSize", (rows) =>
      rows.map(({ dimensions, max }) => ({
        at: key(dimensions.at),
        database: databases.get(dimensions.databaseId) ?? "",
        bytes: max.databaseSizeBytes,
      }))
    ),
    fileStorage: sampled("fileStorage", (rows) =>
      rows.map(({ dimensions, max }) => ({
        at: key(dimensions.at),
        store: stores.get(dimensions.bucketName) ?? "",
        bytes: max.payloadSize + max.metadataSize,
        objects: max.objectCount,
      }))
    ),
    fileOperations: sampled("fileOperations", (rows) =>
      rows.map(({ dimensions, sum }) => ({
        at: key(dimensions.at),
        store: stores.get(dimensions.bucketName) ?? "",
        action: dimensions.actionType,
        requests: sum.requests,
      }))
    ),
  };
};
