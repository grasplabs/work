/**
 * Offboarding a placed client, then deleting its resources (spec 40.1,
 * GRA-384; decided on 2026-10-28 by the coordinator on Nick's delegation):
 *
 * - Offboarding stops it at once: its hostname leaves the router's map,
 *   then, once no upload can still land, each of its scripts runs a
 *   stopped version that binds nothing and does nothing
 *   (src/hosting/stopped.ts) and holds no secret, and every sign-in
 *   session of its people ends; then it's recorded offboarded. Nothing
 *   else is deleted. A client being provisioned again after it was live
 *   (taken back) is offboarded the same way.
 * - Taking it back, while its retention runs, records it provisioning
 *   again, in the same batch as the claim and the audit event, and starts
 *   an ordinary provisioning attempt (src/hosting/workflow.ts) onto the
 *   release it should run now: having been live (`hasBeenLive`), it goes
 *   there as a live client does, its databases snapshotted before they're
 *   migrated, both scripts uploaded whole, its core probed, its hostname
 *   routed, and is active once that's done. Until then it's provisioning,
 *   as its Setup shows, with its retry, and the reconciler resumes it as
 *   any; offboarding it again stops it again. Its people sign in again.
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
 * - An offboarded client acting or costing: its scripts bind nothing and
 *   hold no secret, its clock's alarm arms nothing, and every request is
 *   refused.
 * - A tab left open on the release's code, which no upload ends: its
 *   session is gone, so core closes it at its next reading of it.
 * - An upload a timed-out attempt still has on its way, landing after the
 *   stop: offboarding waits for every call on its way first (`sendsSettled`).
 * - Stopped part way: unrouted first, so never reachable while stopped
 *   part way; not recorded offboarded, and offboarding again finishes.
 * - Taken back as it's deleted, or beside an offboarding or another run:
 *   each claims the client (src/runners.ts) and checks again under the
 *   claim, and taking back is refused from the time deleting is allowed.
 * - Recorded stopped while something runs: taken back, it's provisioning
 *   from the claim on, and so for as long as anything of it runs until
 *   it's active.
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
import type { Staff } from "@grasp-os/shared/access-token";
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type {
  Deletion,
  EmptyingBucket,
  OffboardedClient,
  OffboardingErrorCode,
} from "@grasp-os/shared/deployer/hosting";
import { deploymentPrefix } from "@grasp-os/shared/names";
import { and, asc, count, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import {
  deleteD1Database,
  deleteR2Bucket,
  expireAllObjects,
  findD1Database,
} from "../cloudflare/accounts.ts";
import type { CloudflareApi } from "../cloudflare/api.ts";
import {
  deleteTargetScript,
  queryD1,
  removeTargetSecrets,
  secretNamesOf,
  targetMigrationState,
  targetSettings,
  uploadTargetScript,
} from "../cloudflare/workers.ts";
import { actIfChanged, adminDatabase, audit } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  auditEvents,
  clientPlacements,
  clientProvisions,
  clientResources,
  clients,
} from "../db/schema.ts";
import { deployerApi } from "../deploy/context.ts";
import { DeployError } from "../deploy/errors.ts";
import { unregisterHostname } from "../deploy/router.ts";
import {
  oneRelease,
  targetClient,
  targetReleaseOf,
} from "../rollout/targets.ts";
import {
  claimRun,
  currentRun,
  hasEnded,
  holdsClient,
  releaseRun,
  stillHolds,
} from "../runners.ts";
import type { HeldClient } from "../runners.ts";
import { clientInventory, destinationOf, placementOf } from "./inventory.ts";
import type { ClientPlacement, ClientResource } from "./inventory.ts";
import { sendsSettled } from "./operation/sends.ts";
import { assertReleaseCanGo, startClientProvision } from "./operation/start.ts";
import { hasBeenLive, provisionOf } from "./operation/state.ts";
import { stoppedUpload } from "./stopped.ts";
import { startAttempt } from "./workflow.ts";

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
        if (!(await holdsClient(db, held))) {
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

/** Core's database's role in a client's inventory: where its people's sign-in sessions are. */
const coreDatabaseRole = "d1:grasp-os-core";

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
 * Throws `client_busy` unless runner `held` still holds its client: what
 * stopping it checks before each thing it changes. Offboarding's claim has
 * no run behind it, so after a while it reads as gone and another runner
 * may take the client (src/runners.ts, `startingMs`), as it may while
 * offboarding waits for uploads to settle: from then this one changes
 * nothing more, and offboarding again finishes.
 */
const assertHeld = async (
  db: AdminDatabase,
  held: { clientId: string; runId: string }
): Promise<void> => {
  if (!(await holdsClient(db, held))) {
    throw new OffboardingError(
      "client_busy",
      `${held.clientId} was claimed by another runner as it was stopped`
    );
  }
};

/**
 * Stops placed client `held.clientId` in its destination while runner
 * `held` holds it, checked before each change (`assertHeld`), and
 * everything checked against its own inventory first. Each of its scripts
 * gets the stopped version (src/hosting/stopped.ts) with every
 * Durable Object class its inventory records of it, tombstoned ones too,
 * so no class its objects depend on goes missing; then the secrets an
 * upload into a namespace carries over are taken off it. A script that
 * isn't there runs nothing already, and is left so. Then every sign-in
 * session in its core's database ends: a tab open on the release's code
 * goes on running it, which no upload changes, but core reads its session
 * again every few seconds and closes it once it's gone, and answers no
 * call of it meanwhile. A database that isn't there, or never got its
 * sessions table, has none. Each step done again does the same.
 */
const stopClient = async (
  where: Where,
  db: AdminDatabase,
  held: { clientId: string; runId: string },
  placement: ClientPlacement
): Promise<void> => {
  const { clientId } = held;
  const { api, accountId, namespace } = where;
  const recorded = await clientInventory(db, clientId);
  const inventory = recorded.filter(({ deletedAt }) => deletedAt === null);
  for (const row of inventory) {
    assertOwned(row, placement);
  }
  // In the inventory's order: connect, then core.
  for (const script of inventory.filter(
    ({ kind }) => kind === "worker_script"
  )) {
    const target = { accountId, namespace, scriptName: script.physicalName };
    // oxlint-disable-next-line no-await-in-loop -- one after the other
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
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await assertHeld(db, held);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await uploadTargetScript(api, target, stoppedUpload(classes));
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const secrets = secretNamesOf(await targetSettings(api, target));
    if (secrets.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await assertHeld(db, held);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await removeTargetSecrets(api, target, [...secrets]);
    }
  }
  const coreDatabase = inventory.filter(
    ({ role }) => role === coreDatabaseRole
  );
  const resolved = await resolveDatabases(where, coreDatabase);
  const [uuid = null] = resolved.values();
  if (uuid === null) {
    return;
  }
  const [tables = []] = await queryD1(
    api,
    accountId,
    uuid,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions';"
  );
  if (tables.length > 0) {
    await queryD1(api, accountId, uuid, "DELETE FROM sessions;", async () => {
      await assertHeld(db, held);
    });
  }
};

/**
 * Offboards placed client `clientId`, as `staff`, claim-first, as a
 * release starts: it claims the client in place of a runner that ended
 * (refused, `client_busy`, while one still goes), so no release starts or
 * writes while it works, and a runner that ended holds nothing after.
 * Holding it, it takes its hostname out of the router's map, waits for
 * every upload a runner before it still has on its way (`sendsSettled`),
 * then stops it (`stopClient`); only once all that went through does it
 * record the client offboarded, conditional on its claim. One that fails
 * leaves the client recorded as it was, unreachable, and offboarding it
 * again tries again; a live client's next release or Apply settings now
 * runs and routes it. It gives the claim back either way. Offboarding one
 * that is offboarded already does it all again, as a first try that
 * stopped may leave any of it. A client being provisioned again after it
 * was live (taken back) is offboarded the same way, its retention
 * counted from then.
 */
export const offboardPlacedClient = async (
  env: Env,
  staff: Staff,
  clientId: string
): Promise<void> => {
  const db = adminDatabase(env.DB);
  const client = await placedClientOf(db, clientId);
  const domain = configuredClientDomain(env);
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
    // Unreachable first: stopped part way, it's never served.
    await unrouted(env, db, held, `${clientId}.${domain}`);
    // No upload a timed-out attempt still has on its way lands after the
    // stop: holding the client, no new one is sent.
    await sendsSettled(db, clientId);
    await stopClient(
      await whereOf(env, db, client.placement),
      db,
      held,
      client.placement
    );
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
    await releaseRun(db, { clientId, runId });
  }
};

/**
 * Throws unless client `clientId` can be taken back as of `now`, and
 * answers the release it goes back onto and the condition, as SQL, that
 * it can still be, for the write that takes it back: offboarded
 * (`not_offboarded`), live before (`hasBeenLive`: `nothing_deployed`),
 * inside its retention and with none of its resources deleted
 * (`retention_over`: from then deleting it is allowed, and once it began
 * nothing can come back), and onto a release it can take (`assertCanGo`).
 * The release is its pin's or its channel's, else the one its Workers ran
 * together, else its operation's: Workers split between releases by a
 * take-back that stopped part way still go back. Also answers the change
 * the take-back starts on its operation (`changeOf`), as of that read.
 */
const takeBackOf = async (
  env: Env,
  db: AdminDatabase,
  clientId: string,
  now: Date
): Promise<{
  releaseId: string;
  when: SQL;
  operation: { id: string; change: number };
  previousReleaseId: string | null;
  what: "release" | "settings";
}> => {
  const { status, offboardedAt } = await placedClientOf(db, clientId);
  if (status !== "offboarded" || offboardedAt === null) {
    throw new OffboardingError(
      "not_offboarded",
      `${clientId} isn't offboarded`
    );
  }
  const [workers, target, operation, deleted] = await Promise.all([
    targetClient(db, clientId),
    targetReleaseOf(db, clientId),
    provisionOf(db, clientId),
    db
      .select({ role: clientResources.role })
      .from(clientResources)
      .where(
        and(
          eq(clientResources.clientId, clientId),
          isNotNull(clientResources.deletedAt)
        )
      )
      .get(),
  ]);
  if (operation === undefined || !hasBeenLive(operation)) {
    throw new OffboardingError(
      "nothing_deployed",
      `${clientId} was never live`
    );
  }
  const keptSince = new Date(now.getTime() - retentionMs);
  if (offboardedAt <= keptSince || deleted !== undefined) {
    throw new OffboardingError(
      "retention_over",
      `${clientId}'s retention is over, or deleting it began`
    );
  }
  const releaseId =
    target?.releaseId ??
    (workers === undefined ? null : oneRelease(workers.workers)) ??
    operation.releaseId;
  await assertReleaseCanGo(db, env.RELEASES, clientId, releaseId);
  // What it goes on from, as a live client's release does
  // (`startClientRelease`): onto the release it ran, what ran before that;
  // onto another, what every Worker ran, else what ran before.
  const before =
    (workers === undefined ? null : oneRelease(workers.workers)) ??
    operation.previousReleaseId;
  const same = releaseId === operation.releaseId;
  let previousReleaseId = before === releaseId ? null : before;
  if (same) {
    ({ previousReleaseId } = operation);
  }
  return {
    releaseId,
    when: sql`EXISTS (SELECT 1 FROM ${clients} WHERE ${and(
      eq(clients.id, clientId),
      eq(clients.status, "offboarded"),
      gt(clients.offboardedAt, keptSince)
    )}) AND NOT EXISTS (SELECT 1 FROM ${clientResources} WHERE ${and(
      eq(clientResources.clientId, clientId),
      isNotNull(clientResources.deletedAt)
    )}) AND EXISTS (SELECT 1 FROM ${clientProvisions} WHERE ${and(
      eq(clientProvisions.id, operation.id),
      eq(clientProvisions.change, operation.change)
    )})`,
    operation: { id: operation.id, change: operation.change },
    previousReleaseId,
    what: same ? "settings" : "release",
  };
};

/**
 * The change taking client `clientId` back starts on its operation, as
 * runner `held` and `staff`, at `now`: the next change, on `releaseId`,
 * going from no step, run by `held`. Written in the batch that claims it,
 * so a client being taken back never carries what its operation did
 * before: not a step, an error or a done of it, and never its change
 * number, so the restore point taken before migrating is the take-back's
 * own (`snapshot`). Only while `held` holds it, the operation as read.
 */
const changeOf = (
  db: AdminDatabase,
  {
    held,
    staff,
    now,
    releaseId,
    operation,
    previousReleaseId,
    what,
  }: {
    held: HeldClient;
    staff: Staff;
    now: Date;
    releaseId: string;
    operation: { id: string; change: number };
    previousReleaseId: string | null;
    what: "release" | "settings";
  }
) =>
  db
    .update(clientProvisions)
    .set({
      releaseId,
      previousReleaseId,
      status: "running",
      step: null,
      error: null,
      errorDetail: null,
      runId: held.runId,
      change: operation.change + 1,
      what,
      startedBy: staff.email,
      createdAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(clientProvisions.id, operation.id),
        eq(clientProvisions.change, operation.change),
        stillHolds(held)
      )
    );

/**
 * Takes offboarded placed client `clientId` back, as `staff`, while its
 * retention runs, and answers the provisioning attempt that does it.
 * Checked first (`takeBackOf`): a refusal records nothing. Then, as
 * provisioning starts an attempt (`startAttempt`), it claims the client,
 * refused (`already_running`) while anything else holds it, a deletion or
 * an offboarding included; in that batch, and only while it can still be
 * taken back, it's recorded provisioning again, its offboarding cleared,
 * its operation's next change started on its release (`changeOf`), and
 * audited (`client.take_back`). Holding it, the attempt goes on with that
 * change as any provisioning does (`startClientProvision`): having been
 * live, as a live client goes to a release. It's active once that's done;
 * until then, its Setup shows how far it got, with its retry, and the
 * reconciler resumes it as any client being provisioned. Should staff
 * want it stopped again, they offboard it again.
 */
export const takeBackPlacedClient = async (
  env: Env,
  staff: Staff,
  clientId: string,
  now = new Date()
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const client = await placedClientOf(db, clientId);
  const { releaseId, when, ...change } = await takeBackOf(
    env,
    db,
    clientId,
    now
  );
  return await startAttempt(
    env,
    staff,
    clientId,
    { action: "client.take_back", target: client.placement.destinationId },
    async (held) => {
      await startClientProvision(db, env.RELEASES, staff, held, releaseId);
    },
    {
      when,
      following: (held) => [
        db
          .update(clients)
          .set({ status: "provisioning", offboardedAt: null, updatedAt: now })
          .where(
            and(
              eq(clients.id, clientId),
              eq(clients.status, "offboarded"),
              stillHolds(held)
            )
          ),
        changeOf(db, { held, staff, now, releaseId, ...change }),
      ],
    }
  );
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
 * Throws unless client `clientId` may be deleted as of `now`: offboarded
 * (`not_offboarded`), its retention over (`retention_running`). Answers
 * from when it may be, and its placement.
 */
const deletableOf = async (
  db: AdminDatabase,
  clientId: string,
  now: Date
): Promise<{ allowedFrom: number; placement: ClientPlacement }> => {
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
  return { allowedFrom, placement: client.placement };
};

/**
 * Deletes client `held.clientId`'s resources while runner `held.runId`
 * holds it (`deletePlacedClient`), stopping before any resource once it
 * no longer does.
 */
const deleteHeld = async (
  env: Env,
  db: AdminDatabase,
  staff: Staff,
  {
    clientId,
    runId,
    placement,
    exportConfirmed,
    allowedFrom,
  }: {
    clientId: string;
    runId: string;
    placement: ClientPlacement;
    exportConfirmed: boolean;
    allowedFrom: number;
  }
): Promise<Deletion> => {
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
    if (!(await holdsClient(db, { clientId, runId }))) {
      throw new OffboardingError(
        "client_busy",
        `${clientId} was claimed by another runner as it was deleted`
      );
    }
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
 * Deletes offboarded placed client `clientId`'s resources from its
 * destination, as `staff`, each recorded deleted as it goes; a bucket that
 * still holds objects expires them and is deleted by a later run. Refused
 * unless the client is offboarded, the retention window since is over
 * (`now`), staff confirm that no export was made (`exportConfirmed`, until
 * GRA-413), and nothing works on it. It claims the client first, as
 * offboarding does, refused (`client_busy`) while anything else holds it,
 * a taking back included; holding it, it checks the client again, and
 * before each resource that it still holds it. Audited with what it did.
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
  if (!exportConfirmed) {
    throw new OffboardingError(
      "export_unconfirmed",
      `Deleting ${clientId} wants staff to confirm no export of it was made`
    );
  }
  const db = adminDatabase(env.DB);
  const { allowedFrom, placement } = await deletableOf(db, clientId, now);
  const ended = await assertIdle(env, clientId);
  const runId = await claimRun(
    db,
    staff,
    clientId,
    ended,
    {
      action: "client.deleting",
      clientId,
      target: placement.destinationId,
      ...(ended === null ? {} : { detail: { replaces: ended } }),
    },
    // No run starts for it, as for offboarding (`offboardPlacedClient`).
    {
      kind: "provision_placed",
      runId: `${clientId}-delete-${crypto.randomUUID().slice(0, 8)}`,
    }
  );
  if (runId === undefined) {
    throw new OffboardingError(
      "client_busy",
      `Another runner claimed ${clientId} as it was deleted`
    );
  }
  try {
    // Again, holding it: nothing took it back meanwhile.
    await deletableOf(db, clientId, now);
    return await deleteHeld(env, db, staff, {
      clientId,
      runId,
      placement,
      exportConfirmed,
      allowedFrom,
    });
  } finally {
    await releaseRun(db, { clientId, runId });
  }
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
  const countBy = async (deleted: boolean) => {
    const counted = await db
      .select({ clientId: clientResources.clientId, resources: count() })
      .from(clientResources)
      .where(
        deleted
          ? isNotNull(clientResources.deletedAt)
          : isNull(clientResources.deletedAt)
      )
      .groupBy(clientResources.clientId);
    return new Map(
      counted.map(({ clientId, resources }) => [clientId, resources])
    );
  };
  const [left, gone, operations] = await Promise.all([
    countBy(false),
    countBy(true),
    db
      .select({
        clientId: clientProvisions.clientId,
        change: clientProvisions.change,
        status: clientProvisions.status,
      })
      .from(clientProvisions)
      .innerJoin(clients, eq(clients.id, clientProvisions.clientId))
      .where(eq(clients.status, "offboarded")),
  ]);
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
        deleted: gone.get(row.clientId) ?? 0,
        wasLive: hasBeenLive(
          operations.find(({ clientId }) => clientId === row.clientId)
        ),
        emptying: emptying.get(row.clientId) ?? [],
      },
    ];
  });
};
