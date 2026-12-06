/**
 * One organization's resources on Cloudflare over a period, for its
 * Monitoring page (@grasp-os/shared/deployer/monitoring): its two Workers'
 * requests, how they ended and how long they took; its Durable Objects'
 * requests, time awake, rows and storage; its D1 databases' rows and size;
 * and its R2 buckets' storage and operations. Bucket by bucket, from
 * Cloudflare's GraphQL Analytics API, read under the deployer's token
 * (Account Analytics: Read), which costs nothing to read: nothing is
 * turned on, written or stored for it.
 *
 * First each Worker's settings, for the ids of its Durable Object
 * namespaces, which the deployer doesn't record and Cloudflare's Durable
 * Object datasets are keyed by. Then one query a resource, sent at once
 * and settled each on its own: its Workers, its Workers in the period
 * before, its Durable Objects, its databases, its files. Cloudflare
 * refuses a whole query (HTTP 400, or no data) for one dataset it can't
 * answer, and counts a query's nodes against one limit, so a query a
 * resource keeps each small, and one refused leaves the others read. A
 * dataset is asked only when there is something to ask of it (a list of
 * ids is never empty); what isn't read is `unread`, never a zero.
 *
 * The span is whole UTC hours (a day, a week) or days (a month) up to the
 * one under way, both ends given; the period before is as long, directly
 * before it. An R2 bucket in a jurisdiction is named in R2's analytics
 * with it in front (`eu_<name>`).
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

import type { CloudflareApi } from "../cloudflare/api.ts";
import { targetSettings } from "../cloudflare/workers.ts";
import { adminDatabase } from "../db/act.ts";
import { clientResources, clientWorkers } from "../db/schema.ts";
import { deployerApi } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";

/** How long the reads may take together: Cloudflare sums up to a month of samples. */
const readTimeoutMs = 15_000;

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** The last second of a span, as `datetime_leq` takes its end in. */
const lastSecondMs = 1000;

/** The most groups a dataset answers with: a month of hours for every kind, well past one organization's. */
const groupLimit = 10_000;

/** The resources read apart, each one query. */
type Resource = "workers" | "previous" | "objects" | "databases" | "files";

/** A dataset under its alias: what it reads, filtered how, and what of it. */
interface Dataset {
  alias: string;
  dataset: string;
  filter: string;
  body: string;
}

/** A query of `datasets` under one account, declaring `variables`, each one it uses. */
const queryOf = (
  name: string,
  variables: readonly string[],
  datasets: readonly Dataset[]
): string => `query ${name}(${["$account: string!", ...variables].join(", ")}) {
  viewer {
    accounts(filter: { accountTag: $account }) {
${datasets
  .map(
    ({ alias, dataset, filter, body }) =>
      `      ${alias}: ${dataset}(limit: ${groupLimit}, filter: { ${filter} }) { ${body} }`
  )
  .join("\n")}
    }
  }
}`;

const span = "datetime_geq: $since, datetime_leq: $until";
const spanVariables = ["$since: Time!", "$until: Time!"];
const ownWorkers = "dispatchNamespaceName: $namespace, scriptName_in: $scripts";
const workerVariables = ["$namespace: string!", "$scripts: [string!]!"];

/** Each resource's query, its bucket the hour or the day (`at`). */
const queries = (
  bucket: "hour" | "day",
  objectNamespaces: boolean
): Record<Resource, string> => {
  const at = bucket === "hour" ? "at: datetimeHour" : "at: date";
  return {
    workers: queryOf(
      "Workers",
      [...workerVariables, ...spanVariables],
      [
        {
          alias: "workers",
          dataset: "workersInvocationsAdaptive",
          filter: `${ownWorkers}, ${span}`,
          body: `dimensions { ${at} scriptName status } sum { requests errors subrequests cpuTimeUs }`,
        },
        {
          alias: "speed",
          dataset: "workersInvocationsAdaptive",
          filter: `${ownWorkers}, ${span}`,
          body: `dimensions { ${at} scriptName } quantiles { wallTimeP50 wallTimeP99 }`,
        },
        {
          alias: "workerSpeed",
          dataset: "workersInvocationsAdaptive",
          filter: `${ownWorkers}, ${span}`,
          body: "dimensions { scriptName } quantiles { wallTimeP50 wallTimeP99 cpuTimeP50 }",
        },
      ]
    ),
    previous: queryOf(
      "WorkersBefore",
      [...workerVariables, ...spanVariables],
      [
        {
          alias: "previous",
          dataset: "workersInvocationsAdaptive",
          filter: `${ownWorkers}, ${span}`,
          body: "dimensions { scriptName } sum { requests errors } quantiles { wallTimeP50 }",
        },
      ]
    ),
    objects: queryOf(
      "DurableObjects",
      [
        "$scripts: [string!]!",
        ...(objectNamespaces ? ["$objectNamespaces: [string!]!"] : []),
        ...spanVariables,
      ],
      [
        {
          alias: "objects",
          dataset: "durableObjectsInvocationsAdaptiveGroups",
          filter: `scriptName_in: $scripts, ${span}`,
          body: `dimensions { ${at} scriptName namespaceId } sum { requests }`,
        },
        ...(objectNamespaces
          ? [
              {
                alias: "objectUse",
                dataset: "durableObjectsPeriodicGroups",
                filter: `namespaceId_in: $objectNamespaces, ${span}`,
                body: `dimensions { ${at} namespaceId } sum { duration activeTime rowsRead rowsWritten }`,
              },
              {
                alias: "objectStorage",
                dataset: "durableObjectsSqlStorageGroups",
                filter: `namespaceId_in: $objectNamespaces, ${span}`,
                body: `dimensions { ${at} namespaceId } max { storedBytes }`,
              },
            ]
          : []),
      ]
    ),
    databases: queryOf(
      "Databases",
      ["$databases: [string!]!", ...spanVariables],
      [
        {
          alias: "databases",
          dataset: "d1AnalyticsAdaptiveGroups",
          filter: `databaseId_in: $databases, ${span}`,
          body: `dimensions { ${at} databaseId } sum { readQueries writeQueries rowsRead rowsWritten }`,
        },
        {
          alias: "databaseSize",
          dataset: "d1StorageAdaptiveGroups",
          filter: `databaseId_in: $databases, ${span}`,
          body: `dimensions { ${at} databaseId } max { databaseSizeBytes }`,
        },
      ]
    ),
    files: queryOf(
      "Files",
      ["$stores: [string!]!", ...spanVariables],
      [
        {
          alias: "fileStorage",
          dataset: "r2StorageAdaptiveGroups",
          filter: `bucketName_in: $stores, ${span}`,
          body: `dimensions { ${at} bucketName } max { payloadSize metadataSize objectCount }`,
        },
        {
          alias: "fileOperations",
          dataset: "r2OperationsAdaptiveGroups",
          filter: `bucketName_in: $stores, ${span}`,
          body: `dimensions { ${at} bucketName actionType } sum { requests }`,
        },
      ]
    ),
  };
};

/** A dataset as answered: its groups, or null (or left out) when it failed or wasn't asked. */
const groups = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.array(z.object(shape)).nullish();

const bucketField = z.string();

/** An account's datasets as any of the queries answers them: each alias it may hold. */
const accountSchema = z.object({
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
    quantiles: z.object({
      wallTimeP50: z.number(),
      wallTimeP99: z.number(),
    }),
  }),
  workerSpeed: groups({
    dimensions: z.object({ scriptName: z.string() }),
    quantiles: z.object({
      wallTimeP50: z.number(),
      wallTimeP99: z.number(),
      cpuTimeP50: z.number(),
    }),
  }),
  previous: groups({
    dimensions: z.object({ scriptName: z.string() }),
    sum: z.object({ requests: z.number(), errors: z.number() }),
    quantiles: z.object({ wallTimeP50: z.number() }),
  }),
  objects: groups({
    dimensions: z.object({
      at: bucketField,
      scriptName: z.string(),
      namespaceId: z.string(),
    }),
    sum: z.object({ requests: z.number() }),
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
});
type Datasets = z.infer<typeof accountSchema>;

/** Any of the queries' answers. */
const answerSchema = z.object({
  viewer: z.object({ accounts: z.tuple([accountSchema]) }),
});

const unread = { state: "unread" } as const;

/** A bucket's start as the page keys it: the hour in ISO, or the day. */
const bucketKey = (bucket: "hour" | "day", value: string): string =>
  bucket === "hour"
    ? `${new Date(value).toISOString().slice(0, 13)}:00:00Z`
    : value.slice(0, 10);

/** Every bucket's start from `since` to `until`, oldest first. */
const bucketsOf = (bucket: "hour" | "day", since: Date, until: Date) => {
  const step = bucket === "hour" ? hourMs : dayMs;
  const keys: string[] = [];
  for (let at = since.getTime(); at <= until.getTime(); at += step) {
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

/** A Durable Object namespace of its own: the Worker that binds it, and its class. */
interface ObjectKind {
  worker: MonitoredWorker;
  kind: string;
}

/**
 * Its Workers' own Durable Object namespaces, by id, from their settings;
 * null when one couldn't be read.
 */
const objectKindsOf = async (
  api: CloudflareApi,
  namespace: string,
  workers: readonly { worker: MonitoredWorker; scriptName: string }[]
): Promise<Map<string, ObjectKind> | null> => {
  try {
    const settings = await Promise.all(
      workers.map(async ({ worker, scriptName }) => ({
        worker,
        scriptName,
        settings: await targetSettings(api, {
          accountId: platformAccountId,
          namespace,
          scriptName,
        }),
      }))
    );
    return new Map(
      settings.flatMap(({ worker, scriptName, settings: { bindings } }) =>
        bindings.flatMap((binding) => {
          const bound = objectBinding.safeParse(binding);
          // Its own class: no script named, or itself named. A class of
          // another script it binds is counted under that script.
          const own =
            bound.success &&
            (bound.data.script_name === null ||
              bound.data.script_name === undefined ||
              bound.data.script_name === scriptName);
          return bound.success && own
            ? [
                [
                  bound.data.namespace_id,
                  { worker, kind: bound.data.class_name },
                ] as const,
              ]
            : [];
        })
      )
    );
  } catch (error) {
    log.warn("monitoring.settings_unread", { error: errorCode(error) });
    return null;
  }
};

/** What an error says, kept short, for a log line: Cloudflare's own words name the dataset it refused. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message.slice(0, 500) : "";

/** A speed's quantiles, from microseconds to milliseconds. */
const msOf = (microseconds: number) => microseconds / 1000;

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
  const [deployed, resources] = await Promise.all([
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
        jurisdiction: clientResources.jurisdiction,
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
  if (deployed.length === 0) {
    return null;
  }
  const stage = stageNamed(env.STAGE);
  const bucket = period === "month" ? "day" : "hour";
  // Whole buckets up to the one under way, which would read as a drop.
  const step = bucket === "hour" ? hourMs : dayMs;
  const end = Math.floor(now.getTime() / step) * step;
  const length = periodDays[period] * dayMs;
  const since = new Date(end - length);
  const until = new Date(end - lastSecondMs);
  const databases = new Map(
    resources.flatMap(({ kind, role, providerId }) =>
      kind === "d1_database" && providerId !== null
        ? [[providerId, role.replace(/^d1:/u, "")] as const]
        : []
    )
  );
  // R2's analytics name a bucket in a jurisdiction with it in front.
  const stores = new Map(
    resources.flatMap(({ kind, role, physicalName, jurisdiction }) =>
      kind === "r2_bucket"
        ? [
            [
              jurisdiction === "default"
                ? physicalName
                : `${jurisdiction}_${physicalName}`,
              role.replace(/^r2:/u, ""),
            ] as const,
          ]
        : []
    )
  );
  const workerOf = new Map(
    deployed.map(({ worker, scriptName }) => [scriptName, worker])
  );
  const read: MonitoringRead = {
    period,
    since: since.toISOString(),
    until: until.toISOString(),
    bucket,
    buckets: bucketsOf(bucket, since, until),
    scripts: deployed.length,
    databaseNames: [...new Set(databases.values())].toSorted((one, other) =>
      one.localeCompare(other)
    ),
    storeNames: [...new Set(stores.values())].toSorted((one, other) =>
      one.localeCompare(other)
    ),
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
  let api: CloudflareApi;
  try {
    api = await deployerApi(env, {
      signal: AbortSignal.timeout(readTimeoutMs),
    });
  } catch (error) {
    log.warn("monitoring.unread", { clientId, error: errorCode(error) });
    return read;
  }
  const kinds = await objectKindsOf(api, namespace, deployed);
  const objectNamespaces = kinds !== null && kinds.size > 0;
  const asked = queries(bucket, objectNamespaces);
  const scripts = [...workerOf.keys()];
  const current = { since: since.toISOString(), until: until.toISOString() };
  const reads: (readonly [Resource, string, Record<string, unknown>])[] = [
    ["workers", asked.workers, { namespace, scripts, ...current }],
    [
      "previous",
      asked.previous,
      {
        namespace,
        scripts,
        since: new Date(since.getTime() - length).toISOString(),
        until: new Date(since.getTime() - lastSecondMs).toISOString(),
      },
    ],
    [
      "objects",
      asked.objects,
      {
        scripts,
        ...(objectNamespaces ? { objectNamespaces: [...kinds.keys()] } : {}),
        ...current,
      },
    ],
    ...(databases.size === 0
      ? []
      : ([
          [
            "databases",
            asked.databases,
            { databases: [...databases.keys()], ...current },
          ],
        ] as const)),
    ...(stores.size === 0
      ? []
      : ([
          ["files", asked.files, { stores: [...stores.keys()], ...current }],
        ] as const)),
  ];
  const answers = await Promise.allSettled(
    reads.map(
      async ([, query, variables]) =>
        await api.graphql(
          query,
          { account: platformAccountId, ...variables },
          answerSchema
        )
    )
  );
  const answered: [string, unknown][] = [];
  const failed = new Set<string>();
  for (const [index, answer] of answers.entries()) {
    const resource = reads[index]?.[0] ?? "";
    if (answer.status === "rejected") {
      log.warn("monitoring.unread", {
        clientId,
        resource,
        error: errorCode(answer.reason),
        message: messageOf(answer.reason),
      });
      continue;
    }
    const [account] = answer.value.data.viewer.accounts;
    answered.push(
      ...Object.entries(account).filter(([, rows]) => rows !== undefined)
    );
    // Answered beside a dataset Cloudflare failed: that one is unread,
    // and why is logged, as for a query refused whole.
    for (const [dataset, message] of answer.value.failed) {
      failed.add(dataset);
      log.warn("monitoring.unread", {
        clientId,
        resource,
        dataset,
        message: message.slice(0, 500),
      });
    }
  }
  const datasets: Datasets = {
    ...accountSchema.parse(Object.fromEntries(answered)),
    // Nothing to ask is nothing there, never asked: read, and empty. A
    // kind of store not asked for want of its namespaces' ids is not.
    ...(kinds !== null && kinds.size === 0
      ? { objectUse: [], objectStorage: [] }
      : {}),
    ...(databases.size === 0 ? { databases: [], databaseSize: [] } : {}),
    ...(stores.size === 0 ? { fileStorage: [], fileOperations: [] } : {}),
  };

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
  /** Each row of a script of its own, with its Worker. */
  const ownRows = <Row>(rows: readonly Row[], script: (row: Row) => string) =>
    rows.flatMap((row) => {
      const worker = workerOf.get(script(row));
      return worker === undefined ? [] : [{ row, worker }];
    });
  /** Each row of a namespace of its own, with its Worker and class. */
  const ownKinds = <Row>(
    rows: readonly Row[],
    namespaceId: (row: Row) => string
  ) =>
    rows.flatMap((row) => {
      const kind = kinds?.get(namespaceId(row));
      return kind === undefined ? [] : [{ row, ...kind }];
    });

  return {
    ...read,
    workers: sampled("workers", (rows) =>
      ownRows(rows, ({ dimensions }) => dimensions.scriptName).map(
        ({ row: { dimensions, sum }, worker }) => ({
          at: key(dimensions.at),
          worker,
          status: dimensions.status,
          requests: sum.requests,
          errors: sum.errors,
          subrequests: sum.subrequests,
          cpuMs: msOf(sum.cpuTimeUs),
        })
      )
    ),
    speed: sampled("speed", (rows) =>
      ownRows(rows, ({ dimensions }) => dimensions.scriptName).map(
        ({ row: { dimensions, quantiles }, worker }) => ({
          at: key(dimensions.at),
          worker,
          wallP50: msOf(quantiles.wallTimeP50),
          wallP99: msOf(quantiles.wallTimeP99),
        })
      )
    ),
    workerSpeed: sampled("workerSpeed", (rows) =>
      ownRows(rows, ({ dimensions }) => dimensions.scriptName).map(
        ({ row: { quantiles }, worker }) => ({
          worker,
          wallP50: msOf(quantiles.wallTimeP50),
          wallP99: msOf(quantiles.wallTimeP99),
          cpuP50: msOf(quantiles.cpuTimeP50),
        })
      )
    ),
    previous: sampled("previous", (rows) => {
      const own = ownRows(rows, ({ dimensions }) => dimensions.scriptName);
      const core = own.find(({ worker }) => worker === "core");
      return {
        requests: own.reduce((total, { row }) => total + row.sum.requests, 0),
        errors: own.reduce((total, { row }) => total + row.sum.errors, 0),
        coreWallP50:
          core === undefined ? null : msOf(core.row.quantiles.wallTimeP50),
      };
    }),
    objects: sampled("objects", (rows) =>
      ownRows(rows, ({ dimensions }) => dimensions.scriptName).map(
        ({ row: { dimensions, sum }, worker }) => ({
          at: key(dimensions.at),
          worker,
          // Its class while its Worker's settings could be read.
          kind: kinds?.get(dimensions.namespaceId)?.kind ?? "",
          requests: sum.requests,
        })
      )
    ),
    objectUse: sampled("objectUse", (rows) =>
      ownKinds(rows, ({ dimensions }) => dimensions.namespaceId).map(
        ({ row: { dimensions, sum }, worker, kind }) => ({
          at: key(dimensions.at),
          worker,
          kind,
          gbSeconds: sum.duration,
          activeMs: msOf(sum.activeTime),
          rowsRead: sum.rowsRead,
          rowsWritten: sum.rowsWritten,
        })
      )
    ),
    objectStorage: sampled("objectStorage", (rows) =>
      ownKinds(rows, ({ dimensions }) => dimensions.namespaceId).map(
        ({ row: { dimensions, max }, worker, kind }) => ({
          at: key(dimensions.at),
          worker,
          kind,
          bytes: max.storedBytes,
        })
      )
    ),
    databases: sampled("databases", (rows) =>
      rows.flatMap(({ dimensions, sum }) => {
        const database = databases.get(dimensions.databaseId);
        return database === undefined
          ? []
          : [
              {
                at: key(dimensions.at),
                database,
                readQueries: sum.readQueries,
                writeQueries: sum.writeQueries,
                rowsRead: sum.rowsRead,
                rowsWritten: sum.rowsWritten,
              },
            ];
      })
    ),
    databaseSize: sampled("databaseSize", (rows) =>
      rows.flatMap(({ dimensions, max }) => {
        const database = databases.get(dimensions.databaseId);
        return database === undefined
          ? []
          : [
              {
                at: key(dimensions.at),
                database,
                bytes: max.databaseSizeBytes,
              },
            ];
      })
    ),
    fileStorage: sampled("fileStorage", (rows) =>
      rows.flatMap(({ dimensions, max }) => {
        const store = stores.get(dimensions.bucketName);
        return store === undefined
          ? []
          : [
              {
                at: key(dimensions.at),
                store,
                bytes: max.payloadSize + max.metadataSize,
                objects: max.objectCount,
              },
            ];
      })
    ),
    fileOperations: sampled("fileOperations", (rows) =>
      rows.flatMap(({ dimensions, sum }) => {
        const store = stores.get(dimensions.bucketName);
        return store === undefined
          ? []
          : [
              {
                at: key(dimensions.at),
                store,
                action: dimensions.actionType,
                requests: sum.requests,
              },
            ];
      })
    ),
  };
};
