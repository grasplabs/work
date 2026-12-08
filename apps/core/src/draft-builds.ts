import type { ChatRef } from "@grasp-os/shared/ids";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { ChatSubject } from "@grasp-os/shared/subject";

import { appPreview, callObject, draftWatch } from "./durable-objects.ts";

// A chat's side of where its agent building an App or a workflow stands
// (draft-store.ts `build`): the chat tells each subject's draft object,
// an App's own (app-preview.ts) or a workflow's (draft-watch.ts), that a
// turn of its builds it, and that the turn is over: once each, a telling
// that fails not tried again, as the object asks the chat itself while a
// build is open (draft-store.ts `checkBuild`). Core checked the
// chat's person builds each subject before the chat worked on it
// (chat-work.ts); the object keeps nothing else of the chat, and a
// subject deleted since takes nothing.

/** The draft object of `subject`, as a chat tells it of a build. */
const objectOf = (env: Env, { kind, id }: ChatSubject) =>
  kind === "app" ? appPreview(env, appIdSchema.parse(id)) : draftWatch(env, id);

/** Waits for every telling: throws the first failure once all settled. */
const allTold = async (tellings: Promise<void>[]): Promise<void> => {
  const told = await Promise.allSettled(tellings);
  const failed = told.find((each) => each.status === "rejected");
  if (failed !== undefined) {
    throw failed.reason;
  }
};

/**
 * Turn `turn` of chat `chat` builds each of `subjects`: Build it made
 * them and asked that turn to build them, or, `again`, the chat that
 * built them was asked about them again, which each object takes only
 * while its subject was never ready (draft-store.ts `startBuild`). Each
 * object tried, whatever another does; throws when any couldn't be told.
 */
export const buildsStarted = async (
  env: Env,
  chat: ChatRef,
  turn: string,
  subjects: readonly ChatSubject[],
  again = false
): Promise<void> => {
  await allTold(
    subjects.map(async (subject) => {
      await callObject(async () => {
        await objectOf(env, subject).startBuild(chat, turn, again);
      });
    })
  );
};

/**
 * Turn `turn` of chat `chat` is over, or the chat is gone (`turn` null):
 * the build it opened of each of `subjects` ends. Each object tried,
 * whatever another does; throws when any couldn't be told.
 */
export const buildsEnded = async (
  env: Env,
  chat: ChatRef,
  turn: string | null,
  subjects: readonly ChatSubject[]
): Promise<void> => {
  await allTold(
    subjects.map(async (subject) => {
      await callObject(async () => {
        await objectOf(env, subject).endBuild(chat, turn);
      });
    })
  );
};
