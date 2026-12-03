import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appRoleReads, decidedFunctionRoles } from "./app-access.ts";
import type { FunctionRoles } from "./app-access.ts";
import { boundStoreSql, manifestReads, releaseFrom } from "./app-releases.ts";
import type { ManifestRows, Release } from "./app-releases.ts";
import { formListenersRead } from "./app-webhook-queue.ts";
import { toApp } from "./apps.ts";
import { guestRead } from "./auth/guest-codes.ts";
import { memberFrom, memberReads } from "./auth/identity.ts";
import type { Member } from "./auth/identity.ts";
import { listedStore, listedStoreRead } from "./data-stores.ts";
import type { OpenStore } from "./data-stores.ts";
import { apps } from "./db/core/schema.ts";
import { standingFrom, standingRead } from "./page-delivery.ts";
import type { LeasedBuild, Standing } from "./page-delivery.ts";
import { noStore } from "./release-runner.ts";

// How a call of an App's functions is let in: everything it is admitted
// on, read in one batch, and so as one snapshot of the database in one
// round trip (D1 runs a batch's statements in one transaction): who calls
// (their membership, teams and whether they are a guest), the App and
// their role in it, what core holds for the build the call runs (its
// delivery), the App's current release and the store it binds, and who
// hears its forms. Each step of the call then decides from that snapshot,
// in the order its refusals have always come, instead of reading again:
// the App's role, the build's delivery before the call, the release, its
// store, the function host's first gate (the call's start) and the form
// a page's mutation commits.
//
// What it never replaces: a check made again on purpose, later in the
// same call, which reads anew: the gate before each commit and each
// resource request (`authorize`), the build's delivery before the answer
// (`delivering`), and every check of a call that outlives its request (a
// stream's relay, a keyed action's answer). The snapshot is the call's
// alone: nothing keeps it past the request that read it.

/** A call of an App's functions as core admitted it, from one snapshot. */
export interface AdmittedCall {
  /** The App, which the caller has a role in and which isn't archived. */
  readonly app: App;
  /**
   * What the caller may do through its functions (`functionRoles`):
   * what the function host's first gate, the call's start, is answered.
   */
  readonly roles: FunctionRoles;
  /** What core held for the build the call runs (page-delivery.ts). */
  readonly standing: Standing;
  /** The App's current release, as sealed, and its store binding. */
  readonly release: ManifestRows;
  /** The store that release binds, if the inventory lists it. */
  readonly stores: readonly { id: string }[];
  /** The first of the App's webhooks to hear forms (`formHeard`). */
  readonly formListeners: readonly { createdAt: Date }[];
}

/**
 * Everything a call of `app` by `userId`, running `build` (none: code
 * core didn't serve), is admitted on, as statements for one batch.
 */
const callReads = (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string,
  app: string,
  build: LeasedBuild | undefined
) => {
  const db = drizzle(env.DB);
  const current = sql`(SELECT ${apps.currentVersion} FROM ${apps} WHERE ${apps.id} = ${app})`;
  const [membership, teams] = memberReads(env, db, userId);
  return [
    membership,
    guestRead(db, userId),
    db
      .select()
      .from(apps)
      .where(and(eq(apps.id, app), isNull(apps.removedAt)))
      .limit(1),
    teams,
    ...appRoleReads(db, userId, app),
    standingRead(db, app, build),
    ...manifestReads(db, app, current),
    listedStoreRead(db, boundStoreSql(app, current)),
    formListenersRead(db, app),
  ] as const;
};

/**
 * Everything a call of `app` by `userId` is admitted on, read now in one
 * round trip: for a caller that says who calls from it (`callerIn`)
 * before it is decided (`admittedFrom`).
 */
export const readCall = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string,
  app: string,
  build: LeasedBuild | undefined
) => {
  const [
    membership,
    guest,
    appRows,
    teams,
    shares,
    grants,
    standing,
    manifest,
    binding,
    stores,
    formListeners,
  ] = await drizzle(env.DB).batch(callReads(env, userId, app, build));
  return {
    userId,
    build,
    membership,
    guest,
    appRows,
    teams,
    shares,
    grants,
    standing,
    release: [manifest, binding] as const,
    stores,
    formListeners,
  };
};

/** What a call is admitted on, as `readCall` read it. */
export type CallRows = Awaited<ReturnType<typeof readCall>>;

/**
 * Who calls, as `rows` read them: their membership (`memberFrom`), and
 * whether they are a guest. Who that makes them is the session's to say
 * (identity.ts `sessionPerson`).
 */
export const callerIn = (
  rows: CallRows
): { member: Member | undefined; guest: boolean } => ({
  member: memberFrom(rows.userId, rows.membership, rows.teams),
  guest: rows.guest[0]?.guest === 1,
});

/**
 * The call `rows` read, for `by`, decided as it always was: refused as
 * `app.not_found` to anyone without a role in the App, as to an App that
 * isn't there; `app.unreadable` or `app.archived` as `functionRoles`
 * refuses them.
 */
export const admittedFrom = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "guest">,
  rows: CallRows
): Promise<AdmittedCall> => {
  const [row] = rows.appRows;
  if (row === undefined) {
    throw appErrors.create("app.not_found");
  }
  const app = toApp(row);
  const roles = await decidedFunctionRoles(env, by, app.id, [
    [
      {
        id: row.id,
        owner: row.ownerId,
        currentVersion: row.currentVersion,
        archivedAt: row.archivedAt,
      },
    ],
    rows.teams,
    rows.shares,
    rows.grants,
  ]);
  return {
    app,
    roles,
    standing: standingFrom(rows.standing, rows.build),
    release: rows.release,
    stores: rows.stores,
    formListeners: rows.formListeners,
  };
};

/**
 * The call of `app` by `by` admitted (`readCall`, `admittedFrom`), for a
 * caller that knows who calls already: an agent's, a workflow's, or a
 * live query's read.
 */
export const admitCall = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "guest">,
  app: unknown,
  build?: LeasedBuild
): Promise<AdmittedCall> => {
  const id = appIdSchema.safeParse(app);
  if (!id.success) {
    throw appErrors.create("app.not_found");
  }
  return await admittedFrom(
    env,
    by,
    await readCall(env, by.userId, id.data, build)
  );
};

/**
 * The release of the App's current version `admitted` read, verified
 * (app-releases.ts `releaseFrom`): `version.not_sealed` while none is
 * current, and the release's own refusals.
 */
export const admittedRelease = async (
  env: Env,
  admitted: AdmittedCall
): Promise<Release> => {
  const { id, currentVersion } = admitted.app;
  if (currentVersion === null) {
    throw versionErrors.create("version.not_sealed");
  }
  return await releaseFrom(
    env,
    { app: id, version: currentVersion },
    admitted.release
  );
};

/**
 * The store `release`, the one `admitted` read, binds, as its call opens
 * it: none for a release without tables; `data.store_unavailable` once the
 * inventory doesn't list it.
 */
export const admittedStore = (
  env: Pick<Env, "DATA_STORES" | "DURABLE_OBJECT_JURISDICTION">,
  admitted: AdmittedCall,
  release: Release
): OpenStore =>
  release.store === null
    ? noStore()
    : listedStore(env, release.store.storeId, admitted.stores);
