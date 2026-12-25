import {
  connectionAccessMax,
  connectionOwnersMax,
} from "@grasp-os/shared/connect";
import type {
  ConnectionAccess,
  ConnectionOwner,
} from "@grasp-os/shared/connect";

// Whose connections are, from connect. A module of its own, importing
// nothing of core's, so the Brain's reads can ask who may read a
// workflow's data (app-provenance.ts) without importing the Brain back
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

/** `connectionOwnersOf`, without accounts and tools (`ConnectApi.connectionAccess`). */
export const connectionAccessOf = async (
  env: Pick<Env, "CONNECT">,
  ids: readonly string[]
): Promise<ConnectionAccess[]> => {
  const access = await Promise.all(
    pagesOf(ids, connectionAccessMax).map(
      async (page) => await env.CONNECT.connectionAccess(page)
    )
  );
  return access.flat();
};
