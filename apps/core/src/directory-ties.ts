import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import type { DirectoryProvider } from "@grasp-os/shared/directory";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { directoryProviderId, providerIds } from "./auth/config.ts";
import { entraSubject } from "./auth/erased-people.ts";
import { keptMember, memberMayAct, notBanned } from "./auth/membership-sql.ts";
import { accounts, directoryPeople } from "./db/core/schema.ts";

// Who of the directory's people is which member (GRA-2056): the one rule
// that ties them, by the provider's ID and the tenant a verified sign-in
// named, never an address; used by the daily read (directory-people.ts)
// for every row, by sign-in (auth.ts) for the person signing in, and by
// erasure (organization/erasure/person-erasure.ts) to find a person's rows.
// Apart from the read, which reaches connect, so sign-in imports none of it.

/**
 * A directory the daily read keeps the people of, and how a sign-in names
 * one of them: a second provider is one more of these.
 */
export interface DirectoryKind {
  provider: DirectoryProvider;
  /** The sign-in provider (auth/config.ts) whose accounts name its people. */
  signInProvider: string;
  /**
   * The provider of the accounts the directory itself made its people
   * members under, before they signed in (auth/directory-members.ts): the
   * same ID, and the tenant it was read in, until their first sign-in
   * takes the member over (auth.ts `adoptDirectoryMember`). Null for a
   * directory whose people become members only as they sign in: no first
   * sign-in takes a made member over but Entra's, by its object ID.
   */
  madeProvider: string | null;
  /**
   * The column of an account holding the provider's ID of its person, as
   * the provider gave it: a sign-in's, which ties them, or another of
   * theirs that carries the same ID (one the directory made from a Teams
   * message), which only their erasure reads. Compared lower case, as the
   * directory's rows keep IDs, by the index on it with `lower()`
   * (`accounts_provider_oid_lower_idx`, `accounts_provider_account_lower_idx`):
   * no other comparison of it changes.
   */
  signedInAs: SQLiteColumn;
  /**
   * The subject erasure keeps of a person with provider ID `id`
   * (auth/erased-people.ts).
   */
  subjectOf: (id: string) => string;
  /** The tenant the deployment signs people in from, which alone its directory may be. */
  tenantIn: (config: SignInConfig) => string | undefined;
}

/**
 * Microsoft Entra: its object ID, which Graph answers as the user's `id`
 * and Entra's ID tokens as `oid`, in the tenant (`tid`).
 */
export const entra: DirectoryKind = {
  provider: "microsoft-directory",
  signInProvider: providerIds.entra,
  madeProvider: directoryProviderId,
  signedInAs: accounts.oid,
  subjectOf: entraSubject,
  tenantIn: (config) => config.entra?.tenantId,
};

/**
 * Google Workspace: its user ID, which the Admin SDK answers as the user's
 * `id` and Google's ID tokens as `sub` (shown on a real Workspace, 19 Nov,
 * GRA-2056), kept as the sign-in account's own ID, in the Workspace its
 * `hd` names. Erasure keeps a Google account by that same ID
 * (auth/erased-people.ts `subjectsOf`: `google:<sub>`).
 */
const google: DirectoryKind = {
  provider: "google-directory",
  signInProvider: providerIds.google,
  madeProvider: null,
  signedInAs: accounts.accountId,
  subjectOf: (id) => `${providerIds.google}:${id}`,
  tenantIn: (config) => config.google?.hostedDomain,
};

/** The directories read daily. */
export const directoryKinds: readonly DirectoryKind[] = [entra, google];

/**
 * That an account is one naming a person of `kind`, as SQL: their sign-in,
 * or the account the directory made them a member under before they
 * signed in. Either carries the provider's ID, sought by
 * `accounts_provider_oid_lower_idx`.
 */
export const namingAccount = (kind: DirectoryKind): SQL =>
  inArray(
    accounts.providerId,
    kind.madeProvider === null
      ? [kind.signInProvider]
      : [kind.signInProvider, kind.madeProvider]
  );

/**
 * That an account names the person of `kind` with provider ID `id`, as SQL:
 * the one rule for whether Grasp knows them already, whoever asks. The ID
 * in whatever case, by the index with `lower()` (`signedInAs`).
 */
export const accountNaming = (kind: DirectoryKind, id: SQL | string): SQL =>
  sql`${namingAccount(kind)} AND lower(${kind.signedInAs}) = lower(${id})`;

/** Whom Grasp has under an Entra object ID, and how they stand. */
export interface EntraPerson {
  userId: string;
  /**
   * A member who may act; someone an admin removed or the directory
   * suspended; or neither: someone who signed in and is no member yet, in
   * the middle of their first sign-in or having come for an interview alone.
   */
  standing: "member" | "banned" | "none";
  /** Whether they signed in, not the directory alone naming them. */
  signedIn: boolean;
}

/**
 * Whom Grasp has under the Entra object ID `oid` (`accountNaming`), null for
 * nobody: the member, where an account of someone who is none names it too.
 */
export const entraPersonOf = async (
  env: Pick<Env, "DB">,
  oid: string
): Promise<EntraPerson | null> => {
  const active = memberMayAct(accounts.userId);
  const banned = sql`NOT ${notBanned(accounts.userId)}`;
  const signedIn = sql`${accounts.providerId} = ${entra.signInProvider}`;
  const [row] = await drizzle(env.DB)
    .select({
      userId: accounts.userId,
      active: sql<number>`${active}`,
      banned: sql<number>`${banned}`,
      signedIn: sql<number>`${signedIn}`,
    })
    .from(accounts)
    .where(accountNaming(entra, oid))
    .orderBy(sql`${active} DESC`, sql`${banned} DESC`, sql`${signedIn} DESC`)
    .limit(1);
  if (row === undefined) {
    return null;
  }
  const notMember = row.banned === 1 ? "banned" : "none";
  return {
    userId: row.userId,
    standing: row.active === 1 ? "member" : notMember,
    signedIn: row.signedIn === 1,
  };
};

/**
 * The member tied to the row being written (both sides compared through
 * `lower()`: the row's ID is lower case already, and so written, SQLite
 * seeks the account by `accounts_provider_oid_lower_idx` rather than
 * scanning the provider's accounts): the one whose account of `kind`
 * (`namingAccount`) names the row's ID in the row's tenant, while they are
 * a member. The tenant is the one a verified sign-in named, or the one the
 * directory read the person in as it made their account. Two accounts
 * can name one ID: a sign-in for an interview alone, while onboarding's
 * gate is closed, makes a user who is no member, beside the member the
 * directory made. The tie names only a member, so it is that one; the
 * lowest user ID if ever two.
 */
const tiedMember = (kind: DirectoryKind): SQL => sql`(
  SELECT ${accounts.userId} FROM ${accounts}
  WHERE ${namingAccount(kind)}
    AND lower(${kind.signedInAs}) = lower(${directoryPeople.accountId})
    AND lower(${accounts.verifiedTenant}) = ${directoryPeople.tenant}
    AND ${keptMember(accounts.userId)}
  ORDER BY ${accounts.userId}
  LIMIT 1
)`;

/**
 * Ties the rows of `kind` that `scope` holds for to their member, as
 * `tiedMember` finds them now: the one rule, at the read for every row and
 * at sign-in for that person's.
 */
export const tieDirectoryPeople = (
  db: DrizzleD1Database,
  kind: DirectoryKind,
  scope: SQL
) =>
  db
    .update(directoryPeople)
    .set({ userId: tiedMember(kind) })
    .where(and(eq(directoryPeople.provider, kind.provider), scope));

/**
 * Ties the directory's rows of whoever `userId`'s sign-in accounts name,
 * as they sign in (auth.ts): the read's own rule, for their rows alone.
 */
export const tieSignedIn = async (env: Env, userId: string): Promise<void> => {
  const db = drizzle(env.DB);
  for (const kind of directoryKinds) {
    // oxlint-disable-next-line no-await-in-loop -- one provider at a time
    await tieDirectoryPeople(
      db,
      kind,
      sql`${directoryPeople.accountId} IN (
        SELECT lower(${kind.signedInAs}) FROM ${accounts}
        WHERE ${accounts.userId} = ${userId}
          AND ${accounts.providerId} = ${kind.signInProvider}
      )`
    );
  }
};

/**
 * Deletes the directory's rows of a person being erased
 * (organization/erasure/person-erasure.ts, the identity area), in the batch
 * that deletes their accounts, before it does: the rows tied to `userId`, and
 * those of every ID any account of theirs carries, whichever provider's, tied
 * or not (the tie lasts only while they are a member, and is only ever a
 * sign-in's; the directory made Teams writers members under an account of its
 * own). The read writes none of them again: the keyed hash of each subject
 * stays (auth/erased-people.ts).
 */
export const forgetDirectoryPeople = (db: DrizzleD1Database, userId: string) =>
  db.delete(directoryPeople).where(
    or(
      eq(directoryPeople.userId, userId),
      ...directoryKinds.map(
        (
          kind
        ) => sql`(${directoryPeople.provider} = ${kind.provider} AND ${directoryPeople.accountId} IN (
          SELECT lower(${kind.signedInAs}) FROM ${accounts}
          WHERE ${accounts.userId} = ${userId}
            AND ${kind.signedInAs} IS NOT NULL
        ))`
      )
    )
  );
