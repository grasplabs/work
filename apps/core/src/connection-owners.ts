import { connectionOwnersMax } from "@grasp-os/shared/connect";
import type { ConnectionOwner } from "@grasp-os/shared/connect";

/**
 * Whose each of the connections `ids` is, from connect, a page of IDs at
 * a time (`ConnectApi.connectionOwners`); unknown ones are left out. A
 * module of its own, importing nothing of core's, so the Brain's reads
 * can ask who may read a workflow's data (app-provenance.ts) without
 * importing the Brain back (brain-run-access.ts).
 */
export const connectionOwnersOf = async (
  env: Pick<Env, "CONNECT">,
  ids: readonly string[]
): Promise<ConnectionOwner[]> => {
  const pages: string[][] = [];
  for (let start = 0; start < ids.length; start += connectionOwnersMax) {
    pages.push(ids.slice(start, start + connectionOwnersMax));
  }
  const owners = await Promise.all(
    pages.map(async (page) => await env.CONNECT.connectionOwners(page))
  );
  return owners.flat();
};
