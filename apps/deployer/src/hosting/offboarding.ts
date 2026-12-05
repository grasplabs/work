/**
 * Offboarding a placed client, then deleting its resources (spec 40.1,
 * GRA-384; decided on 2026-10-28 by the coordinator on Nick's delegation):
 *
 * - Offboarding stops it at once: each of its scripts runs a stopped
 *   version that binds nothing and does nothing (src/hosting/stopped.ts),
 *   its hostname leaves the router's map, and it's recorded offboarded.
 *   Nothing is deleted.
 * - Taking it back, while its retention runs, records it active again and
 *   runs its release again (src/clients/apply.ts), which uploads its
 *   scripts whole and routes its hostname: everything it stored is as it
 *   was.
 * - Deleting its resources is a second, explicit staff action, allowed only
 *   once `retentionMs` has passed since it was offboarded. Until the export
 *   of a client exists (GRA-413), staff confirm that none was made; once it
 *   does, a fresh export is required instead.
 * - Every resource deleted is one its inventory records for its own
 *   deployment, named for it, in its own destination; every database is
 *   checked against the provider before anything is deleted. Nothing here
 *   runs by itself: no retry, clock or deploy ever deletes.
 * - Each resource deleted is audited as it's recorded deleted, so a
 *   deletion that stops part way leaves a record of what it did.
 *
 * Threat model, each tried in test/client-offboarding.test.ts:
 * - An offboarded client acting or costing: its scripts bind nothing, its
 *   clock's alarm arms nothing, and every request is refused.
 * - Taken back as it's deleted: refused once its retention is over, the
 *   time from which deleting it is allowed.
 *
 * And each tried in test/client-provision-releases.test.ts:
 * - Deleting a live client's data: refused unless offboarded, and the
 *   retention window over.
 * - Deleting what isn't the client's: only inventory rows its deployment
 *   owns, named for its deployment, in its destination. A database whose
 *   name the provider gives another id, or one whose id was never
 *   recorded, refuses the whole deletion before anything goes.
 * - An offboarded client served again: its operation refuses to run for an
 *   offboarded client, so no release or provisioning attempt puts its
 *   hostname back.
 * - A deletion that stops part way (a bucket still holding objects, an API
 *   that fails): run again, it goes on; what's gone counts as deleted.
 * - Anyone but staff: the server functions are behind Access.
 */
import type { Staff } from "@grasp-os/shared/deployer/access-token";
import { clientDomain } from "@grasp-os/shared/deployer/client-domain";
import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type {
  Deletion,
  EmptyingBucket,
  OffboardedClient,
  OffboardingErrorCode,
} from "@grasp-os/shared/deployer/hosting";
import { deploymentPrefix } from "@grasp-os/shared/names";
import { and, asc, count, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";

import { applySettings } from "../clients/apply.ts";
import { SettingsError } from "../clients/settings.ts";
import {
  deleteD1Database,
  deleteR2Bucket,
  expireAllObjects,
  findD1Database,
} from "../cloudflare/accounts.ts";
import type { CloudflareApi } from "../cloudflare/api.ts";
import {
  deleteTargetScript,
  targetMigrationState,
  uploadTargetScript,
} from "../cloudflare/workers.ts";
import { actIfChanged, adminDatabase, audit } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  auditEvents,
  clientPlacements,
  clientResources,
  clients,
} from "../db/schema.ts";
import { deployerApi } from "../deploy/context.ts";
import { DeployError } from "../deploy/errors.ts";
import { unregisterHostname } from "../deploy/router.ts";
import { runningRelease, targetClient } from "../rollout/targets.ts";
import {
  claimRun,
  currentRun,
  hasEnded,
  holdsClient,
  releaseRun,
  stillHolds,
} from "../runners.ts";
import { clientInventory, destinationOf, placementOf } from "./inventory.ts";
import type { ClientPlacement, ClientResource } from "./inventory.ts";
import { stoppedUpload } from "./stopped.ts";

/** How long an offboarded client's resources are kept before they may be deleted (`retentionDays`). */
export const retentionMs = retentionDays * 24 * 60 * 60 * 1000;

/** Why offboarding or deleting was refused: a fixed code and identifiers only. */
export class OffboardingError extends Error {
  readonly code: OffboardingErrorCode;

  constructor(code: OffboardingErrorCode, message: string) {
    super(message);
    this.name = "OffboardingError";
    this.code = code;
  }
}

/** Client `clientId`'s status and when it was offboarded, and its placement. */
const placedClientOf = async (
  db: AdminDatabase,
  clientId: string
): Promise<{
  status: "provisioning" | "active" | "offboarded";
  offboardedAt: Date | null;
  placement: ClientPlacement;
}> => {
  const client = await db
    .select({ status: clients.status, offboardedAt: clients.offboardedAt })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (client === undefined) {
    throw new OffboardingError("client_unknown", `No client ${clientId}`);
  }
  const placement = await placementOf(db, clientId);
  if (placement === undefined) {
    throw new OffboardingError(
      "not_placed",
      `${clientId} isn't placed in a hosting destination`
    );
  }
  return { ...client, placement };
};

/**
 * Throws `client_busy` while a runner still works on client `clientId`,
 * and answers the claim of one that ended, if any: what offboarding takes
 * away, so a runner that ended holds nothing and writes nothing after.
 */
const assertIdle = async (
  env: Env,
  clientId: string
): Promise<string | null> => {
  const run = await currentRun(env, clientId);
  if (run !== null && !hasEnded(run.status)) {
    throw new OffboardingError(
      "client_busy",
      `${clientId} has a runner still going: ${run.runId}`
    );
  }
  return run?.runId ?? null;
};

/**
 * Takes `hostname` out of the router's map while `held` still holds the
 * client, right before the delete: refused (`hostname_not_ours`) when the
 * map gives it another client.
 */
const unrouted = async (
  env: Env,
  db: AdminDatabase,
  held: { clientId: string; runId: string },
  hostname: string
): Promise<void> => {
  try {
    await unregisterHostname(
      env.ROUTER_HOSTS,
      hostname,
      held.clientId,
      async () => {
        if (!(await holdsClient(db, held.clientId, held.runId))) {
          throw new OffboardingError(
            "client_busy",
            `${held.clientId} was claimed by another runner`
          );
        }
      }
    );
  } catch (error) {
    if (error instanceof DeployError && error.code === "hostname_taken") {
      throw new OffboardingError(
        "hostname_not_ours",
        `${held.clientId}'s hostname routes to another client`
      );
    }
    throw error;
  }
};

/** Where the destination's resources are: its account, and its namespace for scripts. */
interface Where {
  api: CloudflareApi;
  accountId: string;
  namespace: string;
}

/**
 * Where placed client `placement`'s resources are; refused
 * (`destination_unsupported`) for a destination with no Cloudflare account
 * and namespace recorded.
 */
const whereOf = async (
  env: Env,
  db: AdminDatabase,
  placement: ClientPlacement
): Promise<Where> => {
  const destination = await destinationOf(db, placement.destinationId);
  if (destination.accountId === null || destination.namespace === null) {
    throw new OffboardingError(
      "destination_unsupported",
      `${destination.id} has no Cloudflare account and namespace recorded`
    );
  }
  return {
    api: await deployerApi(env),
    accountId: destination.accountId,
    namespace: destination.namespace,
  };
};

/**
 * Throws `resource_not_owned` unless `row` is a resource of `placement`'s
 * own: its deployment's, in its destination, and named for its deployment
 * (src/hosting/inventory.ts `physicalName`; a Durable Object class within
 * its script's name).
 */
const assertOwned = (row: ClientResource, placement: ClientPlacement): void => {
  if (
    row.owner !== placement.deploymentId ||
    row.destinationId !== placement.destinationId ||
    !row.physicalName.startsWith(deploymentPrefix(placement.deploymentId))
  ) {
    throw new OffboardingError(
      "resource_not_owned",
      `${row.role} isn't ${placement.clientId}'s own in ${placement.destinationId}`
    );
  }
};

/**
 * Uploads the stopped version (src/hosting/stopped.ts) over each script
 * placed client `clientId` has in its destination, with every Durable
 * Object class its inventory records of that script, tombstoned ones too,
 * so no class its objects depend on goes missing. A script that isn't
 * there runs nothing already, and is left so. Uploading it again uploads
 * the same version.
 */
const stopScripts = async (
  env: Env,
  db: AdminDatabase,
  clientId: string,
  placement: ClientPlacement
): Promise<void> => {
  const { api, accountId, namespace } = await whereOf(env, db, placement);
  const recorded = await clientInventory(db, clientId);
  const inventory = recorded.filter(({ deletedAt }) => deletedAt === null);
  for (const row of inventory) {
    assertOwned(row, placement);
  }
  for (const script of inventory.filter(
    ({ kind }) => kind === "worker_script"
  )) {
    const target = { accountId, namespace, scriptName: script.physicalName };
    // oxlint-disable-next-line no-await-in-loop -- a couple, one after the other
    const state = await targetMigrationState(api, target);
    if (!state.exists) {
      continue;
    }
    const classes = inventory
      .filter(
        ({ kind, physicalName }) =>
          kind === "durable_object_class" &&
          physicalName.startsWith(`${script.physicalName}:`)
      )
      .map(({ physicalName }) =>
        physicalName.slice(script.physicalName.length + 1)
      );
    // oxlint-disable-next-line no-await-in-loop -- a couple, one after the other
    await uploadTargetScript(api, target, stoppedUpload(classes));
  }
};

/**
 * Offboards placed client `clientId`, as `staff`, claim-first, as a
 * release starts: it claims the client in place of a runner that ended
 * (refused, `client_busy`, while one still goes), so no release starts or
 * writes while it works, and a runner that ended holds nothing after.
 * Holding it, it stops the client's scripts (`stopScripts`), then takes
 * its hostname out of the router's map; only once both went through does
 * it record the client offboarded, conditional on its claim. One that
 * fails leaves the client recorded as it was, so its next release or
 * Apply settings now runs it again, and offboarding it again tries again.
 * It gives the claim back either way. Offboarding one that is offboarded
 * already stops it and takes its hostname out again, as a first try that
 * stopped may leave either.
 */
export const offboardPlacedClient = async (
  env: Env,
  staff: Staff,
  clientId: string
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const client = await placedClientOf(db, clientId);
  const domain = clientDomain(env);
  if (domain === null) {
    throw new OffboardingError(
      "routing_unconfigured",
      `No client domain is set, so ${clientId}'s hostname can't be unrouted`
    );
  }
  const ended = await assertIdle(env, clientId);
  const runId = await claimRun(
    db,
    staff,
    clientId,
    ended,
    {
      action: "client.offboarding",
      clientId,
      target: client.placement.destinationId,
      ...(ended === null ? {} : { detail: { replaces: ended } }),
    },
    // No run starts for it: the engine has no such run, so its
    // claim reads as starting, and as gone should it never be given back.
    // Gone is `startingMs` after it's taken: an offboarding stalled longer
    // than that, between its last check of the claim and the route's
    // delete (KV can't make the delete conditional), can lose the client
    // to a release that claims it then, and delete the route that release
    // writes, or stop the scripts that release uploads. Availability only,
    // and recoverable: the client stays active (the offboarded write is
    // conditional on this claim), and releasing it again, or applying its
    // settings, runs and routes it.
    {
      kind: "provision_placed",
      runId: `${clientId}-offboard-${crypto.randomUUID().slice(0, 8)}`,
    }
  );
  if (runId === undefined) {
    throw new OffboardingError(
      "client_busy",
      `Another runner claimed ${clientId} as it was offboarded`
    );
  }
  const held = { clientId, runId };
  try {
    await stopScripts(env, db, clientId, client.placement);
    await unrouted(env, db, held, `${clientId}.${domain}`);
    if (client.status !== "offboarded") {
      const now = new Date();
      const offboarded = await actIfChanged(
        db,
        staff,
        db
          .update(clients)
          .set({ status: "offboarded", offboardedAt: now, updatedAt: now })
          .where(
            and(
              eq(clients.id, clientId),
              eq(clients.status, client.status),
              stillHolds(held)
            )
          ),
        {
          action: "client.offboard",
          clientId,
          target: client.placement.destinationId,
        }
      );
      if (!offboarded) {
        throw new OffboardingError(
          "client_busy",
          `${clientId} changed as it was offboarded`
        );
      }
    }
  } finally {
    await releaseRun(db, clientId, runId);
  }
};

/**
 * Takes offboarded placed client `clientId` back, as `staff`, and answers
 * the run that applies it: records it active again, then applies its
 * settings, which runs the release it ran again (src/clients/apply.ts):
 * its scripts uploaded whole over the stopped ones and its hostname
 * routed, on everything it stored. Refused unless it's offboarded
 * (`not_offboarded`), when its Workers ran no one release
 * (`nothing_deployed`), and once its retention is over (`retention_over`,
 * as of `now`), from when its resources may be deleted. Applying refused
 * leaves it active and stopped, as safe as offboarded
 * (`release_not_started`): its Setup's Apply settings now says why, and
 * its next release runs it.
 */
export const takeBackPlacedClient = async (
  env: Env,
  staff: Staff,
  clientId: string,
  now = new Date()
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const client = await placedClientOf(db, clientId);
  if (client.status !== "offboarded" || client.offboardedAt === null) {
    throw new OffboardingError(
      "not_offboarded",
      `${clientId} isn't offboarded`
    );
  }
  const workers = await targetClient(db, clientId);
  if (workers === undefined || runningRelease(workers) === null) {
    throw new OffboardingError(
      "nothing_deployed",
      `${clientId}'s Workers ran no one release`
    );
  }
  const keptSince = new Date(now.getTime() - retentionMs);
  if (client.offboardedAt <= keptSince) {
    throw new OffboardingError(
      "retention_over",
      `${clientId}'s retention is over: its resources may be deleted`
    );
  }
  const active = await actIfChanged(
    db,
    staff,
    db
      .update(clients)
      .set({ status: "active", offboardedAt: null, updatedAt: now })
      .where(
        and(
          eq(clients.id, clientId),
          eq(clients.status, "offboarded"),
          gt(clients.offboardedAt, keptSince)
        )
      ),
    {
      action: "client.take_back",
      clientId,
      target: client.placement.destinationId,
    }
  );
  if (!active) {
    throw new OffboardingError(
      "client_busy",
      `${clientId} changed as it was taken back`
    );
  }
  try {
    return await applySettings(env, staff, clientId);
  } catch (error) {
    if (error instanceof SettingsError) {
      throw new OffboardingError(
        "release_not_started",
        `${clientId} is active again, but its release didn't start: ${error.code}`
      );
    }
    throw error;
  }
};

/** The order resources go in: scripts (and their objects) first, then databases, then buckets. */
const kindOrder: Readonly<Record<ClientResource["kind"], number>> = {
  worker_script: 0,
  durable_object_class: 1,
  d1_database: 2,
  r2_bucket: 3,
};

/**
 * Records `row` deleted, as it is now gone from its destination, audited
 * in the same batch: a deletion that stops later still leaves what it did.
 */
const recordDeleted = async (
  db: AdminDatabase,
  staff: Staff,
  row: ClientResource
): Promise<void> => {
  await actIfChanged(
    db,
    staff,
    db
      .update(clientResources)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(clientResources.clientId, row.clientId),
          eq(clientResources.role, row.role),
          isNull(clientResources.deletedAt)
        )
      ),
    {
      action: "client.delete_resource",
      clientId: row.clientId,
      target: row.destinationId,
      detail: {
        role: row.role,
        kind: row.kind,
        physicalName: row.physicalName,
      },
    }
  );
};

/**
 * What the provider has under each recorded database's name, checked
 * before anything is deleted: the id to delete, or null when it's gone.
 * Refuses the whole deletion (`resource_not_owned`) when one is another
 * database than the one recorded, or exists with no id ever recorded.
 */
const resolveDatabases = async (
  { api, accountId }: Where,
  rows: readonly ClientResource[]
): Promise<Map<string, string | null>> => {
  const resolved = new Map<string, string | null>();
  for (const row of rows.filter(({ kind }) => kind === "d1_database")) {
    // oxlint-disable-next-line no-await-in-loop -- a few, before any delete
    const found = await findD1Database(api, accountId, row.physicalName);
    if (found !== undefined && found.uuid !== row.providerId) {
      throw new OffboardingError(
        "resource_not_owned",
        row.providerId === null
          ? `${row.physicalName} exists, but its id was never recorded`
          : `${row.physicalName} is another database than the one recorded`
      );
    }
    resolved.set(row.role, found?.uuid ?? null);
  }
  return resolved;
};

/**
 * Deletes `row` from its destination: `deleted`, or `emptying` for a
 * bucket that still holds objects, which now expires them. A database is
 * deleted by the id `databases` resolved for it beforehand.
 */
const deleteResource = async (
  { api, accountId, namespace }: Where,
  databases: ReadonlyMap<string, string | null>,
  row: ClientResource
): Promise<"deleted" | "emptying"> => {
  switch (row.kind) {
    case "worker_script": {
      await deleteTargetScript(api, {
        accountId,
        scriptName: row.physicalName,
        namespace,
      });
      return "deleted";
    }
    case "durable_object_class": {
      // Deleted with its script (`force`), which comes first.
      return "deleted";
    }
    case "d1_database": {
      const uuid = databases.get(row.role) ?? null;
      if (uuid !== null) {
        await deleteD1Database(api, accountId, uuid);
      }
      return "deleted";
    }
    case "r2_bucket": {
      const deleted = await deleteR2Bucket(
        api,
        accountId,
        row.physicalName,
        row.jurisdiction
      );
      if (deleted === "deleted") {
        return "deleted";
      }
      await expireAllObjects(
        api,
        accountId,
        row.physicalName,
        row.jurisdiction
      );
      return "emptying";
    }
    default: {
      return row.kind satisfies never;
    }
  }
};

/**
 * Deletes offboarded placed client `clientId`'s resources from its
 * destination, as `staff`, each recorded deleted as it goes; a bucket that
 * still holds objects expires them and is deleted by a later run. Refused
 * unless the client is offboarded, the retention window since is over
 * (`now`), staff confirm that no export was made (`exportConfirmed`, until
 * GRA-413), and nothing works on it. Audited with what it did.
 */
export const deletePlacedClient = async (
  env: Env,
  staff: Staff,
  clientId: string,
  {
    exportConfirmed,
    now = new Date(),
  }: { exportConfirmed: boolean; now?: Date }
): Promise<Deletion> => {
  const db = adminDatabase(env.DB);
  const client = await placedClientOf(db, clientId);
  if (client.status !== "offboarded" || client.offboardedAt === null) {
    throw new OffboardingError(
      "not_offboarded",
      `${clientId} isn't offboarded`
    );
  }
  const allowedFrom = client.offboardedAt.getTime() + retentionMs;
  if (now.getTime() < allowedFrom) {
    throw new OffboardingError(
      "retention_running",
      `${clientId}'s resources are kept until ${new Date(allowedFrom).toISOString()}`
    );
  }
  if (!exportConfirmed) {
    throw new OffboardingError(
      "export_unconfirmed",
      `Deleting ${clientId} wants staff to confirm no export of it was made`
    );
  }
  await assertIdle(env, clientId);
  const { placement } = client;
  const where = await whereOf(env, db, placement);
  const recorded = await clientInventory(db, clientId);
  const inventory = recorded
    .filter((row) => row.deletedAt === null)
    .toSorted((a, b) => kindOrder[a.kind] - kindOrder[b.kind]);
  // Every row checked, and every database against the provider, before
  // anything is deleted.
  for (const row of inventory) {
    assertOwned(row, placement);
  }
  const databases = await resolveDatabases(where, inventory);
  const deletion: Deletion = { deleted: 0, emptying: [] };
  for (const row of inventory) {
    // oxlint-disable-next-line no-await-in-loop -- in order: scripts first
    const outcome = await deleteResource(where, databases, row);
    if (outcome === "emptying") {
      deletion.emptying.push(row.physicalName);
      // Its objects now expire, which can't be undone: recorded as it's
      // set, whatever the run does after.
      // oxlint-disable-next-line no-await-in-loop -- each recorded as it goes
      await audit(db, staff, {
        action: "client.empty_bucket",
        clientId,
        target: row.destinationId,
        detail: { role: row.role, physicalName: row.physicalName },
      });
    } else {
      // oxlint-disable-next-line no-await-in-loop -- each recorded as it goes
      await recordDeleted(db, staff, row);
      deletion.deleted += 1;
    }
  }
  await audit(db, staff, {
    action: "client.delete_resources",
    clientId,
    target: placement.destinationId,
    detail: {
      deleted: deletion.deleted,
      emptying: deletion.emptying.length,
      // What staff confirmed, and the retention it waited out.
      exportConfirmed,
      deletableFrom: new Date(allowedFrom).toISOString(),
    },
  });
  return deletion;
};

/**
 * How long a bucket's objects take to expire once it's emptied: its
 * lifecycle rule deletes each a day old (src/cloudflare/accounts.ts,
 * `expireAllObjects`).
 */
const emptyingMs = 24 * 60 * 60 * 1000;

/** `detail` of a `client.empty_bucket` event: the bucket it emptied. */
const emptiedSchema = z.object({ physicalName: z.string() });

/** The bucket a `client.empty_bucket` event's `detail` names, or null. */
const emptiedBucketOf = (detail: string | null): string | null => {
  if (detail === null) {
    return null;
  }
  try {
    const parsed = emptiedSchema.safeParse(JSON.parse(detail));
    return parsed.success ? parsed.data.physicalName : null;
  } catch {
    return null;
  }
};

/**
 * The buckets of offboarded clients a deletion emptied and that are still
 * recorded in their destination, by client: each with when its objects
 * have expired, from the latest time it was emptied.
 */
const emptyingBuckets = async (
  db: AdminDatabase
): Promise<Map<string, EmptyingBucket[]>> => {
  // Joined to the offboarded clients rather than binding each one's id:
  // D1 takes at most 100 bound values, and offboarded clients only grow.
  const offboarded = and(
    eq(clients.status, "offboarded"),
    isNotNull(clients.offboardedAt)
  );
  const [events, buckets] = await Promise.all([
    db
      .select({
        clientId: auditEvents.clientId,
        at: auditEvents.at,
        detail: auditEvents.detail,
      })
      .from(auditEvents)
      .innerJoin(clients, eq(clients.id, auditEvents.clientId))
      .where(and(eq(auditEvents.action, "client.empty_bucket"), offboarded)),
    db
      .select({
        clientId: clientResources.clientId,
        physicalName: clientResources.physicalName,
      })
      .from(clientResources)
      .innerJoin(clients, eq(clients.id, clientResources.clientId))
      .where(
        and(
          eq(clientResources.kind, "r2_bucket"),
          isNull(clientResources.deletedAt),
          offboarded
        )
      ),
  ]);
  const left = new Set(
    buckets.map(({ clientId, physicalName }) => `${clientId}/${physicalName}`)
  );
  const latest = new Map<
    string,
    { clientId: string; bucket: EmptyingBucket }
  >();
  for (const { clientId, at, detail } of events) {
    const physicalName = emptiedBucketOf(detail);
    if (clientId === null || physicalName === null) {
      continue;
    }
    const key = `${clientId}/${physicalName}`;
    if (!left.has(key)) {
      continue;
    }
    const emptyBy = new Date(at.getTime() + emptyingMs);
    const known = latest.get(key);
    if (known === undefined || known.bucket.emptyBy < emptyBy) {
      latest.set(key, { clientId, bucket: { physicalName, emptyBy } });
    }
  }
  const byClient = new Map<string, EmptyingBucket[]>();
  for (const { clientId, bucket } of latest.values()) {
    byClient.set(clientId, [...(byClient.get(clientId) ?? []), bucket]);
  }
  return byClient;
};

/** Every offboarded placed client, the longest offboarded first, as of `now`. */
export const offboardedClients = async (
  db: AdminDatabase,
  now = new Date()
): Promise<OffboardedClient[]> => {
  const rows = await db
    .select({
      clientId: clients.id,
      name: clients.name,
      destinationId: clientPlacements.destinationId,
      offboardedAt: clients.offboardedAt,
    })
    .from(clients)
    .innerJoin(clientPlacements, eq(clientPlacements.clientId, clients.id))
    .where(eq(clients.status, "offboarded"))
    .orderBy(asc(clients.offboardedAt));
  const remaining = await db
    .select({ clientId: clientResources.clientId, left: count() })
    .from(clientResources)
    .where(isNull(clientResources.deletedAt))
    .groupBy(clientResources.clientId);
  const left = new Map(remaining.map(({ clientId, left: n }) => [clientId, n]));
  const emptying = await emptyingBuckets(db);
  return rows.flatMap(({ offboardedAt, ...row }) => {
    if (offboardedAt === null) {
      return [];
    }
    const deletableFrom = new Date(offboardedAt.getTime() + retentionMs);
    return [
      {
        ...row,
        offboardedAt,
        deletableFrom,
        deletable: now >= deletableFrom,
        remaining: left.get(row.clientId) ?? 0,
        emptying: emptying.get(row.clientId) ?? [],
      },
    ];
  });
};
