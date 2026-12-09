import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { mailIngressRequest } from "@grasp-os/shared/mail-ingress";
import { platformAccountId } from "@grasp-os/shared/names";
import { routerHostKey } from "@grasp-os/shared/router";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { actors } from "../src/actors.ts";
import { alert } from "../src/alerts/alert.ts";
import { applySettings } from "../src/clients/apply.ts";
import { clientGrid } from "../src/clients/grid.ts";
import { getClientSetup } from "../src/clients/setup.ts";
import { cloudflareApi } from "../src/cloudflare/api.ts";
import { queryD1 } from "../src/cloudflare/workers.ts";
import {
  alerts,
  auditEvents,
  clientDeploys,
  clientProvisions,
  clientResources,
  clientRuns,
  clients,
} from "../src/db/schema.ts";
import { episodeOf } from "../src/hosting/attention.ts";
import { clientInventory } from "../src/hosting/inventory.ts";
import {
  deletePlacedClient,
  offboardedClients,
  offboardPlacedClient,
  retentionMs,
  takeBackPlacedClient,
} from "../src/hosting/offboarding.ts";
import { hasBeenLive, provisionOf } from "../src/hosting/operation.ts";
import { getClientHosting } from "../src/hosting/placement.ts";
import { provisioningProgress } from "../src/hosting/progress.ts";
import { reconcileClient } from "../src/hosting/reconcile.ts";
import { stoppedWords } from "../src/hosting/stopped.ts";
import { getProvisioning } from "../src/provision/queries.ts";
import { startingMs } from "../src/runners.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import type { AccountState, ApiCall } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { clientScripts } from "./grasp-account.ts";
import { db, onChannel, staff } from "./hosting.ts";
import {
  deployPlaced,
  livePlacedClient,
  placedClientRecord,
  placedRelease,
  scriptsOf,
} from "./placed.ts";
import { ended, followAdminRuns, hurry } from "./runs.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// Offboarding stops a client, and taking it back provisions it again
// (src/hosting/offboarding.ts, src/hosting/stopped.ts). How it can fail,
// each tried below:
// - an offboarded client acting or costing: its scripts still bound, or
//   holding secrets, or its objects' alarms or sockets doing anything;
// - a tab left open on the release's code: its people's sessions kept;
// - an upload a timed-out attempt still had on its way landing after the
//   stop;
// - its data lost by stopping it: a class its objects need dropped, a
//   tombstoned one among them, or a resource deleted;
// - stopped part way: reachable, or recorded offboarded with a script
//   still live, or unable to finish;
// - taken back as a new client: its databases migrated without a restore
//   point;
// - a take-back that fails part way: not shown, not resumed, or not
//   stoppable again; one refused that records anything, or one beside a
//   deletion.

const token = "test-deployer-token-offboarding-7c2e91";
const cloudflare = mockCloudflareApi(token);
const api = cloudflareApi({ token, retryDelayMs: 0 });

/** The script `name`'s live version on `account`, as the fake API keeps it. */
const liveVersion = (account: AccountState, name: string) => {
  const version = clientScripts(account).get(name)?.versions.at(-1);
  if (version === undefined) {
    throw new Error(`${name} has no version`);
  }
  return version;
};

const metadataSchema = z
  .object({
    main_module: z.string(),
    bindings: z.array(z.object({ name: z.string() }).loose()),
    migrations: z.unknown().optional(),
    code_update_strategy: z.unknown().optional(),
    annotations: z.object({ "workers/tag": z.string() }).loose(),
  })
  .loose();

/** What the script `name` runs now: its tag, bindings and secrets by name, migrations, update and classes. */
const runsNow = (account: AccountState, name: string) => {
  const version = liveVersion(account, name);
  const metadata = metadataSchema.parse(version.metadata);
  const source = version.modules.map(({ content }) => content).join("\n");
  return {
    tag: metadata.annotations["workers/tag"],
    bindings: metadata.bindings.map((binding) => binding.name).toSorted(),
    secrets: [...version.secrets.keys()].toSorted(),
    migrations: metadata.migrations ?? null,
    update: metadata.code_update_strategy ?? null,
    classes: [...source.matchAll(/export class (?<name>\w+)/gu)]
      .map((match) => match.groups?.name ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
  };
};

const loaderSchema = z.custom<WorkerLoader>(
  (value) => typeof value === "object" && value !== null && "get" in value
);

/**
 * Runs, in workerd, what each Durable Object class of a stopped module
 * does with a request, an alarm and a WebSocket message: given a context
 * and an env that record every use, so one that reaches for storage, an
 * alarm or a binding shows.
 */
const harness = `import * as stopped from "./stopped.js";
const recording = (used, path) => new Proxy(() => {}, {
  get: (_, key) => { used.push(path + "." + String(key)); return recording(used, path + "." + String(key)); },
  apply: () => { used.push(path + "()"); return recording(used, path + "()"); },
});
export default {
  async fetch() {
    const classes = {};
    for (const [name, Class] of Object.entries(stopped)) {
      if (name === "default") continue;
      const used = [];
      const object = new Class(recording(used, "ctx"), recording(used, "env"));
      const answer = await object.fetch(new Request("https://object/", { headers: { upgrade: "websocket" } }));
      await object.alarm({ retryCount: 0, isRetry: false });
      const closed = [];
      await object.webSocketMessage({ close: (code, reason) => closed.push([code, reason]), send: () => used.push("socket.send") }, "hello");
      classes[name] = { status: answer.status, words: await answer.text(), used, closed };
    }
    return Response.json(classes);
  },
};
`;

/** The script `name`'s live version on `account`, loaded into workerd as uploaded, with `more` modules beside it. */
const loaded = (
  account: AccountState,
  name: string,
  more: Record<string, string> = {}
) => {
  const version = liveVersion(account, name);
  const { main_module: mainModule } = metadataSchema.parse(version.metadata);
  const loader = loaderSchema.parse(Reflect.get(env, "LOADER"));
  const modules = Object.fromEntries(
    version.modules.map(({ name: module, content }) => [module, content])
  );
  return loader.get(
    `${name}-${version.id}-${Object.keys(more).length}`,
    () => ({
      compatibilityDate: "2026-11-01",
      mainModule: Object.keys(more)[0] ?? mainModule,
      modules: { ...modules, ...more },
    })
  );
};

/** What the script `name`'s live version answers `request`, run in workerd as uploaded. */
const answerOf = async (
  account: AccountState,
  name: string,
  request: Request
) => {
  const response = await loaded(account, name).getEntrypoint().fetch(request);
  return { status: response.status, words: await response.text() };
};

/** What each Durable Object class of the script `name`'s live version does, run in workerd (`harness`). */
const objectsOf = async (account: AccountState, name: string) => {
  const response = await loaded(account, name, { "harness.js": harness })
    .getEntrypoint()
    .fetch("https://harness/");
  return z
    .record(
      z.string(),
      z.object({
        status: z.number(),
        words: z.string(),
        used: z.array(z.string()),
        closed: z.array(z.tuple([z.number(), z.string()])),
      })
    )
    .parse(await response.json());
};

/** Where the router's map sends client `clientId`'s hostname, if anywhere. */
const routedTo = async (clientId: string): Promise<unknown> =>
  await env.ROUTER_HOSTS.get(
    routerHostKey(`${clientId}.${env.CLIENT_DOMAIN}`),
    "json"
  );

/** What the account holds, as names: anything made again shows as a change. */
const holdings = (account: AccountState) => ({
  d1: account.d1.map(({ uuid, name }) => `${name}:${uuid}`).toSorted(),
  buckets: account.buckets.map(({ name }) => name).toSorted(),
  scripts: [...clientScripts(account).keys()].toSorted(),
});

/** Client `clientId`'s status, and when it was offboarded, as the admin records them. */
const statusOf = async (clientId: string) => {
  const [row] = await db
    .select({ status: clients.status, offboardedAt: clients.offboardedAt })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (row === undefined) {
    throw new Error(`No client ${clientId}`);
  }
  return row;
};

/** How often client `clientId`'s audit log has `action`, and the last by whom. */
const audited = async (clientId: string, action: string) => {
  const rows = await db
    .select({ actor: auditEvents.actor })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.clientId, clientId), eq(auditEvents.action, action))
    );
  return { count: rows.length, by: rows.at(-1)?.actor ?? null };
};

/** How often client `clientId`'s audit log has `action`. */
const countOf = async (clientId: string, action: string): Promise<number> => {
  const { count } = await audited(clientId, action);
  return count;
};

/** Takes client `clientId` back as Platform's Offboarded page asks. */
const takeBackAct = async (clientId: string) =>
  await actors.takeBack(env, staff, { kind: "takeBack", clientId });

/** Whether client `clientId` has been live before (`hasBeenLive`). */
const liveOf = async (clientId: string): Promise<boolean> => {
  const operation = await provisionOf(db, clientId);
  return hasBeenLive(operation);
};

/** Whether Platform's Offboarded page lists client `clientId`. */
const listed = async (clientId: string): Promise<boolean> => {
  const offboarded = await offboardedClients(db);
  return offboarded.some((row) => row.clientId === clientId);
};

/** Client `clientId`'s status, and whether it's recorded offboarded. */
const standing = async (clientId: string) => {
  const { status, offboardedAt } = await statusOf(clientId);
  return { status, offboarded: offboardedAt !== null };
};

/** Runs `sql` on client `clientId`'s core database, as the fake API keeps it. */
const coreQuery = async (clientId: string, sql: string) => {
  const [row] = await db
    .select({ uuid: clientResources.providerId })
    .from(clientResources)
    .where(
      and(
        eq(clientResources.clientId, clientId),
        eq(clientResources.role, "d1:grasp-os-core")
      )
    );
  if (row?.uuid === null || row?.uuid === undefined) {
    throw new Error(`${clientId} has no core database`);
  }
  return await queryD1(api, platformAccountId, row.uuid, sql);
};

/** A core whose database has its people's sign-in sessions, and a class a later migration deleted. */
const withSessions = await placedRelease(
  "feat(core): signs people in",
  {
    migrations: {
      "0000_init.sql": "CREATE TABLE sessions (id TEXT PRIMARY KEY);",
    },
  },
  (core) => ({
    ...core,
    durableObjectMigrations: [
      {
        tag: "v1",
        new_sqlite_classes: ["Workspace", "AuditLog", "ModelLedger"],
      },
      { tag: "v2", deleted_classes: ["ModelLedger"] },
    ],
  })
);

/** A later release of the same shape, for a channel that moved on while an organization was offboarded. */
const laterRelease = await placedRelease(
  "feat(core): later",
  {
    migrations: {
      "0000_init.sql": "CREATE TABLE sessions (id TEXT PRIMARY KEY);",
      "0001_people.sql": "CREATE TABLE people (id TEXT);",
    },
  },
  (core) => ({
    ...core,
    durableObjectMigrations: [
      {
        tag: "v1",
        new_sqlite_classes: ["Workspace", "AuditLog", "ModelLedger"],
      },
      { tag: "v2", deleted_classes: ["ModelLedger"] },
    ],
  })
);

/** Whether `call` uploads, or takes secrets off, the script `script`. */
const isUploadOf = (script: string) => (call: ApiCall) =>
  call.method === "PUT" && call.path.endsWith(`/scripts/${script}`);
/** Whether `call` runs the later release's migration. */
const isMigration = (call: ApiCall) =>
  call.path.endsWith("/query") &&
  JSON.stringify(call.body).includes("0001_people.sql");
const isSessionsDelete = (call: ApiCall) =>
  call.path.endsWith("/query") &&
  JSON.stringify(call.body).includes("DELETE FROM sessions");

/** What client `clientId`'s Setup, hosting, progress and grid row show of it. */
const stuckViews = async (clientId: string) => {
  const shown = await getProvisioning(env, clientId);
  const progress = await provisioningProgress(env, clientId);
  const hosting = await getClientHosting(env, clientId);
  const [row] = await clientGrid(env, clientId);
  const setup = await getClientSetup(env, clientId, new Date());
  return {
    phase: shown?.phase,
    stopped: shown?.stopped,
    state: shown?.state,
    progress: { state: progress?.state, code: progress?.code },
    returning: progress?.returning,
    hosting: {
      last: hosting?.state.last,
      error: hosting?.operation?.error,
      run: hosting?.run,
      going: hosting?.going,
    },
    // Its steps while it's taken back: its databases updated, no admins
    // to invite.
    steps: progress?.lines.map(({ id, label }) =>
      id === "storage" ? label : id
    ),
    grid: {
      setup: row?.setup,
      lastDeploy: row?.lastDeploy?.status,
      release: row?.release,
      rollout: row?.rollout,
    },
    deploy: setup?.deploy,
  };
};

/** What `promise` was refused with, as its code, or `done`. */
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error && "code" in error
      ? String(error.code)
      : "thrown";
  }
  return "done";
};

describe("offboarding an organization", () => {
  useStoreSecrets({ deployer: token });

  it("stops it: its address goes first; both scripts bind nothing, hold no secret and keep every class, tombstoned too; its objects answer as stopped and arm nothing; its sessions end", async () => {
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    const before = holdings(client.account);
    await coreQuery(
      client.clientId,
      "INSERT INTO sessions (id) VALUES ('ada'), ('bo');"
    );
    let routedAsSessionsEnd: unknown = "not reached";
    cloudflare.beforeAnswering(isSessionsDelete, async () => {
      routedAsSessionsEnd = await routedTo(client.clientId);
    });
    const callsBefore = cloudflare.calls.length;

    await offboardPlacedClient(env, staff, client.clientId);
    // Again: it's stopped already, and stays so.
    await offboardPlacedClient(env, staff, client.clientId);
    const calls = cloudflare.calls.slice(callsBefore);
    const firstDelete = calls.findIndex(isSessionsDelete);
    const stopped = {
      tag: "stopped",
      bindings: [],
      secrets: [],
      migrations: null,
      update: { mode: "immediate" },
    };
    const { request: mail } = await mailIngressRequest(
      `https://${client.clientId}.${env.CLIENT_DOMAIN}`,
      "router-secret",
      {
        to: `${client.clientId}@mail.grasp.test`,
        from: "someone@example.com",
        raw: new TextEncoder().encode("Subject: Hello\r\n\r\nHello"),
        sentAt: new Date().toISOString(),
      }
    );
    const refused = { status: 503, words: stoppedWords };
    const object = {
      ...refused,
      used: [],
      closed: [[1001, stoppedWords]],
    };
    const [sessions = []] = await coreQuery(
      client.clientId,
      "SELECT id FROM sessions;"
    );

    expect({
      core: runsNow(client.account, scripts.core),
      connect: runsNow(client.account, scripts.connect),
      page: await answerOf(
        client.account,
        scripts.core,
        new Request(`https://${client.clientId}.${env.CLIENT_DOMAIN}/`)
      ),
      mail: await answerOf(client.account, scripts.core, mail),
      connectCall: await answerOf(
        client.account,
        scripts.connect,
        new Request("https://connect/tools", { method: "POST" })
      ),
      objects: await objectsOf(client.account, scripts.core),
      // Both stopped before any session ends.
      stoppedFirst:
        firstDelete >
        Math.max(
          calls.findIndex(isUploadOf(scripts.connect)),
          calls.findIndex(isUploadOf(scripts.core))
        ),
      sessions,
      routedAsSessionsEnd: routedAsSessionsEnd !== null,
      route: await routedTo(client.clientId),
      holdings: holdings(client.account),
      standing: await standing(client.clientId),
    }).toStrictEqual({
      core: {
        ...stopped,
        classes: ["AuditLog", "ModelLedger", "Workspace"],
      },
      connect: {
        ...stopped,
        // The test release's connect has no Durable Object class.
        classes: [],
      },
      page: refused,
      mail: refused,
      connectCall: refused,
      objects: { AuditLog: object, ModelLedger: object, Workspace: object },
      stoppedFirst: true,
      sessions: [],
      routedAsSessionsEnd: false,
      route: null,
      holdings: before,
      standing: { status: "offboarded", offboarded: true },
    });
  });

  it("offboards one placed but never deployed: it has no script to stop and no session to end", async () => {
    const client = await placedClientRecord(cloudflare);
    const callsBefore = cloudflare.calls.length;

    await offboardPlacedClient(env, staff, client.clientId);
    const calls = cloudflare.calls.slice(callsBefore);

    expect({
      uploads: calls.filter(({ method }) => method === "PUT").length,
      queries: calls.filter(({ path }) => path.endsWith("/query")).length,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      uploads: 0,
      queries: 0,
      standing: { status: "offboarded", offboarded: true },
    });
  });

  it.each([
    ["core's upload fails once connect is stopped", "core"],
    ["ending its sessions fails once both are stopped", "sessions"],
  ] as const)(
    "isn't recorded offboarded when %s, though unreachable already, and offboarding again finishes it",
    async (_, failing) => {
      const client = await livePlacedClient(cloudflare, withSessions);
      const scripts = await scriptsOf(client.clientId);
      cloudflare.failNext(
        failing === "core" ? isUploadOf(scripts.core) : isSessionsDelete,
        failing === "core" ? "400-uncoded" : "statement-failed"
      );

      const first = await codeOf(
        offboardPlacedClient(env, staff, client.clientId)
      );
      const partWay = {
        first: first === "done" ? "done" : "failed",
        connect: runsNow(client.account, scripts.connect).tag,
        core: runsNow(client.account, scripts.core).tag,
        routed: (await routedTo(client.clientId)) !== null,
        standing: await standing(client.clientId),
      };
      await offboardPlacedClient(env, staff, client.clientId);

      expect({
        partWay,
        connect: runsNow(client.account, scripts.connect).tag,
        core: runsNow(client.account, scripts.core).tag,
        route: await routedTo(client.clientId),
        standing: await standing(client.clientId),
      }).toStrictEqual({
        partWay: {
          first: "failed",
          connect: "stopped",
          core: failing === "core" ? withSessions : "stopped",
          routed: false,
          standing: { status: "active", offboarded: false },
        },
        connect: "stopped",
        core: "stopped",
        route: null,
        standing: { status: "offboarded", offboarded: true },
      });
    }
  );

  it("waits, before stopping it, for an upload a timed-out attempt still has on its way: it can't land after the stop", async () => {
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    // An attempt that timed out sent core's upload, marked on its
    // operation, and it hasn't landed yet.
    await db
      .update(clientProvisions)
      .set({
        sending: JSON.stringify({
          "timed-out#1": { change: 1, at: Date.now(), script: scripts.core },
        }),
      })
      .where(eq(clientProvisions.clientId, client.clientId));
    const offboarding = offboardPlacedClient(env, staff, client.clientId);
    // Unreachable at once, but nothing stopped while the upload's away.
    await vi.waitFor(async () => {
      await expect(routedTo(client.clientId)).resolves.toBeNull();
    });
    const waiting = runsNow(client.account, scripts.core).tag;
    // It lands, as the release's upload, and its mark clears.
    const version = liveVersion(client.account, scripts.core);
    clientScripts(client.account)
      .get(scripts.core)
      ?.versions.push({ ...version, id: crypto.randomUUID() });
    await db
      .update(clientProvisions)
      .set({ sending: "{}" })
      .where(eq(clientProvisions.clientId, client.clientId));
    await offboarding;

    expect({
      waiting,
      core: runsNow(client.account, scripts.core).tag,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      waiting: withSessions,
      core: "stopped",
      standing: { status: "offboarded", offboarded: true },
    });
  });

  it("changes nothing more once another runner took the client as it waited for uploads to settle", async () => {
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    await db
      .update(clientProvisions)
      .set({
        sending: JSON.stringify({
          "timed-out#1": { change: 1, at: Date.now(), script: scripts.core },
        }),
      })
      .where(eq(clientProvisions.clientId, client.clientId));
    const offboarding = codeOf(
      offboardPlacedClient(env, staff, client.clientId)
    );
    await vi.waitFor(async () => {
      await expect(routedTo(client.clientId)).resolves.toBeNull();
    });
    // Its claim read as gone meanwhile, and another runner took it.
    await db
      .update(clientRuns)
      .set({ runId: "another-runner" })
      .where(eq(clientRuns.clientId, client.clientId));
    await db
      .update(clientProvisions)
      .set({ sending: "{}" })
      .where(eq(clientProvisions.clientId, client.clientId));

    expect({
      offboarding: await offboarding,
      core: runsNow(client.account, scripts.core).tag,
      connect: runsNow(client.account, scripts.connect).tag,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      offboarding: "client_busy",
      core: withSessions,
      connect: withSessions,
      standing: { status: "active", offboarded: false },
    });
  });
});

describe("whether an organization has been live before", () => {
  useStoreSecrets({ deployer: token });

  it("is no for a first setup, going or stopped part way after its uploads, and yes once it completed and after any later release", async () => {
    await onChannel(withSessions);
    const stopped = await placedClientRecord(cloudflare);
    // Its first setup stops at its probe, after both uploads.
    stopped.core.coreProbe = { asClient: "someone-else" };
    const failedFirst = await codeOf(
      deployPlaced(stopped.clientId, withSessions)
    );
    const stoppedScripts = await scriptsOf(stopped.clientId);
    const uploaded = runsNow(stopped.account, stoppedScripts.core).tag;
    const fresh = await placedClientRecord(cloudflare);
    const before = await liveOf(fresh.clientId);
    // Asked while its first setup uploads its core.
    let going: boolean | null = null;
    cloudflare.beforeAnswering(
      (call) =>
        call.method === "PUT" &&
        call.path.endsWith(`/scripts/grasp-${fresh.deploymentId}-core`),
      async () => {
        going = await liveOf(fresh.clientId);
      }
    );
    await deployPlaced(fresh.clientId, withSessions);
    const setUp = await liveOf(fresh.clientId);
    await deployPlaced(fresh.clientId, laterRelease);

    expect({
      none: before,
      going,
      failedFirst: {
        failed: failedFirst !== "done",
        uploaded,
        live: await liveOf(stopped.clientId),
      },
      setUp,
      released: await liveOf(fresh.clientId),
    }).toStrictEqual({
      none: false,
      going: false,
      failedFirst: { failed: true, uploaded: withSessions, live: false },
      setUp: true,
      released: true,
    });
  });
});

/** Once provisioning run `id` ended, its step's retries made due until then: how it ended. */
const hurriedToEnd = async (id: string) =>
  await vi.waitFor(
    async () => {
      await hurry(adminWorkflows.provisionPlacedClient, id);
      return await ended(adminWorkflows.provisionPlacedClient, id, 200);
    },
    { timeout: 20_000, interval: 50 }
  );

/** A live client on `withSessions`, offboarded, its channel on `withSessions`. */
const offboardedClient = async () => {
  await onChannel(withSessions);
  const client = await livePlacedClient(cloudflare, withSessions);
  const scripts = await scriptsOf(client.clientId);
  // Its secrets by name as it ran, for a take-back to give back.
  const secrets = {
    core: runsNow(client.account, scripts.core).secrets,
    connect: runsNow(client.account, scripts.connect).secrets,
  };
  await offboardPlacedClient(env, staff, client.clientId);
  return { client, scripts, secrets };
};

describe("taking an organization back", () => {
  useStoreSecrets({ deployer: token });

  it("provisions it again onto its channel's release, snapshotting its databases before migrating them, as one live before; it's active once that's done", async () => {
    const { client, scripts, secrets } = await offboardedClient();
    const before = holdings(client.account);
    // Its channel moved on while it was offboarded, to a release with a
    // migration its database hasn't had.
    await onChannel(laterRelease);
    const callsBefore = cloudflare.calls.length;

    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    const going = await standing(client.clientId);
    const run = await ended(adminWorkflows.provisionPlacedClient, runId);
    const calls = cloudflare.calls.slice(callsBefore);
    const bookmark = calls.findIndex(({ path }) =>
      path.endsWith("/time_travel/bookmark")
    );
    const migration = calls.findIndex(
      (call) =>
        call.path.endsWith("/query") &&
        JSON.stringify(call.body).includes("0001_people.sql")
    );
    const core = runsNow(client.account, scripts.core);

    expect({
      going,
      takenBack: await audited(client.clientId, "client.take_back"),
      run: run.status,
      snapshotFirst: bookmark !== -1 && bookmark < migration,
      core: { tag: core.tag, secrets: core.secrets },
      connect: {
        tag: runsNow(client.account, scripts.connect).tag,
        secrets: runsNow(client.account, scripts.connect).secrets,
      },
      routed: (await routedTo(client.clientId)) !== null,
      holdings: holdings(client.account),
      standing: await standing(client.clientId),
    }).toStrictEqual({
      going: { status: "provisioning", offboarded: false },
      takenBack: { count: 1, by: staff.email },
      run: "complete",
      snapshotFirst: true,
      // Every secret it had before it was offboarded, by name, given back.
      core: { tag: laterRelease, secrets: secrets.core },
      connect: { tag: laterRelease, secrets: secrets.connect },
      routed: true,
      holdings: before,
      standing: { status: "active", offboarded: false },
    });
  });

  it("shows one that fails part way as stopped on its Setup, as provisioning; Retry now completes it, and the reconciler resumes it as any", async () => {
    const { client, scripts } = await offboardedClient();
    const failOnce = async () => {
      cloudflare.failNext(isUploadOf(scripts.core), "400-uncoded");
      const runId = await takeBackPlacedClient(env, staff, client.clientId);
      return await ended(adminWorkflows.provisionPlacedClient, runId);
    };

    const failed = await failOnce();
    const shown = await getProvisioning(env, client.clientId);
    const setup = {
      run: failed.status,
      phase: shown?.phase,
      returning: shown?.state.setup === "returning",
      standing: await standing(client.clientId),
      listed: await listed(client.clientId),
    };
    // Retry now, as its Setup asks.
    const retried = await actors.retryProvisioning(env, staff, {
      kind: "retryProvisioning",
      clientId: client.clientId,
    });
    if (retried.runId === null) {
      throw new Error(`Retry refused: ${retried.refused}`);
    }
    await ended(adminWorkflows.provisionPlacedClient, retried.runId);

    expect({
      setup,
      core: runsNow(client.account, scripts.core).tag,
      routed: (await routedTo(client.clientId)) !== null,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      setup: {
        run: "errored",
        phase: "failed",
        returning: true,
        standing: { status: "provisioning", offboarded: false },
        listed: false,
      },
      core: withSessions,
      routed: true,
      standing: { status: "active", offboarded: false },
    });
  });

  it("is resumed by the reconciler when it stops for something passing, as a failed setup is, and completes", async () => {
    const { client, scripts } = await offboardedClient();
    // Its core's database doesn't answer yet: passing.
    client.core.coreProbe = { down: ["DB"] };
    const first = await takeBackPlacedClient(env, staff, client.clientId);
    // Its step's own retries spent first, then the run ends.
    const failed = await hurriedToEnd(first);
    const shown = await getProvisioning(env, client.clientId);
    const phase = shown?.phase;
    client.core.coreProbe = undefined;

    const reconciled = await reconcileClient(env, client.clientId);
    const [claim] = await db
      .select({ runId: clientRuns.runId })
      .from(clientRuns)
      .where(eq(clientRuns.clientId, client.clientId));
    const resumed = await ended(
      adminWorkflows.provisionPlacedClient,
      claim?.runId ?? ""
    );

    expect({
      failed: failed.status,
      phase,
      reconciled,
      resumed: resumed.status,
      core: runsNow(client.account, scripts.core).tag,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      failed: "errored",
      phase: "failed",
      reconciled: "resumed",
      resumed: "complete",
      core: withSessions,
      standing: { status: "active", offboarded: false },
    });
  });

  it("is stopped again by offboarding it again once it failed: stopped scripts with no secret, no route, no session", async () => {
    const { client, scripts } = await offboardedClient();
    cloudflare.failNext(isUploadOf(scripts.core), "400-uncoded");
    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    await ended(adminWorkflows.provisionPlacedClient, runId);
    // Connect went up on its release before core's upload failed.
    const partWay = runsNow(client.account, scripts.connect).tag;
    await coreQuery(
      client.clientId,
      "INSERT INTO sessions (id) VALUES ('ada');"
    );

    await offboardPlacedClient(env, staff, client.clientId);
    const [sessions = []] = await coreQuery(
      client.clientId,
      "SELECT id FROM sessions;"
    );
    const stoppedNow = (name: string) => {
      const { tag, bindings, secrets } = runsNow(client.account, name);
      return { tag, bindings, secrets };
    };

    expect({
      partWay,
      core: stoppedNow(scripts.core),
      connect: stoppedNow(scripts.connect),
      route: await routedTo(client.clientId),
      sessions,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      partWay: withSessions,
      core: { tag: "stopped", bindings: [], secrets: [] },
      connect: { tag: "stopped", bindings: [], secrets: [] },
      route: null,
      sessions: [],
      standing: { status: "offboarded", offboarded: true },
    });
  });

  it("resumes one whose run never started after its claim, a failed change of it from before offboarding shown nowhere: its Setup, hosting and the grid say it stopped, and the reconciler completes it", async () => {
    await onChannel(withSessions);
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    // Live, a settings apply of it failed, and then it was offboarded.
    cloudflare.failNext(isUploadOf(scripts.core), "400-uncoded");
    const applied = await applySettings(env, staff, client.clientId);
    await ended(adminWorkflows.applyClient, applied);
    const failedBefore = await provisionOf(db, client.clientId);
    await offboardPlacedClient(env, staff, client.clientId);
    // And a rollout's deploy of it had failed before that.
    const deployed = {
      releaseId: withSessions,
      runId: "before-offboarding",
      status: "failed" as const,
      error: "probe_release_mismatch",
      startedAt: new Date(),
    };
    await db
      .insert(clientDeploys)
      .values({ clientId: client.clientId, ...deployed })
      .onConflictDoUpdate({ target: clientDeploys.clientId, set: deployed });
    // Its take-back's batch lands, and its run never starts: an isolate
    // that died right after it.
    let held = true;
    const never = Promise.withResolvers<undefined>();
    await using _runs = followAdminRuns(async () => {
      if (held) {
        await never.promise;
      }
    });
    void takeBackPlacedClient(env, staff, client.clientId);
    await vi.waitFor(async () => {
      const now = await standing(client.clientId);
      expect(now.status).toBe("provisioning");
    });
    // A minute on, its claim no run took is gone.
    await db
      .update(clientRuns)
      .set({ claimedAt: new Date(Date.now() - 2 * startingMs) })
      .where(eq(clientRuns.clientId, client.clientId));
    const stuck = await stuckViews(client.clientId);

    held = false;
    const reconciled = await reconcileClient(env, client.clientId);
    const [claim] = await db
      .select({ runId: clientRuns.runId })
      .from(clientRuns)
      .where(eq(clientRuns.clientId, client.clientId));
    const run = await ended(
      adminWorkflows.provisionPlacedClient,
      claim?.runId ?? ""
    );
    const live = await provisioningProgress(env, client.clientId);

    expect({
      failedBefore: failedBefore?.status,
      ...stuck,
      returning: [stuck.returning, live?.returning],
      reconciled,
      run: run.status,
      core: runsNow(client.account, scripts.core).tag,
      standing: await standing(client.clientId),
      // Live again, its steps read as its setup's.
      lines: live?.lines.map(({ label }) => label).slice(1, 2),
      admins: live?.lines.at(-1)?.id,
    }).toStrictEqual({
      failedBefore: "failed",
      phase: "failed",
      // Its own change, from no step, its run gone: nothing of the apply.
      stopped: { step: "validated", error: "run_gone" },
      state: {
        live: false,
        setup: "returning",
        last: { state: "running", step: null },
      },
      // Lost before its first step, as any attempt that never ran.
      progress: { state: "needs_attention", code: "attempt_lost: validated" },
      returning: [true, false],
      hosting: {
        last: { state: "running", step: null },
        error: null,
        run: "gone",
        going: false,
      },
      steps: [
        "reserve",
        "Updating its databases",
        "install",
        "reachable",
        "publish",
      ],
      grid: {
        setup: { state: "stopped" },
        lastDeploy: "running",
        release: null,
        rollout: {
          failed: null,
          retried: null,
          behind: 0,
          channelStopped: null,
        },
      },
      deploy: null,
      reconciled: "resumed",
      run: "complete",
      core: withSessions,
      standing: { status: "active", offboarded: false },
      lines: ["Creating its databases and file storage"],
      admins: "admins",
    });
  });

  it("takes a restore point of its own before migrating, taken back onto the release a failed take-back of it was on", async () => {
    const { client } = await offboardedClient();
    await onChannel(laterRelease);
    // Its first take-back stops at its migration, after its restore point.
    cloudflare.failNext(isMigration, "400-uncoded");
    const first = await takeBackPlacedClient(env, staff, client.clientId);
    await ended(adminWorkflows.provisionPlacedClient, first);
    const stoppedAt = await provisionOf(db, client.clientId);
    // Offboarded again, then taken back onto that release once more.
    await offboardPlacedClient(env, staff, client.clientId);
    const callsBefore = cloudflare.calls.length;

    const second = await takeBackPlacedClient(env, staff, client.clientId);
    const run = await ended(adminWorkflows.provisionPlacedClient, second);
    const calls = cloudflare.calls.slice(callsBefore);
    const bookmark = calls.findIndex(({ path }) =>
      path.endsWith("/time_travel/bookmark")
    );
    const migration = calls.findIndex(isMigration);
    const after = await provisionOf(db, client.clientId);

    expect({
      stoppedAt: { status: stoppedAt?.status, release: stoppedAt?.releaseId },
      run: run.status,
      snapshotFirst: bookmark !== -1 && bookmark < migration,
      change: after?.change,
    }).toStrictEqual({
      stoppedAt: { status: "failed", release: laterRelease },
      run: "complete",
      snapshotFirst: true,
      change: (stoppedAt?.change ?? 0) + 1,
    });
  });

  it("tells, once it's taken back, that its take-back told as needing a person is over", async () => {
    const { client } = await offboardedClient();
    // Told as needing a person, on no channel: its recovery reaches nobody.
    await alert(db, {
      kind: "setup_needs_person",
      clientId: client.clientId,
      reason: "stuck",
      since: 0,
    });
    const kept = async () =>
      await db
        .select({ failing: alerts.failing })
        .from(alerts)
        .where(eq(alerts.key, `setup:${client.clientId}`))
        .get();
    const before = await kept();

    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    await ended(adminWorkflows.provisionPlacedClient, runId);

    expect({ before, after: await kept() }).toStrictEqual({
      before: { failing: true },
      after: undefined,
    });
  });

  it("starts the episode its automatic retries count from at its take-back, not at its first setup", async () => {
    const { client } = await offboardedClient();
    client.core.coreProbe = { down: ["DB"] };
    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    await hurriedToEnd(runId);
    const [takenBack] = await db
      .select({ at: auditEvents.at })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.clientId, client.clientId),
          eq(auditEvents.action, "client.take_back")
        )
      );
    const episode = await episodeOf(db, client.clientId);

    expect({
      startedAt: episode.startedAt.getTime(),
      attempts: episode.attempts,
    }).toStrictEqual({
      startedAt: takenBack?.at.getTime(),
      attempts: 0,
    });
  });

  it("resumes a failed take-back onto the same release as its own: running, its error cleared, as soon as it starts", async () => {
    const { client, scripts } = await offboardedClient();
    cloudflare.failNext(isUploadOf(scripts.core), "400-uncoded");
    const first = await takeBackPlacedClient(env, staff, client.clientId);
    await ended(adminWorkflows.provisionPlacedClient, first);
    let atStart: unknown = "not started";
    await using _runs = followAdminRuns(async () => {
      const operation = await provisionOf(db, client.clientId);
      atStart = {
        status: operation?.status,
        error: operation?.error,
        runId: operation?.runId,
      };
    });

    const retried = await actors.retryProvisioning(env, staff, {
      kind: "retryProvisioning",
      clientId: client.clientId,
    });
    if (retried.runId === null) {
      throw new Error(`Retry refused: ${retried.refused}`);
    }
    await ended(adminWorkflows.provisionPlacedClient, retried.runId);

    expect(atStart).toStrictEqual({
      status: "running",
      error: null,
      runId: retried.runId,
    });
  });

  it("refuses one that isn't offboarded, was never live, whose retention is over or deletion began, or whose release can't go, recording nothing", async () => {
    const { client } = await offboardedClient();
    const live = await livePlacedClient(cloudflare, withSessions);
    const neverLive = await placedClientRecord(cloudflare);
    await offboardPlacedClient(env, staff, neverLive.clientId);
    const { offboardedAt } = await statusOf(client.clientId);
    if (offboardedAt === null) {
      throw new Error(`${client.clientId} wasn't offboarded`);
    }
    const over = await codeOf(
      takeBackPlacedClient(
        env,
        staff,
        client.clientId,
        new Date(offboardedAt.getTime() + retentionMs)
      )
    );
    const deleting = await offboardedClient();
    await db
      .update(clientResources)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(clientResources.clientId, deleting.client.clientId),
          eq(clientResources.role, "worker:grasp-os-connect")
        )
      );
    // Its channel's release reads an older config than the admin writes.
    const older = await placedRelease("feat(core): before this config", {
      coreConfigShape: coreConfigShape - 1,
    });
    await onChannel(older);
    const cannotGo = await takeBackAct(client.clientId);
    const refusals = {
      live: await takeBackAct(live.clientId),
      neverLive: await takeBackAct(neverLive.clientId),
      begun: await takeBackAct(deleting.client.clientId),
    };
    // Counted once every refusal was made.
    const recorded = await Promise.all(
      [
        client.clientId,
        live.clientId,
        neverLive.clientId,
        deleting.client.clientId,
      ].map(async (id) => await countOf(id, "client.take_back"))
    );

    expect({
      ...refusals,
      over,
      cannotGo,
      recorded,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      live: { runId: null, refused: "not_offboarded" },
      neverLive: { runId: null, refused: "nothing_deployed" },
      over: "retention_over",
      begun: { runId: null, refused: "retention_over" },
      cannotGo: { runId: null, refused: "release_older_than_config" },
      recorded: [0, 0, 0, 0],
      standing: { status: "offboarded", offboarded: true },
    });
  });

  it("refuses one that is being deleted, and a deletion of one being taken back: neither goes on beside the other", async () => {
    const deleting = await offboardedClient();
    const { offboardedAt } = await statusOf(deleting.client.clientId);
    if (offboardedAt === null) {
      throw new Error(`${deleting.client.clientId} wasn't offboarded`);
    }
    // Taking it back as the deletion deletes its first script, with the
    // last moment of its retention: the deletion holds it.
    let duringDeletion = "not reached";
    cloudflare.beforeAnswering(
      (call) =>
        call.method === "DELETE" &&
        call.path.endsWith(`/scripts/${deleting.scripts.connect}`),
      async () => {
        duringDeletion = await codeOf(
          takeBackPlacedClient(
            env,
            staff,
            deleting.client.clientId,
            new Date(offboardedAt.getTime() + retentionMs - 1)
          )
        );
      }
    );
    await deletePlacedClient(env, staff, deleting.client.clientId, {
      exportConfirmed: true,
      now: new Date(offboardedAt.getTime() + retentionMs),
    });
    const taking = await offboardedClient();
    // Deleting it as its take-back uploads its connect: it's provisioning.
    let duringTakeBack = "not reached";
    cloudflare.beforeAnswering(isUploadOf(taking.scripts.connect), async () => {
      duringTakeBack = await codeOf(
        deletePlacedClient(env, staff, taking.client.clientId, {
          exportConfirmed: true,
          now: new Date(Date.now() + 2 * retentionMs),
        })
      );
    });
    const runId = await takeBackPlacedClient(
      env,
      staff,
      taking.client.clientId
    );
    const run = await ended(adminWorkflows.provisionPlacedClient, runId);
    const inventory = await clientInventory(db, taking.client.clientId);

    expect({
      duringDeletion,
      deleting: await standing(deleting.client.clientId),
      duringTakeBack,
      run: run.status,
      takenDeleted: inventory.filter(({ deletedAt }) => deletedAt !== null)
        .length,
      taking: await standing(taking.client.clientId),
    }).toStrictEqual({
      duringDeletion: "already_running",
      deleting: { status: "offboarded", offboarded: true },
      duringTakeBack: "not_offboarded",
      run: "complete",
      takenDeleted: 0,
      taking: { status: "active", offboarded: false },
    });
  });
});

describe("what a live organization's operation shows", () => {
  useStoreSecrets({ deployer: token });

  it("shows a settings apply that failed as needing a look, at the step it failed, not as ready", async () => {
    await onChannel(withSessions);
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    cloudflare.failNext(isUploadOf(scripts.core), "400-uncoded");
    const runId = await applySettings(env, staff, client.clientId);
    await ended(adminWorkflows.applyClient, runId);
    const progress = await provisioningProgress(env, client.clientId);

    expect({
      state: progress?.state,
      failed: progress?.lines
        .filter(({ state }) => state !== "done")
        .map(({ id, state }) => `${id}: ${state}`),
    }).toStrictEqual({
      state: "needs_attention",
      failed: ["install: failed", "reachable: waiting", "publish: waiting"],
    });
  });
});
