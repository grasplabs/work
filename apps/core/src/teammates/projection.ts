import { errorFields, log } from "@grasp-os/shared/log";

import { requestDigest } from "./access.ts";
import { projectGraceMs } from "./draft-steps.ts";

/**
 * Writes what the last step of the draft `id` made of it to the lists of
 * drafts in D1, once it is due there. One that fails is due again later.
 * Answers false where nothing was due; otherwise the alarm may have to move.
 */
export const projectDraft = async (env: Env, sql: SqlStorage, id: string) => {
  const [d] = sql
    .exec<{
      teammate_id: string;
      /** Who asked for it; nobody where a workflow did for them. */
      requester: string | null;
      workflow: string | null;
      created_at: number;
      sync_version: number;
      state: string;
      updated_at: number;
      sync_attempts: number;
    }>(
      "select teammate_id,sync_version,state,updated_at,sync_attempts,d.created_at,iif(m.workflow is null,m.person_id,null) requester,m.workflow from drafts d join messages m on m.id=d.message_id cross join meta where d.id=? and sync_due is not null",
      id
    )
    .toArray();
  if (!d) {
    return false;
  }
  try {
    const projected = await env.DB.prepare(
      `insert into teammate_drafts(teammate_id,draft_id,sync_version,state,updated_at,requester_key,workflow,requested_at) select ?,?,?,?,?,?,?,? where exists(select 1 from teammates where id=? and state!='erased' and erasure_floor<?) on conflict(teammate_id,draft_id) do update set sync_version=excluded.sync_version,state=excluded.state,requester_key=excluded.requester_key,updated_at=excluded.updated_at where excluded.sync_version>teammate_drafts.sync_version`
    )
      .bind(
        d.teammate_id,
        id,
        d.sync_version,
        d.state,
        d.updated_at,
        d.requester === null
          ? null
          : await requestDigest(env, ["requests", d.requester]),
        d.workflow,
        d.created_at,
        d.teammate_id,
        d.sync_version
      )
      .run();
    if (!projected.meta.changes) {
      const row = await env.DB.prepare(
        "select sync_version from teammate_drafts where teammate_id=? and draft_id=?"
      )
        .bind(d.teammate_id, id)
        .first<number>("sync_version");
      if (row !== d.sync_version) {
        // A floor advance may be awaiting local reconciliation. Keep this snapshot dirty.
        sql.exec(
          "update drafts set sync_due=? where id=? and sync_version=?",
          Date.now() + projectGraceMs,
          id,
          d.sync_version
        );
        return true;
      }
    }
    sql.exec(
      "update drafts set sync_due=null,sync_attempts=0 where id=? and sync_version=?",
      id,
      d.sync_version
    );
  } catch (error) {
    if (d.sync_attempts >= 4) {
      log.error("teammate.projection_failed", {
        draftId: id,
        ...errorFields(error),
      });
    }
    sql.exec(
      "update drafts set sync_attempts=sync_attempts+1,sync_due=? where id=? and sync_version=?",
      Date.now() + ([5000, 15_000, 45_000][d.sync_attempts] ?? 60_000),
      id,
      d.sync_version
    );
  }
  return true;
};
