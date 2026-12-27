import { agentErrors } from "@grasp-os/shared/agent";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { AppId } from "@grasp-os/shared/ids";
import type { Subject } from "@grasp-os/shared/subject";

import type { AgentScope } from "./agent-scope.ts";
import { appDraftedAt } from "./apps/drafts/drafted.ts";
import { checkpointsOfObject } from "./apps/drafts/object-drafts.ts";
import { sameSubject } from "./chat-binding.ts";
import { draftRevisionOf } from "./chat-subjects.ts";
import { conversation } from "./platform/durable-objects.ts";

// What a chat's turn may change, over its person's own permissions, which
// every write checks for itself: never more than those. A chat about an App
// or a workflow changes that one and what was made in it
// (chat-binding.ts); the turn Build it asks in any other chat, what it just
// made; and the build of an approved plan, its App's draft only as it left
// it itself.

/**
 * Refuses a change of `subject` from a turn held to others
 * (`AgentScope.targets`), and any change from the build of an approved plan
 * that was paused (`requireApproved`), its App's or not: said first, as
 * its effect would be refused as it commits (agent-scope.ts `admitEffect`).
 */
export const requireTarget = async (
  env: Env,
  scope: AgentScope,
  subject: Pick<Subject, "kind" | "id">
): Promise<void> => {
  const { targets, personId, approved } = scope;
  const chat = conversation(env, scope);
  if (
    approved !== undefined &&
    !(await chat.approvalStands(personId, approved))
  ) {
    throw agentErrors.create("agent.plan_paused");
  }
  if (
    targets === undefined ||
    targets.some((target) => sameSubject(target, subject)) ||
    (await chat.madeByAgent(personId, { kind: subject.kind, id: subject.id }))
  ) {
    return;
  }
  throw agentErrors.create("agent.target_outside_chat");
};

/** The writes that are an approved build's own: its chat's, in these turns. */
interface OwnWrites {
  chatId: string;
  turns: readonly string[];
}

/**
 * What changed in App `id`'s draft since revision `since` but for `own`
 * writes: the revision it is at now, the paths others changed
 * (`definition` for the data model), and whether every change since is
 * `own`, which takes a checkpoint of its own to say so. All as of one
 * moment: the newest checkpoint is at the draft's revision
 * (apps/drafts/store.ts), and those before it change no more. A draft that
 * showed no checkpoint has its revision read after them, which a write that
 * landed between the two may have moved: that is never `own`, as nothing showed
 * whose it was.
 */
export const changedSince = async (
  env: Env,
  id: AppId,
  since: number,
  own?: OwnWrites
): Promise<{ revision: number; paths: string[]; ownOnly: boolean }> => {
  const drafted = await appDraftedAt(env, id);
  const paths = new Set<string>();
  let revision: number | undefined;
  let others = 0;
  let owned = 0;
  let before: number | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a page after the other, newest first
    const page = await checkpointsOfObject(drafted, before);
    revision ??= page.at(0)?.revision;
    const later = page.filter((each) => each.revision > since);
    for (const { chatId, turnId, touched } of later) {
      if (
        own === undefined ||
        chatId !== own.chatId ||
        turnId === null ||
        !own.turns.includes(turnId)
      ) {
        others += 1;
        for (const path of touched) {
          paths.add(path);
        }
      } else {
        owned += 1;
      }
    }
    const last = page.at(-1);
    if (last === undefined || later.length < page.length) {
      break;
    }
    before = last.number;
  }
  // A draft never written has no checkpoint, and nothing changed in it.
  revision ??= await draftRevisionOf(env, id);
  return {
    revision,
    paths: [...paths].toSorted(),
    ownOnly: revision > since && others === 0 && owned > 0,
  };
};

/**
 * Lets the build of an approved plan (`AgentScope.approved`) write App
 * `id`'s draft only as that build left it, from the revision its person
 * approved: the revision its write must be over, for the draft's own object
 * to hold it to. Once anyone else changed it the plan is paused, to be
 * approved again with what they changed, and everything more of the
 * build's is refused (`agent.plan_paused`). None for any other turn.
 */
export const requireApproved = async (
  env: Env,
  scope: AgentScope,
  id: AppId
): Promise<number | undefined> => {
  const { approved, personId, chatId } = scope;
  if (approved === undefined) {
    return undefined;
  }
  const chat = conversation(env, scope);
  const next = await chat.approvedNext(personId, approved, id);
  if (next === undefined) {
    throw agentErrors.create("agent.plan_paused");
  }
  const { over, turns } = next;
  const { revision, paths, ownOnly } = await changedSince(env, id, over, {
    chatId,
    turns,
  });
  if (revision === over) {
    return over;
  }
  if (ownOnly) {
    // A write of its own it wasn't told the end of: it goes on from there.
    await chat.approvedWrote(personId, approved, id, { over, revision });
    return revision;
  }
  await chat.pauseApproved(personId, approved, id, revision, paths);
  throw agentErrors.create("agent.plan_paused", { changed: paths });
};

/**
 * Makes `write` of App `id`'s draft over revision `over`, which its writer
 * read, as the turn's build of an approved plan, if it is one
 * (`requireApproved`): only over the very revision that build may write
 * over, which `write` hands to the draft's own object, whose check of it
 * is part of the write. Asked again when another change landed first.
 */
export const asApproved = async <T>(
  env: Env,
  scope: AgentScope,
  { id, over }: { id: AppId; over: number },
  write: () => Promise<T>
): Promise<T> => {
  const authorized = await requireApproved(env, scope, id);
  if (authorized !== undefined && authorized !== over) {
    throw draftErrors.create("draft.conflict");
  }
  try {
    return await write();
  } catch (error) {
    if (draftErrors.codeOf(error) === "draft.conflict") {
      await requireApproved(env, scope, id);
    }
    throw error;
  }
};
