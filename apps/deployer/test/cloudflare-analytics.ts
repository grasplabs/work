/**
 * The fake Cloudflare API's GraphQL Analytics API (test/cloudflare-api.ts):
 * what an account's datasets hold, as samples a test adds, each at a time,
 * and the answer to the deployer's monitoring query
 * (src/clients/monitoring.ts), read by its variables and by the datasets
 * it names. Each dataset under its alias is filtered by the clauses its
 * own filter in the query names (a clause left out filters nothing, as
 * the API's), each against the variable it names, and to the span the
 * query asks, and summed into its buckets as the API sums them:
 * the hour or the day its `at` asks, with the dimensions the alias groups
 * by. A quantile or a maximum is the largest of the samples in a group.
 *
 * Refused whole, as the API refuses a query: a span longer than 30 days
 * or without an end with HTTP 400, and an empty list of ids (which the
 * deployer never sends: what the API makes of one isn't known) likewise.
 * A dataset a test fails refuses its whole query too, with no data and an
 * error whose path names it, as the API answers a query one of whose
 * datasets it can't serve; one a test fails alone answers null, with
 * such an error, beside the others' data. An R2 bucket in a jurisdiction is named with it
 * in front (`eu_<name>`): samples a test adds are named so, and only a
 * query that asks by that name finds them.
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
  /** The aliases that refuse their whole query. */
  failing: Set<string>;
  /** The aliases it fails on their own: null, with an error naming them, while the rest answer. */
  failingAlone: Set<string>;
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
  failingAlone: new Set(),
});

const variablesSchema = z.object({
  account: z.string(),
  namespace: z.string().optional(),
  scripts: z.array(z.string()).optional(),
  objectNamespaces: z.array(z.string()).optional(),
  databases: z.array(z.string()).optional(),
  stores: z.array(z.string()).optional(),
  since: z.iso.datetime(),
  until: z.iso.datetime().optional(),
});
type Variables = z.infer<typeof variablesSchema>;

const askedSchema = z.object({ query: z.string(), variables: variablesSchema });

/** The longest span a dataset answers. */
const longestMs = 30 * 24 * 60 * 60 * 1000;

/** How a group's values combine: sums add, a quantile or a maximum keeps the largest. */
type Combine = "sum" | "max";

/** One dataset as the query asks it: its samples, and how it groups and answers them. */
interface Alias {
  samples: (state: AnalyticsState) => Sample[];
  /** Whether its groups are by bucket. */
  bucketed: boolean;
  /** The dimensions it groups by, besides its bucket. */
  dimensions: string[];
  /** Its values, by the block they are answered in. */
  blocks: Record<string, { fields: string[]; combine: Combine }>;
}

/** The filter clauses the fake applies, each to the dimension of a sample it filters on. */
const clauses: Record<string, string> = {
  dispatchNamespaceName: "namespace",
  scriptName_in: "scriptName",
  namespaceId_in: "namespaceId",
  databaseId_in: "databaseId",
  bucketName_in: "bucketName",
};

/**
 * What `alias`'s own filter in `query` keeps: a sample that each clause
 * it names lets through, against the variable that clause names (one
 * value, or a list for `_in`).
 */
const filterOf = (
  query: string,
  alias: string,
  variables: Readonly<Record<string, unknown>>
) => {
  const filter =
    new RegExp(
      `\\b${alias}: \\w+\\([^)]*filter: \\{(?<filter>[^}]*)\\}`,
      "u"
    ).exec(query)?.groups?.filter ?? "";
  const applied = [
    ...filter.matchAll(/(?<clause>\w+): \$(?<variable>\w+)/gu),
  ].flatMap(({ groups }) => {
    const dimension = clauses[groups?.clause ?? ""];
    return dimension === undefined
      ? []
      : [{ dimension, value: variables[groups?.variable ?? ""] }];
  });
  return (sample: Sample) =>
    applied.every(({ dimension, value }) => {
      const of = sample.of[dimension];
      return Array.isArray(value) ? value.includes(of) : of === value;
    });
};

const aliases: Record<string, Alias> = {
  workers: {
    samples: (state) => state.workers,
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
    bucketed: true,
    dimensions: ["scriptName"],
    blocks: {
      quantiles: { fields: ["wallTimeP50", "wallTimeP99"], combine: "max" },
    },
  },
  workerSpeed: {
    samples: (state) => state.workers,
    bucketed: false,
    dimensions: ["scriptName"],
    blocks: {
      quantiles: {
        fields: ["wallTimeP50", "wallTimeP99", "cpuTimeP50"],
        combine: "max",
      },
    },
  },
  previous: {
    samples: (state) => state.workers,
    bucketed: false,
    dimensions: ["scriptName"],
    blocks: {
      sum: { fields: ["requests", "errors"], combine: "sum" },
      quantiles: { fields: ["wallTimeP50"], combine: "max" },
    },
  },
  objects: {
    samples: (state) => state.objects,
    bucketed: true,
    dimensions: ["scriptName", "namespaceId"],
    blocks: { sum: { fields: ["requests"], combine: "sum" } },
  },
  objectUse: {
    samples: (state) => state.objectUse,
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
    bucketed: true,
    dimensions: ["namespaceId"],
    blocks: { max: { fields: ["storedBytes"], combine: "max" } },
  },
  databases: {
    samples: (state) => state.databases,
    bucketed: true,
    dimensions: ["databaseId"],
    blocks: {
      sum: {
        fields: ["readQueries", "writeQueries", "rowsRead", "rowsWritten"],
        combine: "sum",
      },
    },
  },
  databaseSize: {
    samples: (state) => state.databaseSize,
    bucketed: true,
    dimensions: ["databaseId"],
    blocks: { max: { fields: ["databaseSizeBytes"], combine: "max" } },
  },
  fileStorage: {
    samples: (state) => state.fileStorage,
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
    bucketed: true,
    dimensions: ["bucketName", "actionType"],
    blocks: { sum: { fields: ["requests"], combine: "sum" } },
  },
};

/** A query refused whole: no data, its errors, with `status`. */
const refused = (
  message: string,
  status = 200,
  path?: readonly (string | number)[]
): Response =>
  Response.json(
    {
      data: null,
      errors: [{ message, ...(path === undefined ? {} : { path }) }],
    },
    { status }
  );

/** Whether `since` to `until` is a span a dataset answers: both ends, at most 30 days. */
const answerable = (since: string, until: string | undefined) =>
  until !== undefined && Date.parse(until) - Date.parse(since) <= longestMs;

/** The groups `alias` answers from `state` for `variables`, its buckets by the hour or the day. */
const groupsOf = (
  alias: Alias,
  state: AnalyticsState,
  variables: Variables,
  keep: (sample: Sample) => boolean,
  byHour: boolean
) => {
  const [from, to] = [variables.since, variables.until ?? ""];
  const grouped = new Map<string, Record<string, unknown>>();
  for (const sample of alias.samples(state)) {
    const at = Date.parse(sample.at);
    if (at < Date.parse(from) || at > Date.parse(to) || !keep(sample)) {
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
  const given = z
    .object({ variables: z.record(z.string(), z.unknown()) })
    .parse(body).variables;
  if (account === undefined) {
    return refused("not authorized for that account");
  }
  if (!answerable(variables.since, variables.until)) {
    return refused("query time range is too large", 400);
  }
  const lists = [
    variables.scripts,
    variables.objectNamespaces,
    variables.databases,
    variables.stores,
  ];
  if (lists.some((list) => list?.length === 0)) {
    return refused("an empty list of ids", 400);
  }
  const byHour = query.includes("at: datetimeHour");
  const named = Object.entries(aliases).filter(([alias]) =>
    new RegExp(`\\b${alias}: `, "u").test(query)
  );
  // One dataset it can't serve refuses the whole query.
  const failing = named.find(([alias]) => account.analytics.failing.has(alias));
  if (failing !== undefined) {
    return refused(`query time range is too large for ${failing[0]}`, 200, [
      "viewer",
      "accounts",
      0,
      failing[0],
    ]);
  }
  const alone = named.filter(([name]) =>
    account.analytics.failingAlone.has(name)
  );
  return Response.json({
    data: {
      viewer: {
        accounts: [
          Object.fromEntries(
            named.map(([name, alias]) => [
              name,
              account.analytics.failingAlone.has(name)
                ? null
                : groupsOf(
                    alias,
                    account.analytics,
                    variables,
                    filterOf(query, name, given),
                    byHour
                  ),
            ])
          ),
        ],
      },
    },
    errors:
      alone.length === 0
        ? null
        : alone.map(([name]) => ({
            message: `too many groups for ${name}`,
            path: ["viewer", "accounts", 0, name],
          })),
  });
};
