import { expireLiveExports } from "./exports.ts";

// The check a store passes once, the first time this release opens it,
// after its migrations: what no current writer makes, refused or
// retired, never read again after.
//
// - A version of a source with no subject (`source_subjects`): kept by a
//   release that kept no subject (before migration 0006), or left by a
//   start cut off before an earlier release filled them in, or by damaged
//   storage; the check reads the rows, not how they came to be. An
//   erasure, or its replay after a restore, finds a source by its subject
//   alone, so it would pass it over and report the erasure done. Such a
//   store fails every call but the overview, staff's erasure lookup
//   (`unavailable`) and its person's erasure whole, with
//   `storeUnsupported` (contract.ts), and is checked again on each start:
//   nothing is filled in (a hard cut), and nothing it holds is deleted, so
//   the host can repair its storage. Today both writers of a version (an add,
//   a restore) keep its subject in the version's own transaction.
// - In a person's own store, every live export: one an earlier release
//   wrote may hold a source removed before removals expired exports
//   (#3909), which a download would serve. Each is discarded, expired for
//   good (its person makes a new one), rather than its holdings read to
//   tell which: so an export kept is one this release wrote, under the
//   rule that the removal and a part's holdings each expire one in the
//   same transaction as they are written (exports.ts
//   `expireRemovedExports`). It costs one update of the live exports, the
//   first time the store opens, and a person's export that was live then.
//   A store failing the check is left as it is, its exports with it: it
//   answers none of them.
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
      expireLiveExports(storage);
    }
    storage.kv.put(checkedKey, checkVersion);
    return true;
  });
};
