import { toHex } from "@grasp-os/shared/encoding";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { erasedSubjects, personErasures } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { hmacKeyFrom } from "../platform/derived-keys.ts";

// Who was erased (GRA-903, organization/erasure/person-erasure.ts), by the
// email that was theirs: their address is gone from `users`, so this is what
// keeps them out when they sign in (auth.ts) or are invited
// (organization/members.ts) again under it. Kept apart so sign-in reads it
// without the erasure itself.
//
// The hash is an HMAC under a key derived for this purpose alone from the
// deployment's erasure key (`ERASURE_KEY`), which core holds for nothing
// else: whoever holds the database alone can't tell whose address a hash
// is, nor test a guess. Each hash keeps the version of the key it was made
// with (`emailKeyVersion`); one of an older version matches nothing.
//
// The erasure key never rotates: a hash of an address that is gone can't
// be made again under a new key, so a key that changed would let everyone
// erased before it in again. Hosted, the deployer derives it from its
// client key at a generation no rotation raises
// (apps/deployer/src/deploy/secrets.ts); on-prem, the install sets it once
// and keeps it. A leak of it together with the database lets the holder
// test guessed addresses and subjects against the hashes, and replacing it
// would let every erased person in again: it is kept as the client key is.
//
// The hash keeps out an address, not a person: one the company gives to
// someone else later stays out too, until an admin releases it
// (`releaseAddress`, organization/members.ts), audited. Released, it lets in
// whoever signs in under it: the erased person too, if their IdP still has it.

// Their sign-in identities too, by the verified subject each IdP or
// chat platform names them with (`subjectsOf`): the email alone keeps out
// an address, and someone the directory made a member before they ever
// signed in had none of their own (a placeholder, directory-members.ts).
// Without these, their next Teams message, an unknown sender once their
// accounts went, would make them a member again from the directory, and so
// would their first Microsoft sign-in. Kept as keyed hashes under a key of
// their own, like the email's. Unlike an address, a subject is never given
// to someone else (an Entra object id names one account for good), so no
// admin releases one.

/** The shortest erasure key core takes, in characters. */
const erasureKeyMinLength = 32;

/**
 * The HMAC key for `purpose`, derived (HKDF) from the deployment's erasure
 * key. Throws while core has none, or one too short to keep a guess out:
 * nobody erased is let in for want of a key.
 */
const erasureHmacKey = async (
  env: Pick<Env, "ERASURE_KEY">,
  purpose: string
): Promise<CryptoKey> => {
  const secret: unknown = env.ERASURE_KEY;
  if (typeof secret !== "string" || secret.length < erasureKeyMinLength) {
    throw new TypeError(
      `ERASURE_KEY must be at least ${erasureKeyMinLength} characters`
    );
  }
  return await hmacKeyFrom(secret, purpose, ["sign"]);
};

/** The version of the key emails are hashed with now. */
export const emailKeyVersion = 2;

/** What the key is for, by its version: none other derives it. */
const emailKeyPurpose = `person-erasure.email.v${emailKeyVersion}`;

/**
 * An address as the erasure compares it: trimmed and lower case, so two
 * spellings of one address are one.
 */
export const normalizedEmail = (email: string): string =>
  email.trim().toLowerCase();

/**
 * A keyed hash of `email`, normalized (`normalizedEmail`), under the key of version
 * `emailKeyVersion`: what keeps an erased person out once their email is
 * gone, never the email itself.
 */
export const emailHashOf = async (
  env: Pick<Env, "ERASURE_KEY">,
  email: string
): Promise<string> => {
  const key = await erasureHmacKey(env, emailKeyPurpose);
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(normalizedEmail(email))
  );
  return toHex(new Uint8Array(signed));
};

/**
 * Whether an erasure keeps its address out, as SQL: it has a hash, and
 * under the key of version `emailKeyVersion`. One released has none, and
 * one under an older key matches no address hashed now.
 */
export const addressKeptOutSql = (): SQL<boolean> =>
  sql`(${personErasures.emailHash} IS NOT NULL AND ${personErasures.emailKeyVersion} = ${emailKeyVersion})`.mapWith(
    Boolean
  );

/** That the person who had the address hashed `hash` was erased, as SQL. */
export const erasedAddress = (hash: string) =>
  and(
    eq(personErasures.emailHash, hash),
    eq(personErasures.emailKeyVersion, emailKeyVersion)
  );

/** Whether the person who had `email` was erased, and it isn't released. */
export const isErasedEmail = async (
  env: Pick<Env, "DB" | "ERASURE_KEY">,
  email: string
): Promise<boolean> => {
  const hash = await emailHashOf(env, email);
  const [row] = await drizzle(env.DB)
    .select({ userId: personErasures.userId })
    .from(personErasures)
    .where(erasedAddress(hash));
  return row !== undefined;
};

/**
 * Which of `emails` were erased people's, and aren't released: by their
 * keyed hashes, in one read however many, as normalized addresses
 * (`normalizedEmail`), so every spelling of one is found by comparing
 * normalized. An empty address is nobody's.
 */
export const erasedEmailsAmong = async (
  env: Pick<Env, "DB" | "ERASURE_KEY">,
  emails: readonly string[]
): Promise<Set<string>> => {
  const hashes = new Map<string, string>();
  for (const email of new Set(emails.map(normalizedEmail))) {
    if (email !== "") {
      // oxlint-disable-next-line no-await-in-loop -- one hash at a time
      hashes.set(await emailHashOf(env, email), email);
    }
  }
  if (hashes.size === 0) {
    return new Set();
  }
  const rows = await drizzle(env.DB)
    .select({ emailHash: personErasures.emailHash })
    .from(personErasures)
    .where(
      and(
        inList(personErasures.emailHash, [...hashes.keys()]),
        eq(personErasures.emailKeyVersion, emailKeyVersion)
      )
    );
  return new Set(
    rows.flatMap(({ emailHash }) => {
      const email = emailHash === null ? undefined : hashes.get(emailHash);
      return email === undefined ? [] : [email];
    })
  );
};

/** The version of the key sign-in subjects are hashed with now. */
export const subjectKeyVersion = 2;

/** What the subject key is for, by its version: none other derives it. */
const subjectKeyPurpose = `person-erasure.subject.v${subjectKeyVersion}`;

/** An account as erasure and sign-in read it: who the IdP says it is. */
export interface SignInAccount {
  readonly providerId: string;
  readonly accountId: string;
  /** The Entra object id a Microsoft sign-in's ID token named, if any. */
  readonly oid: string | null;
}

/** The subject that names an Entra account, however it came in. */
export const entraSubject = (oid: string): string =>
  `entra:${oid.toLowerCase()}`;

/**
 * Every subject that names whoever holds `account`: its provider's own
 * account id, and its Entra object id if it has one. The directory's
 * accounts are keyed by object id (directory-members.ts), so one from the
 * directory and one from a Microsoft sign-in name the same person by the
 * same `entraSubject`.
 */
export const subjectsOf = (
  account: SignInAccount,
  directoryProviderId: string
): string[] => {
  const subjects = [`${account.providerId}:${account.accountId}`];
  if (account.providerId === directoryProviderId) {
    subjects.push(entraSubject(account.accountId));
  }
  if (account.oid !== null) {
    subjects.push(entraSubject(account.oid));
  }
  return subjects;
};

/**
 * A keyed hash of `subject` under the key of version `subjectKeyVersion`:
 * what keeps an erased person's sign-in identities out once their
 * accounts are gone, never the subject itself.
 */
export const subjectHashOf = async (
  env: Pick<Env, "ERASURE_KEY">,
  subject: string
): Promise<string> => {
  const key = await erasureHmacKey(env, subjectKeyPurpose);
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(subject)
  );
  return toHex(new Uint8Array(signed));
};

/** Whether any of `subjects` named someone who was erased. */
export const isErasedSubject = async (
  env: Pick<Env, "DB" | "ERASURE_KEY">,
  subjects: readonly string[]
): Promise<boolean> => {
  if (subjects.length === 0) {
    return false;
  }
  const hashes = await Promise.all(
    subjects.map(async (subject) => await subjectHashOf(env, subject))
  );
  const [row] = await drizzle(env.DB)
    .select({ userId: erasedSubjects.userId })
    .from(erasedSubjects)
    .where(
      and(
        inArray(erasedSubjects.subjectHash, hashes),
        eq(erasedSubjects.keyVersion, subjectKeyVersion)
      )
    )
    .limit(1);
  return row !== undefined;
};
