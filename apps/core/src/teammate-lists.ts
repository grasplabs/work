import { isExpectedError } from "@grasp-os/shared/errors";
import { cleanTeammateText } from "@grasp-os/shared/teammates";
import type { Key, Request, List, Input } from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { teammateObject } from "./platform/durable-objects.ts";
import {
  asksOf,
  copyOf,
  requestDigest,
  face,
  handedTo,
  ownerName,
  personIn,
  refuse,
  reviewedBy,
  draftVisibility,
  visibleAsks,
  workflowsShown,
} from "./teammate-access.ts";
import type { Row } from "./teammate-access.ts";
import { deliveryOf } from "./teammate-delivery.ts";
import { isOutside, pageOf } from "./teammate-input.ts";
import type { Summary } from "./teammate.ts";

// The lists of drafts across teammates: what waits on a reviewer, and what
// someone asked for. D1 says which drafts, each teammate's object is asked
// once for all of its own, and one more query says what may be shown.

type DraftRow = Pick<
  Row,
  | "generation"
  | "hue"
  | "name"
  | "owner_id"
  | "owner_name"
  | "shape"
  | "starter"
  | "variant"
> & {
  teammateId: Key["teammateId"];
  draftId: string;
  version: number;
  at: number;
};
const draftColumns = sql`teammates.id teammateId,generation,${face},owner_id,${ownerName},d.draft_id draftId,d.sync_version version`;

const rejected = (reason: unknown) =>
  reason instanceof Error ? reason : new Error("A teammate didn't answer");

/** The drafts of `rows` as their teammates have them now, by ID, and why any teammate couldn't say. */
const summariesOf = async (env: Env, rows: DraftRow[]) => {
  const read = await Promise.allSettled(
    [...Map.groupBy(rows, (row) => row.teammateId)].map(
      async ([teammateId, own]) =>
        await teammateObject(env, teammateId).summaries(
          own.map(({ draftId }) => draftId)
        )
    )
  );
  const drafts = new Map<string, Summary>();
  let failure: Error | undefined;
  for (const result of read) {
    if (result.status === "rejected") {
      failure ??= rejected(result.reason);
    } else {
      for (const draft of result.value) {
        drafts.set(draft.id, draft);
      }
    }
  }
  // One that is gone since is no longer there to be shown.
  const found = rows.flatMap((row) => {
    const draft = drafts.get(row.draftId);
    return draft === undefined
      ? []
      : [{ row: { ...row, name: cleanTeammateText(row.name) }, draft }];
  });
  return { found, failure };
};

/**
 * Which drafts that wait on `user`'s teammates they may be shown, as a
 * condition on `teammate_drafts d`, so that a page or a count is of those
 * alone. `any`: they may be shown one.
 */
export const draftsShown = async (env: Env, user: string) => {
  const waiting = await drizzle(env.DB).all<{ workflow: string | null }>(
    sql`select distinct d.workflow from teammates join teammate_drafts d on teammates.id=d.teammate_id where (${reviewedBy(user)} or ${handedTo(user)}) and d.state in ('review','writing')`
  );
  const { shown, unchecked } = await workflowsShown(
    env,
    user,
    waiting.map(({ workflow }) => workflow)
  );
  return {
    any: shown.length > 0 || waiting.some(({ workflow }) => workflow === null),
    where: sql`d.state in ('review','writing') and (d.workflow is null or d.workflow in (select value from json_each(${JSON.stringify(shown)})))`,
    unchecked,
  };
};
type Shown = Awaited<ReturnType<typeof draftsShown>>;

/** The most drafts Home shows of a person's teammates. */
const shownMost = 25;

/** What `user` has to check or will have, the oldest ready first. */
export const waitingDrafts = async (
  env: Env,
  user: string,
  { any, where, unchecked }: Shown
) => {
  // Nothing to show asks nothing more: how Home finds most people's list.
  const rows = any
    ? await drizzle(env.DB).all<DraftRow>(
        sql`select ${draftColumns},d.updated_at at from teammates join teammate_drafts d on teammates.id=d.teammate_id where ${reviewedBy(user)} and ${where} order by d.state,d.updated_at,d.draft_id limit ${shownMost + 1}`
      )
    : [];
  const { found, failure } = await summariesOf(env, rows.slice(0, shownMost));
  const { hidden, reviews, people } = await draftVisibility(
    env,
    user,
    found.map(({ row, draft }) => ({ ...draft, teammateId: row.teammateId })),
    found.flatMap(({ draft }) => [
      draft.author,
      draft.copied_by,
      draft.decided_by,
    ])
  );
  const visible = found.filter(
    ({ row, draft }) =>
      !hidden.has(draft.id) &&
      reviews.has(row.teammateId) &&
      draft.sync_version >= row.version &&
      (draft.state === "review" || draft.state === "writing")
  );
  const asks = await visibleAsks(
    env,
    user,
    visible.map(({ draft }) => ({
      id: draft.id,
      state: draft.state,
      ask: draft.ask,
    }))
  );
  const drafts = visible.map(
    ({ row, draft }): { at: string; draft: TeammateDraftItem["draft"] } => ({
      at: new Date(row.at).toISOString(),
      draft: {
        teammateId: row.teammateId,
        generation: row.generation,
        draftId: draft.id,
        requester: personIn(people, draft.author),
        copied: copyOf(draft, people),
        ...deliveryOf(draft, people),
        subject: draft.subject,
        contact: draft.contact,
        outside: isOutside(env, draft),
        starter: row.starter,
        ownerId: row.owner_id,
        ownerName: row.owner_name,
        reviewerRole: row.owner_id === user ? "owner" : "backup",
        name: row.name,
        hue: row.hue,
        shape: row.shape,
        variant: row.variant,
        state: draft.state === "review" ? "review" : "writing",
        ...(draft.waiting ? { waiting: true as const } : {}),
        ...asksOf(asks.get(draft.id)),
        revision: draft.revision,
        failure: draft.failure,
      },
    })
  );
  let code: string | undefined = unchecked ? "teammate.unavailable" : undefined;
  if (failure !== undefined) {
    code = isExpectedError(failure) ? failure.code : "internal.unexpected";
  }
  return { drafts, code, more: rows.length > shownMost };
};

const stateOf = ({ state, failure, written }: Summary): Request["state"] => {
  if (state !== "review") {
    return state;
  }
  // With a reply to check, it matters to its reviewer alone that another failed.
  return failure === "writing" && written === 0 ? "failed" : "checking";
};

/** What `user` asked of teammates, the newest first. */
export const requestsOf = async (
  env: Env,
  user: string,
  input: Input<"requests">
): Promise<List<Request>> => {
  const page = pageOf(input);
  const requester = await requestDigest(env, ["requests", user]);
  const rows = await drizzle(env.DB).all<DraftRow>(
    sql`select ${draftColumns},d.requested_at at from teammate_drafts d join teammates on teammates.id=d.teammate_id where d.requester_key=${requester} and teammates.state!='erased' and (d.requested_at,d.draft_id)<(${page.at ?? Number.MAX_SAFE_INTEGER},${page.id}) order by d.requested_at desc,d.draft_id desc limit ${page.limit + 1}`
  );
  const { items, next } = page.finish(rows, (item) => [item.at, item.draftId]);
  const { found, failure } = await summariesOf(env, items);
  if (failure !== undefined) {
    throw failure;
  }
  const { hidden, people } = await draftVisibility(
    env,
    user,
    found.map(({ row, draft }) => ({ ...draft, teammateId: row.teammateId })),
    [user, ...found.map(({ row }) => row.owner_id)]
  );
  // They may have left since they asked.
  if (found.length > 0 && !people.has(user)) {
    return refuse("forbidden");
  }
  return {
    next,
    items: found.flatMap(({ row, draft }) =>
      hidden.has(draft.id) ||
      draft.author !== user ||
      draft.contact_hash === null
        ? []
        : [
            {
              id: draft.message_id,
              teammateId: row.teammateId,
              name: row.name,
              hue: row.hue,
              shape: row.shape,
              variant: row.variant,
              starter: row.starter,
              subject: draft.subject,
              to: draft.contact,
              at: new Date(row.at).toISOString(),
              state: stateOf(draft),
              ...(draft.waiting ? { waiting: true as const } : {}),
              checker: personIn(people, row.owner_id),
            },
          ]
    ),
  };
};
