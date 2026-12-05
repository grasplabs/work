/**
 * The fake Cloudflare API's GraphQL Analytics API (test/cloudflare-api.ts):
 * what an account's datasets hold, as samples a test adds, each at a time,
 * and the answer to the deployer's monitoring query
 * (src/clients/monitoring.ts), read by its variables and by the datasets
 * it names. Each dataset under its alias is filtered to the ids and the
 * span the query asks, and summed into its buckets as the API sums them:
 * the hour or the day its `at` asks, with the dimensions the alias groups
 * by. A quantile or a maximum is the largest of the samples in a group.
 *
 * Refused with errors alone, as the API refuses a query: a span longer
 * than 30 days or without an end, and an empty list of ids (which the
 * deployer never sends: what the API makes of one isn't known). A dataset
 * a test fails comes back with no groups beside the others, with an error
 * whose path names it: data alongside errors, as the API answers a
 * dataset it can't read.
 */
import { z } from "zod";

/**
 * One sample of a dataset: when (ISO), what it is of (its dimensions, such
 * as `scriptName`, `namespace`, `status`, `namespaceId`, `databaseId`,
 * `bucketName`, `actionType`), and its values by field.
 */
export interface Sample {
  at: string;
  of: Record<string, string>;
  values: Record<string, number>;
}

/** What an account's analytics hold, by dataset. */
export interface AnalyticsState {
  workers: Sample[];
  objects: Sample[];
  objectUse: Sample[];
  objectStorage: Sample[];
  databases: Sample[];
  databaseSize: Sample[];
  fileStorage: Sample[];
  fileOperations: Sample[];
  /** The aliases it fails beside the others. */
  failing: Set<string>;
}

export const emptyAnalytics = (): AnalyticsState => ({
  workers: [],
  objects: [],
  objectUse: [],
  objectStorage: [],
  databases: [],
  databaseSize: [],
  fileStorage: [],
  fileOperations: [],
  failing: new Set(),
});

const variablesSchema = z.object({
  account: z.string(),
  namespace: z.string(),
  scripts: z.array(z.string()),
  objectNamespaces: z.array(z.string()).optional(),
  databases: z.array(z.string()).optional(),
  stores: z.array(z.string()).optional(),
  since: z.iso.datetime(),
  until: z.iso.datetime().optional(),
  previousSince: z.iso.datetime(),
  previousUntil: z.iso.datetime().optional(),
});
type Variables = z.infer<typeof variablesSchema>;

const askedSchema = z.object({ query: z.string(), variables: variablesSchema });

/** The longest span a dataset answers. */
const longestMs = 30 * 24 * 60 * 60 * 1000;

/** How a group's values combine: sums add, a quantile or a maximum keeps the largest. */
type Combine = "sum" | "max";

/** One dataset as the query asks it: its samples, which of them it keeps, and how it groups and answers them. */
interface Alias {
  samples: (state: AnalyticsState) => Sample[];
  keep: (sample: Sample, variables: Variables) => boolean;
  /** The span it asks: the period, or the one before. */
  previous?: boolean;
  /** Whether its groups are by bucket. */
  bucketed: boolean;
  /** The dimensions it groups by, besides its bucket. */
  dimensions: string[];
  /** Its values, by the block they are answered in. */
  blocks: Record<string, { fields: string[]; combine: Combine }>;
}

const workerFilter = (sample: Sample, variables: Variables) =>
  sample.of.namespace === variables.namespace &&
  variables.scripts.includes(sample.of.scriptName ?? "");

const speed = {
  quantiles: {
    fields: ["cpuTimeP50", "cpuTimeP99", "wallTimeP50", "wallTimeP99"],
    combine: "max" as const,
  },
};

const aliases: Record<string, Alias> = {
  workers: {
    samples: (state) => state.workers,
    keep: workerFilter,
    bucketed: true,
    dimensions: ["scriptName", "status"],
    blocks: {
      sum: {
        fields: ["requests", "errors", "subrequests", "cpuTimeUs"],
        combine: "sum",
      },
    },
  },
  speed: {
    samples: (state) => state.workers,
    keep: workerFilter,
    bucketed: true,
    dimensions: ["scriptName"],
    blocks: speed,
  },
  workerSpeed: {
    samples: (state) => state.workers,
    keep: workerFilter,
    bucketed: false,
    dimensions: ["scriptName"],
    blocks: speed,
  },
  previous: {
    samples: (state) => state.workers,
    keep: workerFilter,
    previous: true,
    bucketed: false,
    dimensions: ["scriptName"],
    blocks: {
      sum: { fields: ["requests", "errors", "cpuTimeUs"], combine: "sum" },
      quantiles: { fields: ["wallTimeP50"], combine: "max" },
    },
  },
  objects: {
    samples: (state) => state.objects,
    keep: (sample, variables) =>
      variables.scripts.includes(sample.of.scriptName ?? ""),
    bucketed: true,
    dimensions: ["namespaceId"],
    blocks: { sum: { fields: ["requests", "errors"], combine: "sum" } },
  },
  objectUse: {
    samples: (state) => state.objectUse,
    keep: (sample, variables) =>
      variables.objectNamespaces?.includes(sample.of.namespaceId ?? "") ===
      true,
    bucketed: true,
    dimensions: ["namespaceId"],
    blocks: {
      sum: {
        fields: ["duration", "activeTime", "rowsRead", "rowsWritten"],
        combine: "sum",
      },
    },
  },
  objectStorage: {
    samples: (state) => state.objectStorage,
    keep: (sample, variables) =>
      variables.objectNamespaces?.includes(sample.of.namespaceId ?? "") ===
      true,
    bucketed: true,
    dimensions: ["namespaceId"],
    blocks: { max: { fields: ["storedBytes"], combine: "max" } },
  },
  databases: {
    samples: (state) => state.databases,
    keep: (sample, variables) =>
      variables.databases?.includes(sample.of.databaseId ?? "") === true,
    bucketed: true,
    dimensions: ["databaseId"],
    blocks: {
      sum: {
        fields: ["readQueries", "writeQueries", "rowsRead", "rowsWritten"],
        combine: "sum",
      },
      quantiles: {
        fields: ["queryBatchTimeMsP50", "queryBatchTimeMsP90"],
        combine: "max",
      },
    },
  },
  databaseSize: {
    samples: (state) => state.databaseSize,
    keep: (sample, variables) =>
      variables.databases?.includes(sample.of.databaseId ?? "") === true,
    bucketed: true,
    dimensions: ["databaseId"],
    blocks: { max: { fields: ["databaseSizeBytes"], combine: "max" } },
  },
  fileStorage: {
    samples: (state) => state.fileStorage,
    keep: (sample, variables) =>
      variables.stores?.includes(sample.of.bucketName ?? "") === true,
    bucketed: true,
    dimensions: ["bucketName"],
    blocks: {
      max: {
        fields: ["payloadSize", "metadataSize", "objectCount"],
        combine: "max",
      },
    },
  },
  fileOperations: {
    samples: (state) => state.fileOperations,
    keep: (sample, variables) =>
      variables.stores?.includes(sample.of.bucketName ?? "") === true,
    bucketed: true,
    dimensions: ["bucketName", "actionType"],
    blocks: { sum: { fields: ["requests"], combine: "sum" } },
  },
};

const refused = (message: string): Response =>
  Response.json({ data: null, errors: [{ message }] });

/** Whether `since` to `until` is a span a dataset answers: both ends, at most 30 days. */
const answerable = (since: string, until: string | undefined) =>
  until !== undefined && Date.parse(until) - Date.parse(since) <= longestMs;

/** The groups `alias` answers from `state` for `variables`, its buckets by the hour or the day. */
const groupsOf = (
  alias: Alias,
  state: AnalyticsState,
  variables: Variables,
  byHour: boolean
) => {
  const [from, to] =
    alias.previous === true
      ? [variables.previousSince, variables.previousUntil ?? ""]
      : [variables.since, variables.until ?? ""];
  const grouped = new Map<string, Record<string, unknown>>();
  for (const sample of alias.samples(state)) {
    const at = Date.parse(sample.at);
    if (
      at < Date.parse(from) ||
      at > Date.parse(to) ||
      !alias.keep(sample, variables)
    ) {
      continue;
    }
    const bucket = byHour
      ? `${sample.at.slice(0, 13)}:00:00Z`
      : sample.at.slice(0, 10);
    const dimensions: Record<string, string> = Object.fromEntries(
      alias.dimensions.map((name) => [name, sample.of[name] ?? ""])
    );
    if (alias.bucketed) {
      dimensions.at = bucket;
    }
    const key = JSON.stringify(dimensions);
    const group = grouped.get(key) ?? {
      ...(Object.keys(dimensions).length === 0 ? {} : { dimensions }),
      ...Object.fromEntries(
        Object.entries(alias.blocks).map(([block, { fields }]) => [
          block,
          Object.fromEntries(fields.map((field) => [field, 0])),
        ])
      ),
    };
    for (const [block, { fields, combine }] of Object.entries(alias.blocks)) {
      const values = z.record(z.string(), z.number()).parse(group[block]);
      for (const field of fields) {
        const value = sample.values[field] ?? 0;
        values[field] =
          combine === "sum"
            ? (values[field] ?? 0) + value
            : Math.max(values[field] ?? 0, value);
      }
      group[block] = values;
    }
    grouped.set(key, group);
  }
  return [...grouped.values()];
};

/**
 * The API's answer to `body`, a GraphQL query of the account `account`
 * names (undefined for one the caller isn't a member of).
 */
export const answerAnalytics = (
  body: unknown,
  account: { analytics: AnalyticsState } | undefined
): Response => {
  const { query, variables } = askedSchema.parse(body);
  if (account === undefined) {
    return refused("not authorized for that account");
  }
  if (
    !answerable(variables.since, variables.until) ||
    !answerable(variables.previousSince, variables.previousUntil)
  ) {
    return refused("query time range is too large");
  }
  const lists = [
    variables.scripts,
    variables.objectNamespaces,
    variables.databases,
    variables.stores,
  ];
  if (lists.some((list) => list?.length === 0)) {
    return refused("an empty list of ids");
  }
  const byHour = query.includes("at: datetimeHour");
  const named = Object.entries(aliases).filter(([alias]) =>
    new RegExp(`\\b${alias}: `, "u").test(query)
  );
  const failing = named
    .map(([alias]) => alias)
    .filter((alias) => account.analytics.failing.has(alias));
  return Response.json({
    data: {
      viewer: {
        accounts: [
          Object.fromEntries(
            named.map(([name, alias]) => [
              name,
              failing.includes(name)
                ? []
                : groupsOf(alias, account.analytics, variables, byHour),
            ])
          ),
        ],
      },
    },
    errors:
      failing.length === 0
        ? null
        : failing.map((alias) => ({
            message: `query time range is too large for ${alias}`,
            path: ["viewer", "accounts", 0, alias],
          })),
  });
};
