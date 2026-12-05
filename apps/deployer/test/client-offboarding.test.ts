import { mailIngressRequest } from "@grasp-os/shared/mail-ingress";
import { routerHostKey } from "@grasp-os/shared/router";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { actors } from "../src/actors.ts";
import { clients } from "../src/db/schema.ts";
import { clientInventory } from "../src/hosting/inventory.ts";
import {
  offboardPlacedClient,
  retentionMs,
  takeBackPlacedClient,
} from "../src/hosting/offboarding.ts";
import { stoppedWords } from "../src/hosting/stopped.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import type { AccountState } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { clientScripts } from "./grasp-account.ts";
import { db, staff } from "./hosting.ts";
import {
  livePlacedClient,
  placedClientRecord,
  placedRelease,
  scriptsOf,
} from "./placed.ts";
import { ended } from "./runs.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// Offboarding stops a client, and taking it back runs it again
// (src/hosting/offboarding.ts, src/hosting/stopped.ts). How it can fail,
// each tried below:
// - an offboarded client acting or costing: its scripts still bound to its
//   databases, objects, mail or connect, or its clock still arming
//   alarms that start its scheduled workflows;
// - its data lost by stopping it: a class its objects need dropped, or a
//   resource deleted;
// - taken back, a script left stopped, or its hostname left out;
// - taken back once its resources may be deleted.

const token = "test-deployer-token-offboarding-7c2e91";
const cloudflare = mockCloudflareApi(token);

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
    bindings: z.array(z.object({ name: z.string() }).loose()),
    migrations: z.unknown().optional(),
    code_update_strategy: z.unknown().optional(),
    annotations: z.object({ "workers/tag": z.string() }).loose(),
  })
  .loose();

/** What the script `name` runs now: its bindings by name, its tag, and its classes. */
const runsNow = (account: AccountState, name: string) => {
  const version = liveVersion(account, name);
  const metadata = metadataSchema.parse(version.metadata);
  const source = version.modules.map(({ content }) => content).join("\n");
  return {
    tag: metadata.annotations["workers/tag"],
    bindings: metadata.bindings.map((binding) => binding.name).toSorted(),
    migrations: metadata.migrations ?? null,
    update: metadata.code_update_strategy ?? null,
    classes: [...source.matchAll(/export class (?<name>\w+)/gu)]
      .map((match) => match.groups?.name ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
  };
};

/** The Durable Object classes client `clientId`'s inventory records for its script `script`. */
const classesOf = async (clientId: string, script: string) => {
  const inventory = await clientInventory(db, clientId);
  return inventory
    .filter(
      ({ kind, physicalName }) =>
        kind === "durable_object_class" && physicalName.startsWith(`${script}:`)
    )
    .map(({ physicalName }) => physicalName.slice(script.length + 1))
    .toSorted();
};

const loaderSchema = z.custom<WorkerLoader>(
  (value) => typeof value === "object" && value !== null && "get" in value
);

/**
 * The script `name`'s live version run in workerd as uploaded, and what
 * it answers `request`: its status and words.
 */
const answerOf = async (
  account: AccountState,
  name: string,
  request: Request
) => {
  const version = liveVersion(account, name);
  const loader = loaderSchema.parse(Reflect.get(env, "LOADER"));
  const worker = loader.get(`${name}-${version.id}`, () => ({
    compatibilityDate: "2026-11-01",
    mainModule: z
      .string()
      .parse(Reflect.get(version.metadata ?? {}, "main_module")),
    modules: Object.fromEntries(
      version.modules.map(({ name: module, content }) => [module, content])
    ),
  }));
  const response = await worker.getEntrypoint().fetch(request);
  return { status: response.status, words: await response.text() };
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

describe("offboarding a client and taking it back", () => {
  useStoreSecrets({ deployer: token });

  it("stops an offboarded client: both its scripts bind nothing, keep every class with its objects, arm nothing, and answer every request, mail too, as stopped", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await livePlacedClient(cloudflare, release);
    const scripts = await scriptsOf(client.clientId);
    const before = holdings(client.account);

    await offboardPlacedClient(env, staff, client.clientId);
    // Again: it's stopped already, and stays so.
    await offboardPlacedClient(env, staff, client.clientId);
    const stopped = {
      bindings: [],
      migrations: null,
      update: { mode: "immediate" },
      tag: "stopped",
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
      route: await routedTo(client.clientId),
      holdings: holdings(client.account),
      status: await statusOf(client.clientId).then(
        ({ status, offboardedAt }) => ({
          status,
          offboarded: offboardedAt !== null,
        })
      ),
    }).toStrictEqual({
      core: {
        ...stopped,
        classes: ["AuditLog", "Workspace"],
      },
      connect: {
        ...stopped,
        classes: await classesOf(client.clientId, scripts.connect),
      },
      page: refused,
      mail: refused,
      connectCall: refused,
      route: null,
      holdings: before,
      status: { status: "offboarded", offboarded: true },
    });
  });

  it("takes an offboarded client back while its retention runs: its release runs again on both scripts and its hostname routes again, on the same resources", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await livePlacedClient(cloudflare, release);
    const scripts = await scriptsOf(client.clientId);
    const live = {
      core: runsNow(client.account, scripts.core),
      connect: runsNow(client.account, scripts.connect),
      route: await routedTo(client.clientId),
      holdings: holdings(client.account),
    };
    await offboardPlacedClient(env, staff, client.clientId);

    const runId = await takeBackPlacedClient(env, staff, client.clientId);
    const run = await ended(adminWorkflows.applyClient, runId);

    expect({
      run: run.status,
      core: runsNow(client.account, scripts.core),
      connect: runsNow(client.account, scripts.connect),
      route: await routedTo(client.clientId),
      holdings: holdings(client.account),
      status: await statusOf(client.clientId),
    }).toStrictEqual({
      run: "complete",
      ...live,
      // Its migrations ran before it was stopped, and stopping it kept
      // their tag: the release goes up again without them.
      core: { ...live.core, migrations: null },
      connect: { ...live.connect, migrations: null },
      status: { status: "active", offboardedAt: null },
    });
  });

  it("refuses to take back a client that isn't offboarded, never ran a release, or whose retention is over, and leaves it stopped", async () => {
    const release = await placedRelease("feat(core): runs");
    const client = await livePlacedClient(cloudflare, release);
    const scripts = await scriptsOf(client.clientId);
    const takeBack = async () =>
      await actors.takeBack(env, staff, {
        kind: "takeBack",
        clientId: client.clientId,
      });
    const live = await takeBack();
    // Placed, offboarded before it ever went live: nothing to run again.
    const unstarted = await placedClientRecord(cloudflare);
    await offboardPlacedClient(env, staff, unstarted.clientId);
    const neverLive = await actors.takeBack(env, staff, {
      kind: "takeBack",
      clientId: unstarted.clientId,
    });
    await offboardPlacedClient(env, staff, client.clientId);
    const { offboardedAt } = await statusOf(client.clientId);
    if (offboardedAt === null) {
      throw new Error(`${client.clientId} wasn't offboarded`);
    }

    const over = await takeBackPlacedClient(
      env,
      staff,
      client.clientId,
      new Date(offboardedAt.getTime() + retentionMs)
    ).then(
      () => "taken back",
      (error: unknown) =>
        error instanceof Error && "code" in error ? error.code : "thrown"
    );

    expect({
      live,
      neverLive,
      over,
      status: await statusOf(client.clientId),
      core: runsNow(client.account, scripts.core).tag,
      route: await routedTo(client.clientId),
    }).toStrictEqual({
      live: { refused: "not_offboarded", deletion: null },
      neverLive: { refused: "nothing_deployed", deletion: null },
      over: "retention_over",
      status: { status: "offboarded", offboardedAt },
      core: "stopped",
      route: null,
    });
  });
});
