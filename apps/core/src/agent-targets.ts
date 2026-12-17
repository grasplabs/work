import { agentErrors } from "@grasp-os/shared/agent";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { AppId } from "@grasp-os/shared/ids";
import type { Subject } from "@grasp-os/shared/subject";

import type { AgentScope } from "./agent-scope.ts";
import { appDraftedAt, draftOf } from "./app-drafted.ts";
import { sameSubject } from "./chat-binding.ts";
import { conversation } from "./durable-objects.ts";
import { checkpointsOfObject } from "./object-drafts.ts";

// What a chat's turn may change, over its person's own permissions, which
// every write checks for itself: never more than those. A chat about an App
// or a workflow changes that one and what was made in it
// (chat-binding.ts); the turn Build it asks in any other chat, what it just
// made; and the build of an approved plan, its App's draft only as it left
// it itself.

/**
 * Refuses a change of `subject` from a turn held to others
 * (`AgentScope.targets`), and any change from the build of an approved plan
 * that was paused (`requireApproved`), its App's or not.
 */
export const requireTarget = async (
  env: Env,
  scope: AgentScope,
  subject: Pick<Subject, "kind" | "id">
): Promise<void> => {
  const { targets, personId } = scope;
  if (
    scope.approved === true &&
    !(await conversation(env, scope).approvedGoesOn(personId))
  ) {
    throw agentErrors.create("agent.plan_paused");
  }
  if (
    targets === undefined ||
    targets.some((target) => sameSubject(target, subject)) ||
    (await conversation(env, scope).madeByAgent(personId, {
      kind: subject.kind,
      id: subject.id,
    }))
  ) {
    return;
  }
  throw agentErrors.create("agent.target_outside_chat");
};

/**
 * What changed in App `id`'s draft since revision `since`, by path
 * (`definition` for the data model), and whether the chat of `by` alone
 * changed it: nobody else's checkpoint is among those kept since.
 */
export const changedSince = async (
  env: Env,
  id: AppId,
  since: number,
  by: Pick<AgentScope, "chatId" | "personId">
): Promise<{ paths: string[]; ownOnly: boolean }> => {
  const drafted = await appDraftedAt(env, id);
  const paths = new Set<string>();
  let seen = 0;
  let others = 0;
  let before: number | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a page after the other, newest first
    const page = await checkpointsOfObject(drafted, before);
    const later = page.filter(({ revision }) => revision > since);
    for (const { chatId, personId, touched } of later) {
      seen += 1;
      if (chatId !== by.chatId || personId !== by.personId) {
        others += 1;
        for (const path of touched) {
          paths.add(path);
        }
      }
    }
    const last = page.at(-1);
    if (last === undefined || later.length < page.length) {
      break;
    }
    before = last.number;
  }
  return {
    paths: [...paths].toSorted(),
    ownOnly: seen > 0 && others === 0,
  };
};

/**
 * Lets the build of an approved plan (`AgentScope.approved`) write App
 * `id`'s draft only as that build left it, from the revision its person
 * approved: once anyone else changed it the plan is paused, to be approved
 * again with what they changed, and everything more of the build's is
 * refused (`agent.plan_paused`). Nothing for any other turn.
 */
export const requireApproved = async (
  env: Env,
  scope: AgentScope,
  id: AppId
): Promise<void> => {
  if (scope.approved !== true) {
    return;
  }
  const chat = conversation(env, scope);
  const next = await chat.approvedNext(scope.personId, id);
  if (next === null) {
    throw agentErrors.create("agent.plan_paused");
  }
  const { revision } = await draftOf(env, id);
  if (revision === next) {
    return;
  }
  const { paths, ownOnly } = await changedSince(env, id, next, scope);
  if (ownOnly) {
    // A write of its own it wasn't told the end of: it goes on from there.
    await chat.approvedWrote(scope.personId, id, revision);
    return;
  }
  await chat.pauseApproved(scope.personId, id, revision, paths);
  throw agentErrors.create("agent.plan_paused", { changed: paths });
};

/**
 * Makes `write` of App `id`'s draft as the turn's build of an approved
 * plan, if it is one (`requireApproved`): asked before it, and again when
 * another change landed first.
 */
export const asApproved = async <T>(
  env: Env,
  scope: AgentScope,
  id: AppId,
  write: () => Promise<T>
): Promise<T> => {
  await requireApproved(env, scope, id);
  try {
    return await write();
  } catch (error) {
    if (draftErrors.codeOf(error) === "draft.conflict") {
      await requireApproved(env, scope, id);
    }
    throw error;
  }
};
