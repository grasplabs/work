import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import type { Identity } from "@grasp-os/shared/rpc";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { providerIds } from "../auth/config.ts";
import { memberOf as memberOfUser } from "../auth/identity.ts";
import { accounts, users } from "../db/core/schema.ts";

/**
 * The accounts `userId` signs in with, as connect needs them, read now:
 * Entra ones by their object ID, which is the same for every app in the
 * tenant; Google ones by their subject.
 */
export const signInAccountsOf = async (
  env: Env,
  userId: string
): Promise<ConnectionPerson["accounts"]> => {
  const signIns = await drizzle(env.DB)
    .select({
      providerId: accounts.providerId,
      accountId: accounts.accountId,
      oid: accounts.oid,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));
  const accountsOf: ConnectionPerson["accounts"] = [];
  for (const { providerId, accountId, oid } of signIns) {
    if (providerId === providerIds.entra && oid !== null) {
      accountsOf.push({ provider: "microsoft", subject: oid });
    } else if (providerId === providerIds.google) {
      accountsOf.push({ provider: "google", subject: accountId });
    }
  }
  return accountsOf;
};

/**
 * The person as connect needs them: who, their role, and the accounts they
 * sign in with (a personal connection must be to one of them), read now
 * (`signInAccountsOf`).
 */
export const personOf = async (
  env: Env,
  {
    userId,
    role,
    staff,
    email,
  }: Pick<Identity, "userId" | "role" | "staff" | "email">
): Promise<ConnectionPerson> => ({
  userId,
  role,
  staff,
  email,
  accounts: await signInAccountsOf(env, userId),
});

/**
 * The member `userId` as core's decisions take them (`identity`, as a
 * session would give it, with only what a decision reads) and as connect
 * names them (`person`), while they are a member; null otherwise.
 */
export const memberOf = async (
  env: Env,
  userId: string
): Promise<{ identity: Identity; person: ConnectionPerson } | null> => {
  const [member, [user]] = await Promise.all([
    memberOfUser(env, userId),
    drizzle(env.DB)
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
  ]);
  if (member === undefined || user === undefined) {
    return null;
  }
  const identity: Identity = {
    userId,
    email: user.email,
    name: user.name,
    role: member.role,
    teams: [],
    // Grasp's staff too, as the admin they are here (auth/identity.ts).
    staff: member.staff,
    expiresAt: new Date().toISOString(),
  };
  return { identity, person: await personOf(env, identity) };
};
