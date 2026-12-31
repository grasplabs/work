import {
  connectionAccessMax,
  connectionOwnersMax,
} from "@grasp-os/shared/connections";
import type {
  ConnectionAccess,
  ConnectionOwner,
} from "@grasp-os/shared/connections";

// Whose connections are, from connect. A module of its own, importing
// nothing of core's, so the Brain's reads can ask who may read a
// workflow's data (apps/provenance.ts) without importing the Brain back
// (brain/run-access.ts).

/** `ids` in pages of at most `size`. */
const pagesOf = (ids: readonly string[], size: number): string[][] => {
  const pages: string[][] = [];
  for (let start = 0; start < ids.length; start += size) {
    pages.push(ids.slice(start, start + size));
  }
  return pages;
};

/**
 * Whose each of the connections `ids` is, with its account and the classes
 * of its tools, from connect, a page of IDs at a time
 * (`ConnectApi.connectionOwners`); unknown ones are left out. Connect reads
 * every tool of each connector for it: ask `connectionAccessOf` where only
 * whose, whether active and what it is to count.
 */
export const connectionOwnersOf = async (
  env: Pick<Env, "CONNECT">,
  ids: readonly string[]
): Promise<ConnectionOwner[]> => {
  const owners = await Promise.all(
    pagesOf(ids, connectionOwnersMax).map(
      async (page) => await env.CONNECT.connectionOwners(page)
    )
  );
  return owners.flat();
};

/**
 * `connectionOwnersOf`, without accounts and tools
 * (`ConnectApi.connectionAccess`). Throws, as when connect can't be reached,
 * where connect doesn't say what a connection is to. A rollback, or a failed
 * deploy's restore, puts connect back before core, and the connect of a
 * release before this one leaves that out. Taken as an answer, a disconnect
 * would settle with its captures still kept, and a connection an admin
 * turned off would count as on. The check goes once no client can go back to
 * such a release.
 */
/** Whether a `connectionAccess` row carries valid `source` and `provider` values. */
const hasSourceAndProvider = (
  row: Readonly<Record<string, unknown>>
): boolean =>
  (row.source === "native" || row.source === "connector") &&
  typeof row.provider === "string";

export const connectionAccessOf = async (
  env: Pick<Env, "CONNECT">,
  ids: readonly string[]
): Promise<ConnectionAccess[]> => {
  const access = await Promise.all(
    pagesOf(ids, connectionAccessMax).map(
      async (page) => await env.CONNECT.connectionAccess(page)
    )
  );
  const rows = access.flat();
  if (rows.some((row) => !hasSourceAndProvider(row))) {
    throw new Error("Connect is of an earlier release than core");
  }
  return rows;
};
