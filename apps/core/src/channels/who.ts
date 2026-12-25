import type { DirectoryPerson } from "@grasp-os/shared/directory";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  directoryProviderId,
  providerIds,
  signInConfig,
} from "../auth/config.ts";
import { memberMayAct } from "../auth/membership-sql.ts";
import { accounts } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { entraDirectoryOf } from "../onboarding/directory.ts";
import { mayComeIn } from "../onboarding/gate.ts";
import { personOnChannel } from "./accounts.ts";

// Who is writing on a chat platform, by the id the platform verified and
// nothing else: never a display name, an email or a phone number, which
// anyone can set to someone else's (threat model R15).
//
// - Teams: by the sender's Entra object id (`from.aadObjectId`), which the
//   person's own Microsoft sign-in to Grasp kept in `accounts.oid`, or the
//   organization's directory did before they ever signed in
//   (auth/directory-members.ts). Only the client's own Entra sign-in and
//   directory count: a Grasp staff account (another tenant's) is never
//   matched.
// - Every other platform: by the account the person linked to Grasp
//   (channels/accounts.ts).

/** Who wrote a message, as far as Grasp knows them. */
export type Writer =
  /**
   * An active member of the organization: their user id, and whether only
   * the directory knows them, as they never signed in.
   */
  | { kind: "member"; userId: string; fromDirectory: boolean }
  /** Someone Grasp knew who is no longer a member. */
  | { kind: "removed" }
  /** Someone Grasp doesn't know on this platform. */
  | { kind: "unknown" };

/**
 * Whose accounts name the client's own people by Entra object id: their
 * sign-in, and their directory.
 */
const theirProviders = [providerIds.entra, directoryProviderId];

/** Whether an account is from its person's own sign-in, not the directory. */
const signedIn = sql`${accounts.providerId} = ${providerIds.entra}`;

/** The Teams sender whose Entra object id is `oid`. */
const teamsWriter = async (env: Env, oid: string): Promise<Writer> => {
  const [row] = await drizzle(env.DB)
    .select({
      userId: accounts.userId,
      active: sql<number>`${memberMayAct(accounts.userId)}`,
      signedIn: sql<number>`${signedIn}`,
    })
    .from(accounts)
    .where(
      and(eq(accounts.oid, oid), inArray(accounts.providerId, theirProviders))
    )
    .orderBy(sql`${memberMayAct(accounts.userId)} DESC`, sql`${signedIn} DESC`)
    .limit(1);
  if (row === undefined) {
    return { kind: "unknown" };
  }
  return row.active === 1
    ? { kind: "member", userId: row.userId, fromDirectory: row.signedIn !== 1 }
    : { kind: "removed" };
};

/**
 * The person the organization's Microsoft directory holds under the Entra
 * object id `oid`: none when it holds nobody by it, or only a guest or a
 * disabled account; when no directory of the client's own tenant is
 * connected; or while the company is onboarding and lets only its admins
 * in. Undefined when the directory can't be read just now.
 */
export const inDirectory = async (
  env: Env,
  oid: string
): Promise<DirectoryPerson | null | undefined> => {
  const config = signInConfig(env);
  if (config === undefined || !(await mayComeIn(env, config))) {
    return null;
  }
  try {
    const connection = await entraDirectoryOf(env);
    if (connection === undefined) {
      return null;
    }
    const { tenant, person } = await env.CONNECT.lookUpInDirectory({
      connectionId: connection.id,
      id: oid,
    });
    return tenant.toLowerCase() === connection.tenant.toLowerCase()
      ? person
      : null;
  } catch (error) {
    log.warn("channel.directory_unread", errorFields(error));
    return undefined;
  }
};

/**
 * Who `senderId` is on `platform`: on Teams the sender's Entra object id,
 * elsewhere the platform's own verified sender id.
 */
export const writerOf = async (
  env: Env,
  platform: string,
  senderId: string
): Promise<Writer> => {
  if (platform === "teams") {
    return await teamsWriter(env, senderId);
  }
  const userId = await personOnChannel(env, platform, senderId);
  return userId === null
    ? { kind: "unknown" }
    : { kind: "member", userId, fromDirectory: false };
};

/**
 * The organization's active members among the Teams users whose Entra
 * object ids are `oids`, by object id: their user ids. Anyone else (no
 * longer a member, or unknown to Grasp) isn't in it.
 */
export const teamsMembers = async (
  env: Env,
  oids: readonly string[]
): Promise<Map<string, string>> => {
  if (oids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({ oid: accounts.oid, userId: accounts.userId })
    .from(accounts)
    .where(
      and(
        inList(accounts.oid, oids),
        inArray(accounts.providerId, theirProviders),
        memberMayAct(accounts.userId)
      )
    )
    // Of two under one object id, who signed in, as for a sender
    // (`teamsWriter`): the last one stays in the map.
    .orderBy(signedIn);
  return new Map(
    rows.flatMap(({ oid, userId }) => (oid === null ? [] : [[oid, userId]]))
  );
};
