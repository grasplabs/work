/**
 * A failure as the admin records it, as a code, never a message: what both
 * the deploy pipeline (src/deploy/errors.ts `errorCode`, which knows a
 * deploy's own failures too) and the admin's own reads record.
 */
import "@tanstack/react-start/server-only";
import { MissingStoreSecretError } from "./secrets-store.ts";

/** What a secret missing from Secrets Store is recorded as, before its name. */
export const storeSecretMissing = "store_secret_missing";

/**
 * What D1 says when a database took on more than it can for a moment, as
 * its error's message starts, or a query's error wrapping it does
 * (`D1_ERROR: `), reached as the cause of Drizzle's.
 */
const d1Overloaded = /^(?:D1_ERROR: )?D1 DB is overloaded\b/u;

/** Whether `error`, or one it was caused by, is the admin's D1 database overloaded. */
const isD1Overloaded = (error: unknown): boolean => {
  for (let at = error; at instanceof Error; at = at.cause) {
    if (d1Overloaded.test(at.message)) {
      return true;
    }
  }
  return false;
};

/**
 * `error` as a code: a secret missing from Secrets Store is
 * `store_secret_missing: <its name>`, the admin's own database busy for a
 * moment `d1_overloaded`, anything else `unexpected`.
 */
export const failureCode = (error: unknown): string => {
  if (error instanceof MissingStoreSecretError) {
    return `${storeSecretMissing}: ${error.secret}`;
  }
  return isD1Overloaded(error) ? "d1_overloaded" : "unexpected";
};
