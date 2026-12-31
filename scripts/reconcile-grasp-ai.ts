import { readFileSync } from "node:fs";

import { cacheTokensFit, providerTokens } from "@grasp-os/shared/admin-command";
import { z } from "zod";

import { parseModelRef } from "../apps/core/src/models/catalog.ts";
import { frozenListNanos } from "../apps/core/src/models/prices.ts";

const help = `node scripts/reconcile-grasp-ai.ts --sql YYYY-MM
node scripts/reconcile-grasp-ai.ts usage.json provider.json

Save the SELECT results as a JSON array, once per deployment and period.
Use the same UTC months, provider/model names and Grasp AI scope on both
sides. Never apportion a shared invoice. Omit unscoped invoice or usage
records. Keep exports local. Example normalized provider.json

{"usage":[{"period":"2026-12","model":"provider/model","providerRequestId":"abc",
 "inputTokens":100,"outputTokens":5,"cacheReadTokens":60,"cacheWriteTokens":20,
 "cacheWriteHourTokens":10}],
 "invoices":[{"period":"2026-12","model":"provider/model","invoiceNanos":50000}]}

Use one row per provider request (null ID if unavailable). Input includes
cache reads and writes. One-hour writes are a subset of writes. Supply one
actual net invoice amount per period and model, in billionths of a US dollar.
Use [] for missing data. Compare closed months after provider reporting settles.
Totals include all exported rows, even estimates and duplicate IDs. The
comparison counts an ID that any other attempt or provider row in the input
shares as duplicate, and its rows as unmatched. Investigate
duplicates before interpreting totals. A matching invoice total proves nothing
about individual requests. This report never authorizes a customer charge.

"exceptions" lists each Grasp AI attempt to look into, by its local id:
  missingRequest    usage without a reservation (also from before metering)
  missingUsage      a reservation without usage: interrupted, or still running
  incompleteUsage   the recorded counts are an estimate
  refusedButUsed    ended as refused, yet usage exists
  needsReview       complete usage, but its reservation didn't end as reported
  differentUsage    the provider counted something else
  conflictingId     its provider ID is not one request of this period and model
  unmatched         not in the provider's usage for this period and model
"match" is unique only when one local attempt and one provider row in the whole
input share the ID, period and model. Only then does "providerUsage" hold the
provider's counts. For missing or incomplete usage "recoverableListNanos" is
their full list value at the reservation's frozen prices, replacing any
estimate, not adding to it. It is null when they can't be priced exactly.
Nothing is written back. In the admin, staff can settle a unique incompleteUsage
match of the current month at those counts, or release a missingUsage hold once
the provider confirms it billed nothing.
`;

const month = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u);

// Preserve both sides of a partial write and the historical overview rows
// carried forward by 0365. Only Grasp AI can own a reservation, and only
// its random IDs leave the database: nothing says who asked or for what.
export const usageSql = (period: string) => {
  const validatedMonth = month.parse(period);
  return `SELECT
  coalesce(r.period, u.period) AS period, coalesce(r.model, u.model) AS model,
  CASE WHEN u.credential IN ('organization', 'personal') THEN 'customer'
       WHEN r.id IS NOT NULL OR u.feature = 'organization' THEN 'grasp'
       ELSE 'internal' END AS scope,
  CASE WHEN r.id IS NOT NULL OR (u.credential = 'platform' AND u.feature = 'organization')
       THEN coalesce(r.id, u.id) END AS id,
  CASE WHEN NOT json_valid(r.prices) THEN NULL
       WHEN json_type(r.prices, '$.version') = 'integer'
       THEN json_extract(r.prices, '$.version') END AS priceVersion,
  CASE WHEN u.id IS NULL OR u.estimated = 1 THEN r.prices END AS prices,
  r.state, r.provider_request_id AS providerRequestId, coalesce(r.held_nanos, 0) AS heldNanos,
  u.estimated, coalesce(u.cost_nanos, round(u.cost * 1000000000)) AS listNanos,
  coalesce(u.input_tokens, 0) AS inputTokens, coalesce(u.output_tokens, 0) AS outputTokens,
  coalesce(u.cache_read_tokens, 0) AS cacheReadTokens,
  coalesce(u.cache_write_tokens, 0) AS cacheWriteTokens,
  coalesce(r.cache_write_hour_tokens, 0) AS cacheWriteHourTokens
FROM (SELECT * FROM grasp_ai_requests WHERE period = '${validatedMonth}') AS r
FULL OUTER JOIN (SELECT * FROM model_usage WHERE period = '${validatedMonth}') AS u
  ON r.id = u.id AND r.model = u.model
  AND u.credential = 'platform' AND u.feature = 'organization';`;
};

const group = {
  period: month,
  model: z.string().min(1),
};
const count = z.int().nonnegative();
const usage = {
  ...group,
  ...providerTokens,
  providerRequestId: z.string().min(1).nullable(),
};
const localRow = z.strictObject({
  ...usage,
  scope: z.enum(["grasp", "internal", "customer"]),
  id: z.string().min(1).nullable(),
  priceVersion: z.int().nullable(),
  prices: z.string().nullable(),
  state: z.enum(["reported", "review", "pending", "refused"]).nullable(),
  heldNanos: count,
  estimated: z.literal([0, 1]).nullable(),
  listNanos: count.nullable(),
});
const providerRow = z
  .strictObject(usage)
  .refine(cacheTokensFit, "Cache counts must be subsets of input");
const invoice = z.strictObject({ ...group, invoiceNanos: z.int() });
type Local = z.infer<typeof localRow>;
type Provider = z.infer<typeof providerRow>;
type Invoice = z.infer<typeof invoice>;

// Fail on overflow instead of silently rounding an aggregate.
const sum = <T>(rows: T[], value: (row: T) => number) =>
  count.parse(rows.reduce((total, row) => total + value(row), 0));

const totals = (rows: Provider[]) => {
  const inputTokens = sum(rows, (row) => row.inputTokens);
  const cacheReadTokens = sum(rows, (row) => row.cacheReadTokens);
  return {
    rows: rows.length,
    inputTokens,
    outputTokens: sum(rows, (row) => row.outputTokens),
    cacheReadTokens,
    cacheReadShare: inputTokens ? cacheReadTokens / inputTokens : null,
    cacheWriteTokens: sum(rows, (row) => row.cacheWriteTokens),
    cacheWriteHourTokens: sum(rows, (row) => row.cacheWriteHourTokens),
  };
};

const localTotals = (rows: Local[]) => ({
  ...totals(rows),
  listNanos: sum(rows, (row) => row.listNanos ?? 0),
});

const tokenFields = z.object(providerTokens).keyof().options;

type ById = Map<string | null, (Local | Provider)[]>;

/** Who else has this ID, in any period or model: shared, it identifies nothing. */
const sharersOf = (id: string, byId: ById) => {
  const sharing = byId.get(id) ?? [];
  const theirs = sharing.filter((row) => !("scope" in row));
  return {
    theirs,
    duplicate: theirs.length > 1 || sharing.length - theirs.length > 1,
  };
};

// Never infer an identity from matching counts, an invoice or row order.
const matchOf = (row: Local, byId: ById) => {
  if (row.providerRequestId === null) {
    return { match: "missingId" } as const;
  }
  const { theirs, duplicate } = sharersOf(row.providerRequestId, byId);
  const [used] = theirs;
  if (duplicate) {
    return { match: "conflict" } as const;
  }
  if (used === undefined) {
    return { match: "none" } as const;
  }
  return used.period === row.period && used.model === row.model
    ? ({ match: "unique", used } as const)
    : ({ match: "conflict" } as const);
};

const sameCounts = (row: Local, used: Provider) =>
  tokenFields.every((field) => row[field] === used[field]);

/** Of one period and model, whose rows only a unique match pairs. */
const compare = (local: Local[], provider: Provider[], byId: ById) => {
  const found = local.map((row) => ({ row, ...matchOf(row, byId) }));
  const pairs = found.filter((pair) => pair.match === "unique");
  const sameUsage = pairs.filter(({ row, used }) =>
    sameCounts(row, used)
  ).length;
  const ids = new Set(
    [...local, ...provider].flatMap((row) => row.providerRequestId ?? [])
  );
  return {
    sameUsage,
    differentUsage: pairs.length - sameUsage,
    unmatchedLocal: local.length - pairs.length,
    unmatchedProvider: provider.length - pairs.length,
    missingLocalIds: found.filter(({ match }) => match === "missingId").length,
    missingProviderIds: provider.filter((row) => row.providerRequestId === null)
      .length,
    duplicateIds: [...ids].filter((id) => sharersOf(id, byId).duplicate).length,
  };
};

const issueOf = (
  row: Local,
  { match, used }: { match: string; used?: Provider },
  compared: boolean
) => {
  if (row.state === null) {
    return "missingRequest";
  }
  if (row.state === "refused") {
    if (used || row.listNanos !== null) {
      return "refusedButUsed";
    }
    return match === "conflict" ? "conflictingId" : null;
  }
  if (row.listNanos === null) {
    return "missingUsage";
  }
  if (row.estimated === 1) {
    return "incompleteUsage";
  }
  if (row.state !== "reported") {
    return "needsReview";
  }
  if (used) {
    return sameCounts(row, used) ? null : "differentUsage";
  }
  if (match === "conflict") {
    return "conflictingId";
  }
  return compared ? "unmatched" : null;
};

/** What settling with the provider's counts would record. */
const listNanosOf = (row: Local, used: Provider): number | null => {
  const catalog = parseModelRef(row.model)?.catalog;
  return catalog === undefined
    ? null
    : frozenListNanos(catalog, row.prices, used);
};

const countsOf = (row: Provider) => ({
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  cacheReadTokens: row.cacheReadTokens,
  cacheWriteTokens: row.cacheWriteTokens,
  cacheWriteHourTokens: row.cacheWriteHourTokens,
});

const exceptionsOf = (grasp: Local[], byId: ById, compared: boolean) =>
  grasp.flatMap((row) => {
    const found = matchOf(row, byId);
    const issue = issueOf(row, found, compared);
    if (issue === null) {
      return [];
    }
    const { used } = found;
    const recoverable = issue === "missingUsage" || issue === "incompleteUsage";
    return [
      {
        id: row.id,
        issue,
        state: row.state,
        priceVersion: row.priceVersion,
        heldNanos: row.heldNanos,
        providerRequestId: row.providerRequestId,
        match: found.match,
        recordedUsage:
          row.listNanos === null
            ? null
            : { ...countsOf(row), listNanos: row.listNanos },
        providerUsage: used ? countsOf(used) : null,
        recoverableListNanos:
          used && recoverable ? listNanosOf(row, used) : null,
      },
    ];
  });

const summarize = (rows: (Local | Provider | Invoice)[], byId: ById) => {
  const invoices = rows.filter((row) => "invoiceNanos" in row);
  const local = rows.filter((row) => "scope" in row);
  const provider = rows.filter(
    (row): row is Provider => !("scope" in row || "invoiceNanos" in row)
  );
  const grasp = local.filter((row) => row.scope === "grasp");
  const recorded = grasp.filter((row) => row.listNanos !== null);
  const list = localTotals(recorded);
  const invoiceNanos =
    invoices.length === 1 ? (invoices[0]?.invoiceNanos ?? null) : null;
  return {
    period: rows[0]?.period,
    model: rows[0]?.model,
    grasp: {
      ...list,
      reported: localTotals(recorded.filter((row) => row.estimated === 0)),
      estimated: localTotals(recorded.filter((row) => row.estimated === 1)),
      heldNanos: sum(grasp, (row) => row.heldNanos),
      pendingOrAbandoned: grasp.filter((row) => row.state === "pending").length,
      review: grasp.filter((row) => row.state === "review").length,
      refused: grasp.filter((row) => row.state === "refused").length,
      missingRequest: grasp.filter((row) => row.state === null).length,
      missingUsage: grasp.filter(
        (row) => row.state !== "refused" && row.listNanos === null
      ).length,
    },
    excluded: {
      internal: localTotals(local.filter((row) => row.scope === "internal")),
      customer: localTotals(local.filter((row) => row.scope === "customer")),
    },
    provider: totals(provider),
    comparison: compare(recorded, provider, byId),
    invoiceRows: invoices.length,
    invoiceNanos,
    listMinusInvoiceNanos:
      invoiceNanos === null
        ? null
        : z.int().parse(list.listNanos - invoiceNanos),
    exceptions: exceptionsOf(grasp, byId, provider.length > 0),
  };
};

export const reconcile = (database: unknown, provider: unknown) => {
  const local = z.array(localRow).parse(database);
  const { usage: requests, invoices } = z
    .strictObject({
      usage: z.array(providerRow),
      invoices: z.array(invoice),
    })
    .parse(provider);
  const groups = Map.groupBy(
    [...local, ...requests, ...invoices],
    (row) => `${row.period}/${row.model}`
  );
  // Across every period and model: an ID seen twice identifies nothing.
  const byId = Map.groupBy(
    [...local, ...requests],
    (row) => row.providerRequestId
  );
  return [...groups.values()].map((rows) => summarize(rows, byId));
};

const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf-8"));

if (import.meta.main) {
  const [first, second] = process.argv.slice(2);
  if (
    first !== undefined &&
    second !== undefined &&
    process.argv.length === 4
  ) {
    const output =
      first === "--sql"
        ? usageSql(second)
        : JSON.stringify(reconcile(read(first), read(second)), null, 2);
    process.stdout.write(`${output}\n`);
  } else {
    process.stdout.write(help);
    process.exitCode = first === "--help" ? 0 : 1;
  }
}
