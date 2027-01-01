import type { Key } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { permitted, refuse, touchEdges } from "./access.ts";
import type { Edge } from "./access.ts";
import { draftOf } from "./draft.ts";
import type { Target } from "./input.ts";
import { requireReadable } from "./readable.ts";

/**
 * The draft that `request` made, or an open one that `twinOf` asked for in
 * the very same words (`hash`).
 */
export const draftFor = async (
  env: Env,
  store: SqlStorage,
  teammateId: Key["teammateId"],
  request: string,
  hash: string,
  twinOf: string | null
) => {
  const [prior] = store
    .exec<{
      id: string;
      input_hash: string;
      draftId: string;
      request_key: string;
    }>(
      "select m.id,m.input_hash,d.id draftId,m.request_key from messages m join drafts d on d.message_id=m.id where m.request_key=?1 or (m.person_id=?2 and m.workflow is null and m.input_hash=?3 and (d.state='writing' or (d.state='review' and d.failure is null))) order by m.request_key=?1 desc limit 1",
      request,
      twinOf,
      hash
    )
    .toArray();
  if (prior === undefined) {
    return null;
  }
  const { id, draftId } = prior;
  const existing = prior.request_key !== request;
  if (!existing && prior.input_hash !== hash) {
    return refuse("conflict");
  }
  await requireReadable(env, { teammateId }, draftOf(store, draftId), null);
  return { id, draftId, existing };
};
/**
 * Lets an erasure of any of `edges` find what is written next to `target`,
 * and refuses it for somebody who is being erased, or whose address became
 * a colleague's meanwhile, or stopped being one's.
 */
export const reach = async (
  env: Env,
  store: SqlStorage,
  { teammateId, generation }: Pick<Key, "generation" | "teammateId">,
  target: Target,
  edges: Edge[]
) => {
  if (
    target.person === null &&
    store
      .exec(
        "select 1 from erasure_cleanup where kind='address' and lookup=?",
        target.hash
      )
      .toArray().length > 0
  ) {
    refuse("excluded");
  }
  const db = drizzle(env.DB);
  const guard = permitted(teammateId, edges);
  const [first, ...rest] = touchEdges(env, teammateId, edges, guard);
  await db.batch([first ?? refuse("invalid"), ...rest]);
  if (
    (await db.get<{ ok: number }>(
      sql`select 1 ok from teammates where id=${teammateId} and generation=${generation} and state='active' and ${guard} and (select id from users where lower(email)=${target.address}) is ${target.person}`
    )) === undefined
  ) {
    refuse("conflict");
  }
};
