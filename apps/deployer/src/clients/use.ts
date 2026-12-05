/**
 * What each client's own Workers and databases used over the last
 * `hostingUseDays`, as Cloudflare's GraphQL Analytics API counts it:
 * one query for every client, however many there are, under the
 * deployer's token (Account Analytics: Read). Each client's core and
 * connect are told apart by their script names in the stage's dispatch
 * namespace, and its databases by their ids, as the deployer recorded
 * them; the client's own requests, CPU time, Durable Object requests and
 * D1 rows come out by those, summed.
 *
 * Cloudflare counts a Durable Object's time, its own SQLite rows and what
 * it stores by namespace, which the deployer doesn't record, and R2 by
 * bucket: none of those is in it. Nothing is stored or kept: each read
 * asks Cloudflare again, and one that fails, a dataset of it too, says
 * so, never a zero.
 */
import { hostingUseDays } from "@grasp-os/shared/deployer/hosting";
import type {
  HostingUse,
  HostingUseRead,
} from "@grasp-os/shared/deployer/hosting";
import { log } from "@grasp-os/shared/log";
import {
  clientsNamespace,
  platformAccountId,
  stageNamed,
} from "@grasp-os/shared/names";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";

import { adminDatabase } from "../db/act.ts";
import { clientResources, clientWorkers } from "../db/schema.ts";
import { deployerApi } from "../deploy/context.ts";
import { errorCode } from "../deploy/errors.ts";

/** How long the read may take: Cloudflare sums a month of samples. */
const readTimeoutMs = 15_000;

/**
 * The span asked, ending now: `hostingUseDays` less a minute, so it stays
 * inside the longest span a dataset answers even when it is measured a
 * moment later than it was asked.
 */
const spanMs = hostingUseDays * 24 * 60 * 60 * 1000 - 60_000;

/** The most groups a dataset answers with: two per client's Workers, well past any number of clients. */
const groupLimit = 10_000;

/** What a filter of every dataset holds: the span asked. */
const span = "datetime_geq: $since, datetime_leq: $until";

/**
 * The query for what is asked, each dataset only when there is something
 * to ask of it (a list of ids is never empty): the Workers' invocations
 * by script in the stage's namespace, every script there for the fleet
 * (matched to clients afterwards), or one client's scripts alone; their
 * Durable Objects' by script (that dataset names no namespace, and
 * staging and production share the account); and D1's by database.
 */
const hostingQuery = ({
  oneClient,
  databases,
}: {
  oneClient: boolean;
  databases: boolean;
}): string => {
  const scripts = oneClient ? "scriptName_in: $scripts, " : "";
  return `query HostingUse($account: string!, $namespace: string!, $scripts: [string!]!, ${databases ? "$databases: [string!]!, " : ""}$since: Time!, $until: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workers: workersInvocationsAdaptive(limit: ${groupLimit}, filter: { dispatchNamespaceName: $namespace, ${scripts}${span} }) {
        dimensions { scriptName }
        sum { requests errors cpuTimeUs }
      }
      objects: durableObjectsInvocationsAdaptiveGroups(limit: ${groupLimit}, filter: { scriptName_in: $scripts, ${span} }) {
        dimensions { scriptName }
        sum { requests }
      }${
        databases
          ? `
      databases: d1AnalyticsAdaptiveGroups(limit: ${groupLimit}, filter: { databaseId_in: $databases, ${span} }) {
        dimensions { databaseId }
        sum { rowsRead rowsWritten }
      }`
          : ""
      }
    }
  }
}`;
};

const byScript = z.object({ scriptName: z.string() });

/** The answer: the one account asked, with each dataset's groups. */
const useAnswer = z.object({
  viewer: z.object({
    accounts: z.tuple([
      z.object({
        workers: z.array(
          z.object({
            dimensions: byScript,
            sum: z.object({
              requests: z.number(),
              errors: z.number(),
              cpuTimeUs: z.number(),
            }),
          })
        ),
        objects: z.array(
          z.object({
            dimensions: byScript,
            sum: z.object({ requests: z.number() }),
          })
        ),
        // Left out of a query with no database to ask.
        databases: z
          .array(
            z.object({
              dimensions: z.object({ databaseId: z.string() }),
              sum: z.object({ rowsRead: z.number(), rowsWritten: z.number() }),
            })
          )
          .default([]),
      }),
    ]),
  }),
});

const nothingUsed = (): HostingUse => ({
  requests: 0,
  errors: 0,
  cpuMs: 0,
  objectRequests: 0,
  rowsRead: 0,
  rowsWritten: 0,
});

/**
 * Every client's hosting use, or client `only`'s alone, as Cloudflare
 * counts it now. A client with no Workers recorded isn't in it; when
 * Cloudflare can't be read, or the deployer's STAGE names no stage, it
 * says so as unread.
 */
export const hostingUse = async (
  env: Env,
  only?: string
): Promise<HostingUseRead> => {
  const stage = stageNamed(env.STAGE);
  if (stage === undefined) {
    return { state: "unread" };
  }
  const db = adminDatabase(env.DB);
  // A client counts while its scripts are there: deployed, and their
  // resources not deleted. Kept, but stopped, it still counts. No list of
  // ids to bind (D1 binds at most 100): every client's, or one's.
  const [workers, databases] = await Promise.all([
    db
      .select({
        clientId: clientWorkers.clientId,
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
      .where(only === undefined ? undefined : eq(clientWorkers.clientId, only)),
    db
      .select({
        clientId: clientResources.clientId,
        databaseId: clientResources.providerId,
      })
      .from(clientResources)
      .where(
        and(
          eq(clientResources.kind, "d1_database"),
          isNotNull(clientResources.providerId),
          isNull(clientResources.deletedAt),
          only === undefined ? undefined : eq(clientResources.clientId, only)
        )
      ),
  ]);
  if (workers.length === 0) {
    return { state: "read", byClient: {} };
  }
  const scriptOwners = new Map(
    workers.map(({ clientId, scriptName }) => [scriptName, clientId])
  );
  const countedClients = new Set(scriptOwners.values());
  // Only the databases of a client that counts.
  const databaseOwners = new Map(
    databases.flatMap(({ clientId, databaseId }) =>
      databaseId === null || !countedClients.has(clientId)
        ? []
        : [[databaseId, clientId]]
    )
  );
  const until = new Date();
  let answer: z.infer<typeof useAnswer>;
  try {
    const api = await deployerApi(env, {
      signal: AbortSignal.timeout(readTimeoutMs),
    });
    answer = await api.graphql(
      hostingQuery({
        oneClient: only !== undefined,
        databases: databaseOwners.size > 0,
      }),
      {
        account: platformAccountId,
        namespace: clientsNamespace(stage),
        scripts: [...scriptOwners.keys()],
        ...(databaseOwners.size > 0
          ? { databases: [...databaseOwners.keys()] }
          : {}),
        since: new Date(until.getTime() - spanMs).toISOString(),
        until: until.toISOString(),
      },
      useAnswer
    );
  } catch (error) {
    log.warn("hosting_use.unread", { error: errorCode(error) });
    return { state: "unread" };
  }
  const byClient = new Map(
    [...countedClients].map((clientId) => [clientId, nothingUsed()])
  );
  /** The use of the client that `owners` says has `key`; undefined for one not asked for. */
  const countOf = (owners: Map<string, string>, key: string) => {
    const clientId = owners.get(key);
    return clientId === undefined ? undefined : byClient.get(clientId);
  };
  const [account] = answer.viewer.accounts;
  for (const { dimensions, sum } of account.workers) {
    const counted = countOf(scriptOwners, dimensions.scriptName);
    if (counted !== undefined) {
      counted.requests += sum.requests;
      counted.errors += sum.errors;
      counted.cpuMs += sum.cpuTimeUs / 1000;
    }
  }
  for (const { dimensions, sum } of account.objects) {
    const counted = countOf(scriptOwners, dimensions.scriptName);
    if (counted !== undefined) {
      counted.objectRequests += sum.requests;
    }
  }
  for (const { dimensions, sum } of account.databases) {
    const counted = countOf(databaseOwners, dimensions.databaseId);
    if (counted !== undefined) {
      counted.rowsRead += sum.rowsRead;
      counted.rowsWritten += sum.rowsWritten;
    }
  }
  return { state: "read", byClient: Object.fromEntries(byClient) };
};
