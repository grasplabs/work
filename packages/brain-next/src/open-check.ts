import { refusalPrefix } from "./contract.ts";
import { expireRemovedExports } from "./exports.ts";

// The check a store passes once, the first time this release opens it,
// after its migrations: what earlier releases may have left that no
// current writer makes, refused or retired, never read again after.
//
// - A version of a source with no subject (`source_subjects`): one kept
//   by a release from before migration 0006, which kept no subject, and
//   not opened since by one that filled them in. An erasure, or its
//   replay after a restore, finds a source by its subject alone, so it
//   would pass it over and report the erasure done. Such a store is
//   refused, every call but the overview and its person's erasure whole,
//   and checked again on each start: nothing is filled in (a hard cut).
//   Today both writers of a version (an add, a restore) keep its subject
//   in the version's own transaction.
// - In a person's own store, an export that holds a source removed
//   before removals expired exports (#3909): expired here, once. Since
//   then the removal and a part's holdings each expire one in the same
//   transaction as they are written (exports.ts `expireRemovedExports`).
//
// Its success is recorded in the store's own storage (`storage.kv`), in
// the transaction of the check, so a start cut off before it commits
// checks again; a copy of the store's storage from before it (a restore)
// holds no record and is checked again as it opens.

/** Where a store records that it passed the check. */
const checkedKey = "brain.checked";

/**
 * Which check it passed: a later release that checks for more names
 * another, so each store is checked again once.
 */
const checkVersion = 1;

/**
 * What every call but the overview answers from a store that failed the
 * check, `personal` for a person's own store: what to do next.
 */
export const storeUnsupported = (personal: boolean): string =>
  `${refusalPrefix} this Brain store holds sources a release from before November 12, 2026 kept, which erasures can't reach, so it answers nothing: ${
    personal
      ? "erase this person's own store whole, then add their content again"
      : "delete its storage, then restore a company export a current release made"
  }`;

/**
 * Whether the store passed the check, run once (above) while it takes
 * nothing else, after its migrations: one read of its record after that.
 * `personal` for a person's own store.
 */
export const passesOpenCheck = (
  storage: DurableObjectStorage,
  personal: boolean
): boolean => {
  if (storage.kv.get(checkedKey) === checkVersion) {
    return true;
  }
  return storage.transactionSync(() => {
    const unreachable =
      storage.sql
        .exec(
          `SELECT 1 FROM source_versions
          WHERE source NOT IN (SELECT source FROM source_subjects) LIMIT 1`
        )
        .toArray().length > 0;
    if (unreachable) {
      return false;
    }
    if (personal) {
      expireRemovedExports(storage);
    }
    storage.kv.put(checkedKey, checkVersion);
    return true;
  });
};
