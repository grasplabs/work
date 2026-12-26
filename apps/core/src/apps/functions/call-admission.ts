import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { drizzle } from "drizzle-orm/d1";

import { guestRead } from "../../auth/guest-codes.ts";
import { memberFrom, memberReads } from "../../auth/identity.ts";
import type { Member } from "../../auth/identity.ts";
import { listedStoreRead } from "../../data-stores.ts";
import { appRoleReads, decidedFunctionRoles } from "../access.ts";
import type { FunctionRoles } from "../access.ts";
import {
  deliveryStateFrom,
  deliveryStateQuery,
} from "../address/page-delivery.ts";
import type { DeliveryState, FrameBuild } from "../address/page-delivery.ts";
import { appRead, currentVersionSql, toApp } from "../apps.ts";
import {
  boundStoreSql,
  manifestReads,
  releaseFrom,
  verifiedNow,
} from "../versions/releases.ts";
import type { ManifestRows, Release } from "../versions/releases.ts";
import { formListenersRead } from "../webhook-queue.ts";

// How a call of an App's functions is let in: everything it is admitted
// on, read in one batch, and so as one snapshot of the database in one
// round trip (D1 runs a batch's statements in one transaction): who calls
// (their membership, teams and whether they are a guest), the App and
// their role in it, what core holds for the build the call runs (its
// delivery), the App's current release, which of its package graphs are
// still in force, the store it binds, and who hears its forms. Each step
// of the call then decides from that snapshot, in the order its refusals
// have always come, instead of reading again: the App's role, the build's
// delivery before the call, the release and its packages, its store, the
// call's first gate (its start) and the form a page's mutation commits.
//
// What it never replaces: a check made again on purpose, later in the
// same call, which reads anew: the gate before each commit and each
// resource request (`authorize`), the build's delivery before the answer
// (`withDelivery`), and every check of a call that outlives its request (a
// stream's relay, a keyed action's answer). The snapshot is the call's
// alone, never kept past the call that read it, but for the live queries
// of one page, which share one read after they asked for it, within a
// second (apps/address/query-subscriptions.ts `#look`). A page's call reads it
// as it arrives (apps/address/page-calls.ts), a streaming action's once its body has,
// so between it and the call's first gate lies only core's own work, of
// milliseconds, unless the release had to be verified from storage, which
// can take seconds: then that gate reads again (`rolesAdmitted`), as does
// one after a caller's own check (an agent's permission).

/** A call of an App's functions as core admitted it, from one snapshot. */
export interface AdmittedCall {
  /** Whom it admitted: the person every step of the call is for. */
  readonly userId: string;
  /** The App, which they have a role in and which isn't archived. */
  readonly app: App;
  /** What they may do through its functions (`functionRoles`). */
  readonly roles: FunctionRoles;
  /** What core held for the build the call runs (apps/address/page-delivery.ts). */
  readonly standing: DeliveryState;
  /** The App's current release, as sealed, and its store binding. */
  readonly release: ManifestRows;
  /** Whether the inventory lists that release's store, not deleted. */
  readonly storeListed: boolean;
  /** When the first of the App's webhooks to hear forms was added. */
  readonly formsHeardSince: Date | null;
}

/**
 * Everything a call of `app` by `userId`, running `build` (none: code
 * core didn't serve), is admitted on, read now in one batch: for a
 * caller that says who calls from it (`callerIn`) before it is decided
 * (`admittedFrom`).
 */
export const readCall = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  userId: string,
  app: string,
  build?: FrameBuild
) => {
  const db = drizzle(env.DB);
  const current = currentVersionSql(app);
  const [membershipRead, teamsRead] = memberReads(env, db, userId);
  const [sharesRead, grantsRead] = appRoleReads(db, userId, app);
  const [manifestRead, bindingRead] = manifestReads(db, app, current);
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
  ] = await db.batch([
    membershipRead,
    guestRead(db, userId),
    appRead(db, app),
    teamsRead,
    sharesRead,
    grantsRead,
    deliveryStateQuery(db, app, build),
    manifestRead,
    bindingRead,
    listedStoreRead(db, boundStoreSql(app, current)),
    formListenersRead(db, app),
  ]);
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
 * whether they are a guest. Who that makes them is their session's to
 * say (identity.ts `sessionPerson`).
 */
export const callerIn = (
  rows: CallRows
): { member: Member | undefined; guest: boolean } => ({
  member: memberFrom(rows.userId, rows.membership, rows.teams),
  guest: rows.guest[0]?.guest === 1,
});

/**
 * Who `by`, the person a connection's session says (rpc.ts), is now, as
 * `rows` read them in the call's own batch: a member with the role and
 * teams their membership has now, or a guest while they still are one.
 * Undefined once they are neither, or a staff session's person no longer
 * is staff, or a member's is: as `sessionPerson` decides it for a
 * request's cookie (identity.ts), so a call over a connection sees a
 * membership ended or changed as soon as a request would.
 */
export const callerNow = (
  by: Identity,
  rows: CallRows
): Identity | undefined => {
  const { member, guest } = callerIn(rows);
  if (by.guest === true) {
    return guest ? by : undefined;
  }
  return member !== undefined && member.staff === by.staff
    ? { ...by, role: member.role, teams: member.teams }
    : undefined;
};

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
  if (by.userId !== rows.userId) {
    throw new Error("An admission was read for someone else");
  }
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
    userId: by.userId,
    app,
    roles,
    standing: deliveryStateFrom(rows.standing, rows.build),
    release: rows.release,
    storeListed: rows.stores.length > 0,
    formsHeardSince: rows.formListeners[0]?.createdAt ?? null,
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
  app: unknown
): Promise<AdmittedCall> => {
  const id = appIdSchema.safeParse(app);
  if (!id.success) {
    throw appErrors.create("app.not_found");
  }
  return await admittedFrom(env, by, await readCall(env, by.userId, id.data));
};

/**
 * The release of the App's current version `admitted` read, verified
 * (apps/versions/releases.ts `releaseFrom`): `version.not_sealed` while none is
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
 * Throws unless `release` is the one `admitted` read, for whom it read
 * it: a call runs only what its own admission let in.
 */
export const requireAdmitted = (
  admitted: AdmittedCall,
  by: Pick<Identity, "userId">,
  release: Release
): void => {
  if (
    by.userId !== admitted.userId ||
    release.manifest.resourceId !== admitted.app.id ||
    release.manifest.resourceVersion !== admitted.app.currentVersion
  ) {
    throw new Error("A call ran on someone else's admission");
  }
};

/**
 * What `by` may do through the functions of `release`, the one `admitted`
 * read, as the call's start, its first gate, is decided: what the
 * admission read, unless the release had to be verified from storage in
 * this call (`verifiedNow`), which may take seconds, or the caller has a
 * check of its own to make first (`stillAllowed`); undefined then, and
 * the gate reads again, as every later gate does.
 */
export const rolesAdmitted = (
  admitted: AdmittedCall,
  release: Release,
  stillAllowed: (() => Promise<void>) | undefined
): FunctionRoles | undefined =>
  stillAllowed === undefined && !verifiedNow(release)
    ? admitted.roles
    : undefined;
