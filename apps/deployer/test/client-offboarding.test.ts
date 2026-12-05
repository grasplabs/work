import type { OffboardedClient } from "@grasp-os/shared/deployer/hosting";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { mailIngressRequest } from "@grasp-os/shared/mail-ingress";
import { platformAccountId } from "@grasp-os/shared/names";
import { routerHostKey } from "@grasp-os/shared/router";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { actors } from "../src/actors.ts";
import { cloudflareApi } from "../src/cloudflare/api.ts";
import { queryD1 } from "../src/cloudflare/workers.ts";
import { auditEvents, clientResources, clients } from "../src/db/schema.ts";
import { clientInventory } from "../src/hosting/inventory.ts";
import {
  deletePlacedClient,
  offboardedClients,
  offboardPlacedClient,
  retentionMs,
  takeBackPlacedClient,
} from "../src/hosting/offboarding.ts";
import { stoppedWords } from "../src/hosting/stopped.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import type { AccountState, ApiCall } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { clientScripts } from "./grasp-account.ts";
import { db, onChannel, staff } from "./hosting.ts";
import {
  livePlacedClient,
  placedClientRecord,
  placedRelease,
  scriptsOf,
} from "./placed.ts";
import { ended, followAdminRuns, hurry, wrapBindingOf } from "./runs.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// Offboarding stops a client, and taking it back deploys it again
// (src/hosting/offboarding.ts, src/hosting/stopped.ts). How it can fail,
// each tried below:
// - an offboarded client acting or costing: its scripts still bound, or
//   holding secrets, or its objects' alarms or sockets doing anything;
// - a tab left open on the release's code: its people's sessions kept;
// - its data lost by stopping it: a class its objects need dropped, a
//   tombstoned one among them, or a resource deleted;
// - stopped part way: recorded offboarded with a script still live, or
//   unable to finish;
// - taken back onto an old release, left active and stopped by a
//   refusal, or taken back beside a deletion or another run.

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

/** Whether Platform's Offboarded page lists client `clientId`. */
const listed = async (
  clientId: string
): Promise<OffboardedClient | undefined> => {
  const offboarded = await offboardedClients(env);
  return offboarded.find((row) => row.clientId === clientId);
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
  { migrations: { "0000_init.sql": "CREATE TABLE sessions (id TEXT);" } },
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

/** `binding` with its member `name` answered by `member`, and every other as it is. */
const withMember = <Binding extends object>(
  binding: Binding,
  name: keyof Binding,
  member: unknown
): Binding =>
  new Proxy(binding, {
    get: (target, key): unknown => {
      if (key === name) {
        return member;
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** Whether `call` uploads, or takes secrets off, the script `script`. */
const isUploadOf = (script: string) => (call: ApiCall) =>
  call.method === "PUT" && call.path.endsWith(`/scripts/${script}`);
const isSessionsDelete = (call: ApiCall) =>
  call.path.endsWith("/query") &&
  JSON.stringify(call.body).includes("DELETE FROM sessions");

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

  it("stops it: both scripts bind nothing, hold no secret and keep every class, tombstoned too; its objects answer as stopped and arm nothing; its sessions end before its address goes", async () => {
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
        classes: runsNow(client.account, scripts.connect).classes,
      },
      page: refused,
      mail: refused,
      connectCall: refused,
      objects: { AuditLog: object, ModelLedger: object, Workspace: object },
      stoppedFirst: true,
      sessions: [],
      routedAsSessionsEnd: true,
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
    "isn't recorded offboarded when %s, its address kept, and offboarding again finishes it",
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
          routed: true,
          standing: { status: "active", offboarded: false },
        },
        connect: "stopped",
        core: "stopped",
        route: null,
        standing: { status: "offboarded", offboarded: true },
      });
    }
  );
});

describe("taking an organization back", () => {
  useStoreSecrets({ deployer: token });

  it("deploys the release it should run now onto what it kept, both scripts whole and its address routed again", async () => {
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    const before = holdings(client.account);
    await offboardPlacedClient(env, staff, client.clientId);
    // Its channel moved on while it was offboarded.
    const later = await placedRelease(
      "feat(core): later",
      { migrations: { "0000_init.sql": "CREATE TABLE sessions (id TEXT);" } },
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
    await onChannel(later);

    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    const run = await ended(adminWorkflows.provisionPlacedClient, runId);
    const core = runsNow(client.account, scripts.core);

    expect({
      takenBack: await audited(client.clientId, "client.take_back"),
      run: run.status,
      core: { tag: core.tag, bound: core.bindings.length > 0 },
      connect: runsNow(client.account, scripts.connect).tag,
      // Its secrets given again: the ones it runs with.
      secrets: core.secrets.length > 0,
      routed: (await routedTo(client.clientId)) !== null,
      holdings: holdings(client.account),
      standing: await standing(client.clientId),
    }).toStrictEqual({
      takenBack: { count: 1, by: staff.email },
      run: "complete",
      core: { tag: later, bound: true },
      connect: later,
      secrets: true,
      routed: true,
      holdings: before,
      standing: { status: "active", offboarded: false },
    });
  });

  it("refuses one that isn't offboarded, whose retention is over, or whose release can't go, changing nothing: it stays offboarded and stopped", async () => {
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    const takeBack = async () =>
      await actors.takeBack(env, staff, {
        kind: "takeBack",
        clientId: client.clientId,
      });
    const live = await takeBack();
    await offboardPlacedClient(env, staff, client.clientId);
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
    // Its channel's release reads an older config than the admin writes.
    const older = await placedRelease("feat(core): before this config", {
      coreConfigShape: coreConfigShape - 1,
    });
    await onChannel(older);
    const cannotGo = await takeBack();

    expect({
      live,
      over,
      cannotGo,
      core: runsNow(client.account, scripts.core).tag,
      route: await routedTo(client.clientId),
      standing: await standing(client.clientId),
      takenBack: await countOf(client.clientId, "client.take_back"),
      // Refused before it's claimed: nothing of any of them recorded.
      claimed: await countOf(client.clientId, "client.taking_back"),
    }).toStrictEqual({
      takenBack: 0,
      claimed: 0,
      live: { runId: null, refused: "not_offboarded" },
      over: "retention_over",
      cannotGo: { runId: null, refused: "release_older_than_config" },
      core: "stopped",
      route: null,
      standing: { status: "offboarded", offboarded: true },
    });
  });

  it("refuses one that is being deleted, and a deletion of one being taken back: neither goes on beside the other", async () => {
    await onChannel(withSessions);
    const deleting = await livePlacedClient(cloudflare, withSessions);
    await offboardPlacedClient(env, staff, deleting.clientId);
    const { offboardedAt } = await statusOf(deleting.clientId);
    if (offboardedAt === null) {
      throw new Error(`${deleting.clientId} wasn't offboarded`);
    }
    const scripts = await scriptsOf(deleting.clientId);
    // Taking it back as the deletion deletes its first script, with the
    // last moment of its retention: the deletion holds it.
    let duringDeletion = "not reached";
    cloudflare.beforeAnswering(
      (call) =>
        call.method === "DELETE" &&
        call.path.endsWith(`/scripts/${scripts.connect}`),
      async () => {
        duringDeletion = await codeOf(
          takeBackPlacedClient(
            env,
            staff,
            deleting.clientId,
            new Date(offboardedAt.getTime() + retentionMs - 1)
          )
        );
      }
    );
    await deletePlacedClient(env, staff, deleting.clientId, {
      exportConfirmed: true,
      now: new Date(offboardedAt.getTime() + retentionMs),
    });

    const taking = await livePlacedClient(cloudflare, withSessions);
    await offboardPlacedClient(env, staff, taking.clientId);
    const taken = await scriptsOf(taking.clientId);
    // Deleting it as its take-back uploads its connect: still offboarded,
    // but held by the attempt.
    let duringTakeBack = "not reached";
    cloudflare.beforeAnswering(isUploadOf(taken.connect), async () => {
      duringTakeBack = await codeOf(
        deletePlacedClient(env, staff, taking.clientId, {
          exportConfirmed: true,
          now: new Date(Date.now() + 2 * retentionMs),
        })
      );
    });
    const runId = await takeBackPlacedClient(env, staff, taking.clientId);
    const run = await ended(adminWorkflows.provisionPlacedClient, runId);
    const inventory = await clientInventory(db, taking.clientId);

    expect({
      duringDeletion,
      deleting: await standing(deleting.clientId),
      duringTakeBack,
      run: run.status,
      takenDeleted: inventory.filter(({ deletedAt }) => deletedAt !== null)
        .length,
      taking: await standing(taking.clientId),
    }).toStrictEqual({
      duringDeletion: "already_running",
      deleting: { status: "offboarded", offboarded: true },
      duringTakeBack: "client_busy",
      run: "complete",
      takenDeleted: 0,
      taking: { status: "active", offboarded: false },
    });
  });

  it.each(["taken back again", "offboarded again"] as const)(
    "stops again one whose take-back onto a newer release fails part way, listed with why; %s, it ends whole",
    async (then) => {
      await onChannel(withSessions);
      const client = await livePlacedClient(cloudflare, withSessions);
      const scripts = await scriptsOf(client.clientId);
      await offboardPlacedClient(env, staff, client.clientId);
      // Its channel moved on while it was offboarded; core's upload of it
      // fails once connect's went up.
      await onChannel(laterRelease);
      cloudflare.failNext(isUploadOf(scripts.core), "400-uncoded");

      const first = await takeBackPlacedClient(env, staff, client.clientId);
      const failed = await ended(adminWorkflows.provisionPlacedClient, first);
      const shown = await listed(client.clientId);
      const connectNow = runsNow(client.account, scripts.connect);
      const partWay = {
        run: failed.status,
        connect: {
          tag: connectNow.tag,
          bindings: connectNow.bindings,
          secrets: connectNow.secrets,
        },
        core: runsNow(client.account, scripts.core).tag,
        route: await routedTo(client.clientId),
        standing: await standing(client.clientId),
        takingBack: shown?.takingBack?.state ?? null,
        takenBack: await countOf(client.clientId, "client.take_back"),
      };
      if (then === "taken back again") {
        const again = await takeBackPlacedClient(env, staff, client.clientId);
        await ended(adminWorkflows.provisionPlacedClient, again);
      } else {
        await offboardPlacedClient(env, staff, client.clientId);
      }
      const whole = then === "taken back again" ? laterRelease : "stopped";

      expect({
        partWay,
        connect: runsNow(client.account, scripts.connect).tag,
        core: runsNow(client.account, scripts.core).tag,
        routed: (await routedTo(client.clientId)) !== null,
        standing: await standing(client.clientId),
      }).toStrictEqual({
        partWay: {
          run: "errored",
          connect: { tag: "stopped", bindings: [], secrets: [] },
          core: "stopped",
          route: null,
          standing: { status: "offboarded", offboarded: true },
          takingBack: "failed",
          takenBack: 0,
        },
        connect: whole,
        core: whole,
        routed: then === "taken back again",
        standing:
          then === "taken back again"
            ? { status: "active", offboarded: false }
            : { status: "offboarded", offboarded: true },
      });
    }
  );

  it.each([
    ["its probe finds core answering as another release", "probe"],
    ["its route is written but never answered", "route"],
    ["it can't record itself done once routed", "complete"],
  ] as const)(
    "stops again one whose take-back fails when %s: both scripts stopped, no secret, no route, still offboarded",
    async (_, failing) => {
      await onChannel(withSessions);
      const client = await livePlacedClient(cloudflare, withSessions);
      const scripts = await scriptsOf(client.clientId);
      await offboardPlacedClient(env, staff, client.clientId);
      if (failing === "probe") {
        client.core.coreProbe = { asRelease: "26.01.1" };
      }
      let routed = false;
      await using _runs = followAdminRuns(async (stub, workflow) => {
        if (workflow !== adminWorkflows.provisionPlacedClient) {
          return;
        }
        if (failing === "probe") {
          return;
        }
        await wrapBindingOf(stub, "ROUTER_HOSTS", (hosts) =>
          withMember(
            hosts,
            "put",
            async (...args: Parameters<KVNamespace["put"]>) => {
              await hosts.put(...args);
              routed = true;
              if (failing === "route") {
                throw new TypeError("Network connection lost.");
              }
            }
          )
        );
        if (failing === "complete") {
          await wrapBindingOf(stub, "DB", (database) =>
            withMember(
              database,
              "batch",
              async (...args: Parameters<D1Database["batch"]>) => {
                if (routed) {
                  throw new TypeError("D1 is overloaded.");
                }
                return await database.batch(...args);
              }
            )
          );
        }
      });

      const runId = await takeBackPlacedClient(env, staff, client.clientId);
      const run = await vi.waitFor(
        async () => {
          await hurry(adminWorkflows.provisionPlacedClient, runId);
          return await ended(adminWorkflows.provisionPlacedClient, runId, 200);
        },
        { timeout: 60_000, interval: 50 }
      );
      const stoppedNow = {
        tag: "stopped",
        bindings: [],
        secrets: [],
        migrations: null,
        update: { mode: "immediate" },
      };
      const core = runsNow(client.account, scripts.core);
      const connect = runsNow(client.account, scripts.connect);

      expect({
        run: run.status,
        core: { ...core, classes: [] },
        connect: { ...connect, classes: [] },
        route: await routedTo(client.clientId),
        standing: await standing(client.clientId),
        takenBack: await countOf(client.clientId, "client.take_back"),
      }).toStrictEqual({
        run: "errored",
        core: { ...stoppedNow, classes: [] },
        connect: { ...stoppedNow, classes: [] },
        route: null,
        standing: { status: "offboarded", offboarded: true },
        takenBack: 0,
      });
    }
  );

  it("leaves one offboarded and free when its attempt can't be created after the start", async () => {
    await onChannel(withSessions);
    const client = await livePlacedClient(cloudflare, withSessions);
    const scripts = await scriptsOf(client.clientId);
    await offboardPlacedClient(env, staff, client.clientId);
    const runs = env.ADMIN_RUNS;
    // Its attempt's run can't be made: the runs' objects are out of reach.
    const unreachable = new Proxy(runs, {
      get: (target, key): unknown => {
        if (key === "get") {
          return () => {
            throw new Error("The runs are out of reach");
          };
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });

    const refused = await takeBackPlacedClient(
      { ...env, ADMIN_RUNS: unreachable },
      staff,
      client.clientId
    ).then(
      () => "started",
      (error: unknown) => (error instanceof Error ? error.message : "thrown")
    );
    // Free: a take-back now goes through.
    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    const run = await ended(adminWorkflows.provisionPlacedClient, runId);

    expect({
      refused,
      run: run.status,
      core: runsNow(client.account, scripts.core).tag,
      standing: await standing(client.clientId),
    }).toStrictEqual({
      refused: "The runs are out of reach",
      run: "complete",
      core: withSessions,
      standing: { status: "active", offboarded: false },
    });
  });

  it("refuses one that never went live, and one whose deletion began, as nothing to take back", async () => {
    const neverLive = await placedClientRecord(cloudflare);
    await offboardPlacedClient(env, staff, neverLive.clientId);
    const client = await livePlacedClient(cloudflare, withSessions);
    await offboardPlacedClient(env, staff, client.clientId);
    // Deleting it began: one of its resources is recorded deleted.
    await db
      .update(clientResources)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(clientResources.clientId, client.clientId),
          eq(clientResources.role, "worker:grasp-os-connect")
        )
      );
    expect({
      neverLive: await takeBackAct(neverLive.clientId),
      begun: await takeBackAct(client.clientId),
      claimed: await countOf(client.clientId, "client.taking_back"),
    }).toStrictEqual({
      neverLive: { runId: null, refused: "nothing_deployed" },
      begun: { runId: null, refused: "retention_over" },
      // Checked before it's claimed: nothing recorded of it.
      claimed: 0,
    });
  });
});
