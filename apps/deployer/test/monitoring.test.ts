/**
 * An organization's Monitoring read (src/clients/monitoring.ts), through
 * the deployer's interface as its page reads it, from the fake
 * Cloudflare's GraphQL Analytics API (test/cloudflare-analytics.ts): one
 * query for every dataset after one settings lookup per Worker, each
 * dataset read or not on its own, never a zero for one that failed.
 */
import type { ReadAnswers, ReadQuery } from "@grasp-os/shared/deployer";
import type { MonitoringPeriod } from "@grasp-os/shared/deployer/monitoring";
import { clientsNamespace } from "@grasp-os/shared/names";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { adminDatabase } from "../src/db/act.ts";
import { clientResources, clients } from "../src/db/schema.ts";
import { accessJwt, mockAccess } from "./access.ts";
import type { Sample } from "./cloudflare-analytics.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { objectNamespaceId } from "./cloudflare-api-workers.ts";
import { testStage } from "./grasp-account.ts";
import { livePlacedClient, placedRelease, scriptsOf } from "./placed.ts";
import type { PlacedClient } from "./placed.ts";
import { useStoreSecrets } from "./secrets-store.ts";

const deployerToken = "test-deployer-token-monitoring-3d81f0";
const cloudflare = mockCloudflareApi(deployerToken);
mockAccess();
const db = adminDatabase(env.DB);

/** Organization `clientId`'s Monitoring over `period`, as its page reads it. */
const readMonitoring = async (
  clientId: string,
  period: MonitoringPeriod = "week"
) => {
  const query: Extract<ReadQuery, { kind: "monitoring" }> = {
    kind: "monitoring",
    clientId,
    period,
  };
  const read = await exports.Deployer.read(
    await accessJwt("staff@grasp.test"),
    query
  );
  if ("refused" in read) {
    throw new Error(`Refused: ${read.refused}`);
  }
  // SAFETY: the deployer answers a monitoring query with its own answer;
  // the loopback binding's type doesn't carry the query's kind through.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return read.answer as ReadAnswers["monitoring"];
};

/** A dataset's rows as read, or undefined for one unread. */
const valueOf = <Value>(
  sampled: { state: "read"; value: Value } | { state: "unread" } | undefined
): Value | undefined => (sampled?.state === "read" ? sampled.value : undefined);

/** How long the span from `from` to `to` is, in milliseconds. */
const spanOf = (from: unknown, to: unknown) =>
  Date.parse(String(to)) - Date.parse(String(from));

/** The GraphQL Analytics API calls the fake got in this test. */
const analyticsCalls = () =>
  cloudflare.calls.filter(({ path }) => path === "/graphql");

/** The settings lookups of user Workers the fake got in this test. */
const settingsCalls = () =>
  cloudflare.calls.filter(({ path }) => path.endsWith("/settings"));

/** The last analytics query's text and variables. */
const lastQuery = () =>
  z
    .object({
      query: z.string(),
      variables: z.record(z.string(), z.unknown()),
    })
    .parse(analyticsCalls().at(-1)?.body);

/** An hour ago, two hours ago, …: a sample's time, inside a day's span. */
const hoursAgo = (hours: number): string =>
  new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

/** Organization `client`'s D1 databases and R2 buckets, as the deployer recorded them. */
const resourcesOf = async (client: PlacedClient) => {
  const rows = await db
    .select({
      kind: clientResources.kind,
      physicalName: clientResources.physicalName,
      providerId: clientResources.providerId,
    })
    .from(clientResources)
    .where(eq(clientResources.clientId, client.clientId));
  return {
    databases: rows.flatMap(({ kind, providerId }) =>
      kind === "d1_database" && providerId !== null ? [providerId] : []
    ),
    buckets: rows.flatMap(({ kind, physicalName }) =>
      kind === "r2_bucket" ? [physicalName] : []
    ),
  };
};

/**
 * Samples of every dataset for `client`, two hours ago: its core's
 * requests (90 that worked, 10 that threw), its connect's, its
 * Workspaces' Durable Object use and storage, and each database and
 * bucket of its own.
 */
const samplesOf = async (client: PlacedClient) => {
  const { core, connect } = await scriptsOf(client.clientId);
  const { databases, buckets } = await resourcesOf(client);
  const at = hoursAgo(2);
  const namespace = clientsNamespace(testStage);
  const workspaces = objectNamespaceId(core, "Workspace");
  const speed = {
    cpuTimeP50: 2000,
    cpuTimeP99: 40_000,
    wallTimeP50: 30_000,
    wallTimeP99: 900_000,
  };
  const worker = (
    scriptName: string,
    status: string,
    requests: number,
    errors: number
  ): Sample => ({
    at,
    of: { scriptName, namespace, status },
    values: {
      requests,
      errors,
      subrequests: requests * 2,
      cpuTimeUs: requests * 3000,
      ...speed,
    },
  });
  const { analytics } = client.account;
  analytics.workers.push(
    worker(core, "success", 90, 0),
    worker(core, "scriptThrewException", 10, 10),
    worker(connect, "success", 40, 0)
  );
  analytics.objects.push({
    at,
    of: { scriptName: core, namespaceId: workspaces },
    values: { requests: 500, errors: 1 },
  });
  analytics.objectUse.push({
    at,
    of: { namespaceId: workspaces },
    values: {
      duration: 1280,
      activeTime: 10_000_000,
      rowsRead: 7000,
      rowsWritten: 300,
    },
  });
  analytics.objectStorage.push({
    at,
    of: { namespaceId: workspaces },
    values: { storedBytes: 5_000_000 },
  });
  for (const databaseId of databases) {
    analytics.databases.push({
      at,
      of: { databaseId },
      values: {
        readQueries: 80,
        writeQueries: 20,
        rowsRead: 12_000,
        rowsWritten: 400,
        queryBatchTimeMsP50: 1.5,
        queryBatchTimeMsP90: 9,
      },
    });
    analytics.databaseSize.push({
      at,
      of: { databaseId },
      values: { databaseSizeBytes: 2_000_000 },
    });
  }
  for (const bucketName of buckets) {
    analytics.fileStorage.push({
      at,
      of: { bucketName },
      values: { payloadSize: 3_000_000, metadataSize: 1000, objectCount: 12 },
    });
    analytics.fileOperations.push({
      at,
      of: { bucketName, actionType: "PutObject" },
      values: { requests: 6 },
    });
  }
  return { core, connect, workspaces, databases, buckets };
};

describe("an organization's Monitoring", () => {
  useStoreSecrets({ deployer: deployerToken });
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("reads every dataset of its own in one query, hour by hour, after one settings lookup per Worker", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor it")
    );
    const { databases, buckets } = await samplesOf(acme);
    const before = {
      analytics: analyticsCalls().length,
      settings: settingsCalls().length,
    };

    const read = await readMonitoring(acme.clientId, "week");

    const hour = `${hoursAgo(2).slice(0, 13)}:00:00Z`;
    const core = valueOf(read?.databases)?.find(
      ({ database }) => database === "grasp-os-core"
    );
    expect({
      analytics: analyticsCalls().length - before.analytics,
      settings: settingsCalls().length - before.settings,
      period: read?.period,
      bucket: read?.bucket,
      // Every hour of the week, a minute short of 7 days.
      hours: (read?.buckets.length ?? 0) >= 168,
      scripts: read?.scripts,
      databaseCount: read?.databaseCount,
      workers: valueOf(read?.workers)?.filter(
        ({ status, worker }) => status !== "success" || worker === "connect"
      ),
      speed: valueOf(read?.speed)?.filter(({ worker }) => worker === "core"),
      objects: valueOf(read?.objects),
      objectUse: valueOf(read?.objectUse),
      objectStorage: valueOf(read?.objectStorage),
      database: core,
      files: valueOf(read?.fileStorage)?.filter(
        ({ store }) => store === "grasp-os-files"
      ),
      operations: valueOf(read?.fileOperations)?.length,
    }).toStrictEqual({
      analytics: 1,
      settings: 2,
      period: "week",
      bucket: "hour",
      hours: true,
      scripts: 2,
      databaseCount: databases.length,
      workers: [
        {
          at: hour,
          worker: "core",
          status: "scriptThrewException",
          requests: 10,
          errors: 10,
          subrequests: 20,
          cpuMs: 30,
        },
        {
          at: hour,
          worker: "connect",
          status: "success",
          requests: 40,
          errors: 0,
          subrequests: 80,
          cpuMs: 120,
        },
      ],
      speed: [
        {
          at: hour,
          worker: "core",
          cpuP50: 2,
          cpuP99: 40,
          wallP50: 30,
          wallP99: 900,
        },
      ],
      objects: [{ at: hour, kind: "Workspace", requests: 500, errors: 1 }],
      objectUse: [
        {
          at: hour,
          kind: "Workspace",
          gbSeconds: 1280,
          activeMs: 10_000,
          rowsRead: 7000,
          rowsWritten: 300,
        },
      ],
      objectStorage: [{ at: hour, kind: "Workspace", bytes: 5_000_000 }],
      database: {
        at: hour,
        database: "grasp-os-core",
        readQueries: 80,
        writeQueries: 20,
        rowsRead: 12_000,
        rowsWritten: 400,
        p50: 1.5,
        p90: 9,
      },
      files: [
        { at: hour, store: "grasp-os-files", bytes: 3_001_000, objects: 12 },
      ],
      operations: buckets.length,
    });
  });

  it("reads a month day by day, a minute short of 30 days, beside the 30 days before it", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a month")
    );
    await samplesOf(acme);

    const read = await readMonitoring(acme.clientId, "month");

    const { query, variables } = lastQuery();
    const day = 24 * 60 * 60 * 1000;
    expect({
      bucket: read?.bucket,
      byDay: query.includes("at: date "),
      // Whole days up to today's start, a minute inside 30 days.
      span:
        spanOf(variables.since, variables.until) <= 30 * day - 60_000 &&
        spanOf(variables.since, variables.until) > 29 * day,
      until: String(variables.until).endsWith("T23:59:59.000Z"),
      before:
        spanOf(variables.previousUntil, variables.since) === 1000 &&
        spanOf(variables.previousSince, variables.previousUntil) ===
          spanOf(variables.since, variables.until),
      previous: read?.previous,
    }).toStrictEqual({
      bucket: "day",
      byDay: true,
      span: true,
      until: true,
      before: true,
      previous: {
        state: "read",
        value: { requests: 0, errors: 0, cpuMs: 0, coreWallP50: null },
      },
    });
  });

  it("says a dataset Cloudflare fails can't be read, on its own, while every other still reads", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a failing dataset")
    );
    await samplesOf(acme);
    acme.account.analytics.failing.add("databases");

    const read = await readMonitoring(acme.clientId, "day");

    expect({
      databases: read?.databases,
      databaseSize: read?.databaseSize.state,
      workers: read?.workers.state,
      objects: read?.objects.state,
    }).toStrictEqual({
      databases: { state: "unread" },
      databaseSize: "read",
      workers: "read",
      objects: "read",
    });
  });

  it("leaves its Durable Objects' use unread when a Worker's settings can't be read, and reads the rest", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor without settings")
    );
    await samplesOf(acme);
    cloudflare.failNext(({ path }) => path.endsWith("/settings"), 400);

    const read = await readMonitoring(acme.clientId, "day");

    expect({
      objectUse: read?.objectUse.state,
      objectStorage: read?.objectStorage.state,
      objects: read?.objects.state,
      databases: read?.databases.state,
      asked: lastQuery().query.includes("durableObjectsPeriodicGroups"),
    }).toStrictEqual({
      objectUse: "unread",
      objectStorage: "unread",
      objects: "read",
      databases: "read",
      asked: false,
    });
  });

  it("says every dataset can't be read when Cloudflare refuses the query, never a zero", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a refused query")
    );
    await samplesOf(acme);
    cloudflare.failNext(({ path }) => path === "/graphql", 400);

    const read = await readMonitoring(acme.clientId, "day");

    expect(
      [
        read?.workers,
        read?.speed,
        read?.objects,
        read?.objectUse,
        read?.databases,
        read?.fileStorage,
      ].every((each) => each?.state === "unread")
    ).toBeTruthy();
  });

  it("has nothing to read of an organization whose Workers are deleted, and asks Cloudflare nothing", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor what is gone")
    );
    await db
      .update(clientResources)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(clientResources.clientId, acme.clientId),
          eq(clientResources.kind, "worker_script")
        )
      );
    const before = analyticsCalls().length;

    const read = await readMonitoring(acme.clientId);

    expect({ read, asked: analyticsCalls().length - before }).toStrictEqual({
      read: null,
      asked: 0,
    });
  });
});
