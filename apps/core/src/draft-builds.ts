import type { ChatRef } from "@grasp-os/shared/ids";

import { callObject, draftWatch } from "./durable-objects.ts";

// A chat's side of where its agent building a workflow stands
// (draft-store.ts `build`): the chat tells each workflow's draft object
// (draft-watch.ts) that a turn of its builds it, and that the turn is
// over, or the chat gone. The chat keeps each telling owed until it is
// told, in order, at least once (agent-conversation.ts `#tellBuilds`);
// each is idempotent at the object. Core checked the chat's person
// builds each workflow before the chat worked on it (chat-work.ts); the
// object keeps nothing else of the chat, and a workflow deleted since
// takes nothing. An App's build isn't told: nothing reads it yet.

/** Waits for every telling: throws the first failure once all settled. */
const allTold = async (tellings: Promise<void>[]): Promise<void> => {
  const told = await Promise.allSettled(tellings);
  const failed = told.find((each) => each.status === "rejected");
  if (failed !== undefined) {
    throw failed.reason;
  }
};

/**
 * Turn `turn` of chat `chat` builds each of `workflows`: Build it made
 * them and asked that turn to build them, or, `again`, the chat that
 * built them was asked about them again, which each object takes only
 * while its workflow was never ready (draft-store.ts `startBuild`). Each
 * object tried, whatever another does; throws when any couldn't be told.
 */
export const buildsStarted = async (
  env: Env,
  chat: ChatRef,
  turn: string,
  workflows: readonly string[],
  again = false
): Promise<void> => {
  await allTold(
    workflows.map(async (id) => {
      await callObject(async () => {
        await draftWatch(env, id).startBuild(chat, turn, again);
      });
    })
  );
};

/**
 * Turn `turn` of chat `chat` is over, or the chat is gone (`turn` null):
 * the build it opened of each of `workflows` ends. Each object tried,
 * whatever another does; throws when any couldn't be told.
 */
export const buildsEnded = async (
  env: Env,
  chat: ChatRef,
  turn: string | null,
  workflows: readonly string[]
): Promise<void> => {
  await allTold(
    workflows.map(async (id) => {
      await callObject(async () => {
        await draftWatch(env, id).endBuild(chat, turn);
      });
    })
  );
};
