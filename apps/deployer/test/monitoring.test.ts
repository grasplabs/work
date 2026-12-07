/**
 * An organization's Monitoring read (src/clients/monitoring.ts), through
 * the deployer's interface as its page reads it, from the fake
 * Cloudflare's GraphQL Analytics API (test/cloudflare-analytics.ts): one
 * settings lookup per Worker, then one query a resource, each read or not
 * on its own, never a zero for what failed. The clock stands still at a
 * set time in every test, so each window's whole hours and days are known.
 */
import type { ReadAnswers, ReadQuery } from "@grasp-os/shared/deployer";
import type { MonitoringPeriod } from "@grasp-os/shared/deployer/monitoring";
import { clientsNamespace } from "@grasp-os/shared/names";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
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

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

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

/** The GraphQL Analytics API calls the fake got in this test, each its query and variables. */
const analyticsCalls = () =>
  cloudflare.calls
    .filter(({ path }) => path === "/graphql")
    .map(({ body }) =>
      z
        .object({
          query: z.string(),
          variables: z.record(z.string(), z.unknown()),
        })
        .parse(body)
    );

/** The settings lookups of user Workers the fake got in this test. */
const settingsCalls = () =>
  cloudflare.calls.filter(({ path }) => path.endsWith("/settings"));

/** Ten minutes into the hour `hours` before the one under way: inside a day's and a week's whole hours. */
const hoursBack = (hours: number): string =>
  new Date(
    Math.floor(Date.now() / hourMs) * hourMs - hours * hourMs + 10 * 60_000
  ).toISOString();

/** The hour `at` falls in, as the read keys it. */
const hourOf = (at: string) => `${at.slice(0, 13)}:00:00Z`;

/** Organization `client`'s D1 databases and R2 buckets, as R2's analytics name them: an EU bucket with `eu_` in front. */
const resourcesOf = async (client: PlacedClient) => {
  const rows = await db
    .select({
      kind: clientResources.kind,
      physicalName: clientResources.physicalName,
      providerId: clientResources.providerId,
      jurisdiction: clientResources.jurisdiction,
    })
    .from(clientResources)
    .where(eq(clientResources.clientId, client.clientId));
  return {
    databases: rows.flatMap(({ kind, providerId }) =>
      kind === "d1_database" && providerId !== null ? [providerId] : []
    ),
    buckets: rows.flatMap(({ kind, physicalName, jurisdiction }) =>
      kind === "r2_bucket"
        ? [
            jurisdiction === "default"
              ? physicalName
              : `${jurisdiction}_${physicalName}`,
          ]
        : []
    ),
  };
};

/**
 * Samples of every dataset for `client` at `at`: its core's requests (90
 * that worked, 10 that threw), its connect's, its Workspaces' Durable
 * Object use and storage, and each database and bucket of its own.
 */
const samplesOf = async (client: PlacedClient, at: string) => {
  const { core, connect } = await scriptsOf(client.clientId);
  const { databases, buckets } = await resourcesOf(client);
  const namespace = clientsNamespace(testStage);
  const workspaces = objectNamespaceId(core, "Workspace");
  const speed = { wallTimeP50: 30_000, wallTimeP99: 900_000, cpuTimeP50: 2000 };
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
    values: { requests: 500 },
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
  return { core, connect, databases, buckets };
};

describe("an organization's Monitoring", () => {
  useStoreSecrets({ deployer: deployerToken });
  beforeEach(async () => {
    // A Wednesday afternoon, 25 minutes into its hour.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T14:25:00Z"));
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads each resource in a query of its own, hour by hour, after one settings lookup per Worker, its EU buckets by their analytics name", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor it")
    );
    const at = hoursBack(3);
    const { databases, buckets } = await samplesOf(acme, at);
    const before = {
      analytics: analyticsCalls().length,
      settings: settingsCalls().length,
    };

    const answered = await readMonitoring(acme.clientId, "week");
    if (answered === null) {
      throw new Error("Nothing read");
    }
    const read = answered;

    const hour = hourOf(at);
    const asked = analyticsCalls().slice(before.analytics);
    expect({
      queries: asked
        .map(
          ({ query }) => /query (?<name>\w+)/u.exec(query)?.groups?.name ?? ""
        )
        .toSorted((one, other) => one.localeCompare(other)),
      settings: settingsCalls().length - before.settings,
      eu: buckets.every((name) => name.startsWith("eu_")),
      period: read.period,
      bucket: read.bucket,
      hours: read.buckets.length,
      scripts: read.scripts,
      names: [read.databaseNames, read.storeNames],
      workers: valueOf(read.workers)?.filter(
        ({ status, worker }) => status !== "success" || worker === "connect"
      ),
      speed: valueOf(read.speed)?.filter(({ worker }) => worker === "core"),
      previous: read.previous,
      objects: valueOf(read.objects),
      objectUse: valueOf(read.objectUse),
      objectStorage: valueOf(read.objectStorage),
      database: valueOf(read.databases)?.find(
        ({ database }) => database === "grasp-os-core"
      ),
      files: valueOf(read.fileStorage)?.filter(
        ({ store }) => store === "grasp-os-files"
      ),
      operations: valueOf(read.fileOperations)?.length,
    }).toStrictEqual({
      queries: [
        "Databases",
        "DurableObjects",
        "Files",
        "Workers",
        "WorkersBefore",
      ],
      settings: 2,
      eu: true,
      period: "week",
      bucket: "hour",
      hours: 168,
      scripts: 2,
      names: [
        ["grasp-os-connect", "grasp-os-core"],
        ["grasp-os-audit-archive", "grasp-os-files"],
      ],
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
      speed: [{ at: hour, worker: "core", wallP50: 30, wallP99: 900 }],
      previous: {
        state: "read",
        value: { requests: 0, errors: 0, coreWallP50: null },
      },
      objects: [{ at: hour, worker: "core", kind: "Workspace", requests: 500 }],
      objectUse: [
        {
          at: hour,
          worker: "core",
          kind: "Workspace",
          gbSeconds: 1280,
          activeMs: 10_000,
          rowsRead: 7000,
          rowsWritten: 300,
        },
      ],
      objectStorage: [
        { at: hour, worker: "core", kind: "Workspace", bytes: 5_000_000 },
      ],
      database: {
        at: hour,
        database: "grasp-os-core",
        readQueries: 80,
        writeQueries: 20,
        rowsRead: 12_000,
        rowsWritten: 400,
      },
      files: [
        { at: hour, store: "grasp-os-files", bytes: 3_001_000, objects: 12 },
      ],
      operations: buckets.length,
    });
    expect(databases.length).toBeGreaterThan(0);
  });

  it("reads the buckets of an organization that keeps its data in no jurisdiction by their own names", async () => {
    const plain = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor without a jurisdiction"),
      { jurisdiction: "none" }
    );
    const { buckets } = await samplesOf(plain, hoursBack(3));

    const read = await readMonitoring(plain.clientId, "day");

    expect({
      named: buckets.some((name) => name.startsWith("eu_")),
      stored: valueOf(read?.fileStorage)?.length,
    }).toStrictEqual({ named: false, stored: buckets.length });
  });

  it("reads exactly its whole days for a month, and the 30 days directly before it", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a month")
    );
    const today = Math.floor(Date.now() / dayMs) * dayMs;
    // In the month, and in the month before it.
    await samplesOf(acme, new Date(today - 3 * dayMs + hourMs).toISOString());
    await samplesOf(acme, new Date(today - 40 * dayMs + hourMs).toISOString());
    const before = analyticsCalls().length;

    const read = await readMonitoring(acme.clientId, "month");

    const asked = analyticsCalls().slice(before);
    const spanOf = (name: string) => {
      const variables = asked.find(({ query }) =>
        query.startsWith(`query ${name}(`)
      )?.variables;
      return [String(variables?.since), String(variables?.until)];
    };
    const [since, until] = spanOf("Workers");
    const [previousSince, previousUntil] = spanOf("WorkersBefore");
    expect({
      bucket: read?.bucket,
      days: read?.buckets.length,
      byDay: asked.every(({ query }) => !query.includes("datetimeHour")),
      since,
      until,
      previous: [previousSince, previousUntil],
      requests: valueOf(read?.workers)?.reduce(
        (sum, { requests }) => sum + requests,
        0
      ),
      before: valueOf(read?.previous)?.requests,
    }).toStrictEqual({
      bucket: "day",
      days: 30,
      byDay: true,
      since: new Date(today - 30 * dayMs).toISOString(),
      until: new Date(today - 1000).toISOString(),
      previous: [
        new Date(today - 60 * dayMs).toISOString(),
        new Date(today - 30 * dayMs - 1000).toISOString(),
      ],
      requests: 140,
      before: 140,
    });
  });

  it("reads only its own Workers, stores, databases and buckets, never another organization's or Grasp's own in the same account", async () => {
    const release = await placedRelease("feat(core): monitor its own");
    const acme = await livePlacedClient(cloudflare, release);
    const globex = await livePlacedClient(cloudflare, release);
    // In the day read, and in the day before it.
    for (const at of [hoursBack(3), hoursBack(27)]) {
      // oxlint-disable-next-line no-await-in-loop -- one day after the other
      await samplesOf(acme, at);
      // oxlint-disable-next-line no-await-in-loop -- one day after the other
      await samplesOf(globex, at);
      acme.account.analytics.workers.push({
        at,
        of: { scriptName: "grasp-router", namespace: "", status: "success" },
        values: { requests: 10_000, errors: 0, subrequests: 0, cpuTimeUs: 0 },
      });
    }
    const { databases, buckets } = await resourcesOf(acme);

    const read = await readMonitoring(acme.clientId, "day");

    const total = <Row>(
      sampled: Parameters<typeof valueOf<Row[]>>[0],
      field: (row: Row) => number
    ) => valueOf(sampled)?.reduce((sum, row) => sum + field(row), 0);
    // Each figure as Acme's samples alone make it, in all five queries.
    expect({
      workers: total(read?.workers, (row) => row.requests),
      speed: valueOf(read?.speed)?.length,
      workerSpeed: valueOf(read?.workerSpeed)?.length,
      previous: valueOf(read?.previous)?.requests,
      objects: total(read?.objects, (row) => row.requests),
      objectUse: total(read?.objectUse, (row) => row.rowsRead),
      objectStorage: total(read?.objectStorage, (row) => row.bytes),
      databases: total(read?.databases, (row) => row.rowsRead),
      databaseSize: valueOf(read?.databaseSize)?.length,
      fileStorage: valueOf(read?.fileStorage)?.length,
      fileOperations: total(read?.fileOperations, (row) => row.requests),
    }).toStrictEqual({
      workers: 140,
      speed: 2,
      workerSpeed: 2,
      previous: 140,
      objects: 500,
      objectUse: 7000,
      objectStorage: 5_000_000,
      databases: 12_000 * databases.length,
      databaseSize: databases.length,
      fileStorage: buckets.length,
      fileOperations: 6 * buckets.length,
    });
    expect(databases.length).toBeGreaterThan(0);
    expect(buckets.length).toBeGreaterThan(0);
  });

  it("says the resource Cloudflare refuses can't be read, on its own, while every other still reads", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a refused resource")
    );
    await samplesOf(acme, hoursBack(3));
    acme.account.analytics.failing.add("databases");

    const read = await readMonitoring(acme.clientId, "day");

    expect({
      databases: read?.databases,
      databaseSize: read?.databaseSize,
      workers: read?.workers.state,
      objects: read?.objects.state,
      files: read?.fileStorage.state,
    }).toStrictEqual({
      databases: { state: "unread" },
      databaseSize: { state: "unread" },
      workers: "read",
      objects: "read",
      files: "read",
    });
  });

  it("leaves a dataset Cloudflare fails beside the others' data unread, and logs what Cloudflare said of it", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a dataset failed alone")
    );
    await samplesOf(acme, hoursBack(3));
    acme.account.analytics.failingAlone.add("databaseSize");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

    const read = await readMonitoring(acme.clientId, "day");

    expect({
      databaseSize: read?.databaseSize,
      databases: read?.databases.state,
      files: read?.fileStorage.state,
      logged: warned.mock.calls
        .flat()
        .filter(
          (line) =>
            z.object({ event: z.literal("monitoring.unread") }).safeParse(line)
              .success
        ),
    }).toStrictEqual({
      databaseSize: { state: "unread" },
      databases: "read",
      files: "read",
      logged: [
        {
          event: "monitoring.unread",
          clientId: acme.clientId,
          resource: "databases",
          dataset: "databaseSize",
          message: "too many groups for databaseSize",
        },
      ],
    });
    warned.mockRestore();
  });

  it("leaves its Durable Objects' use unread when a Worker's settings can't be read, and reads the rest", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor without settings")
    );
    await samplesOf(acme, hoursBack(3));
    cloudflare.failNext(({ path }) => path.endsWith("/settings"), 400);

    const read = await readMonitoring(acme.clientId, "day");

    expect({
      objectUse: read?.objectUse.state,
      objectStorage: read?.objectStorage.state,
      objects: valueOf(read?.objects)?.map(({ worker, kind }) => [
        worker,
        kind,
      ]),
      databases: read?.databases.state,
    }).toStrictEqual({
      objectUse: "unread",
      objectStorage: "unread",
      objects: [["core", ""]],
      databases: "read",
    });
  });

  it("counts a Durable Object binding that names its own script as its own", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor a binding that names itself")
    );
    const { core } = await samplesOf(acme, hoursBack(3));
    const script = acme.account.namespaces
      .get(clientsNamespace(testStage))
      ?.get(core);
    const latest = script?.versions.at(-1);
    if (latest === undefined) {
      throw new Error("core has no version");
    }
    latest.metadata = {
      ...latest.metadata,
      bindings: z
        .array(z.record(z.string(), z.unknown()))
        .parse(latest.metadata.bindings)
        .map((binding) =>
          binding.type === "durable_object_namespace"
            ? { ...binding, script_name: core }
            : binding
        ),
    };

    const read = await readMonitoring(acme.clientId, "day");

    expect({
      objects: valueOf(read?.objects)?.map(({ worker, kind }) => [
        worker,
        kind,
      ]),
      objectStorage: valueOf(read?.objectStorage)?.map(({ kind, bytes }) => [
        kind,
        bytes,
      ]),
    }).toStrictEqual({
      objects: [["core", "Workspace"]],
      objectStorage: [["Workspace", 5_000_000]],
    });
  });

  it("says every resource can't be read when Cloudflare refuses every query, never a zero", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): monitor refused queries")
    );
    await samplesOf(acme, hoursBack(3));
    for (let each = 0; each < 5; each += 1) {
      cloudflare.failNext(({ path }) => path === "/graphql", 400);
    }

    const read = await readMonitoring(acme.clientId, "day");

    expect(
      [
        read?.workers,
        read?.speed,
        read?.previous,
        read?.objects,
        read?.objectUse,
        read?.databases,
        read?.fileStorage,
      ].map((each) => each?.state)
    ).toStrictEqual(Array.from({ length: 7 }, () => "unread"));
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
