import { isExpectedError } from "@grasp-os/shared/errors";
import type { ChatSubject } from "@grasp-os/shared/subject";

import type { Person } from "../apps/access.ts";
import { appFor, editableApp } from "../apps/apps.ts";
import { draftOf } from "../apps/drafts/drafted.ts";
import type { Acting } from "../auth/identity.ts";
import { requireWorkflowRole } from "../workflows/resources.ts";
import type { QuestionSubject } from "./assistant/agent.ts";

// An App or a workflow a chat's question has to do with, by the name core
// finds for it, read as the chat's person at each turn: never the page's
// word, and never on a check an earlier turn made.

/**
 * `subject` as `person` builds it: refused, as anywhere, for one they
 * don't, or an archived App, which nothing changes.
 */
export const builtSubject = async (
  env: Env,
  person: Person & Acting,
  { kind, id }: ChatSubject
): Promise<QuestionSubject> => {
  const { id: found, name } =
    kind === "app"
      ? await editableApp(env, person, id)
      : await requireWorkflowRole(env, person, id, "builder");
  return { kind, id: found, name };
};

/** `found`, or none for what its person may not reach (a refusal): an outage throws. */
const orNone = async <T>(found: Promise<T>): Promise<T | undefined> => {
  try {
    return await found;
  } catch (error) {
    if (isExpectedError(error)) {
      return undefined;
    }
    throw error;
  }
};

/**
 * What a chat is about, for a turn of it: none once `person` may not
 * change it any more, or it is gone. The chat goes on all the same, told
 * nothing of it, and every change it tries is refused where it is made.
 */
export const boundSubject = async (
  env: Env,
  person: Person & Acting,
  about: ChatSubject
): Promise<QuestionSubject | undefined> =>
  await orNone(builtSubject(env, person, about));

/** What a person has open as they ask, by name: none for what they may not open. */
export const viewedSubject = async (
  env: Env,
  person: Person & Acting,
  { kind, id }: ChatSubject
): Promise<QuestionSubject | undefined> =>
  await orNone(
    (async () => {
      const { id: found, name } =
        kind === "app"
          ? await appFor(env, person, id, "user")
          : await requireWorkflowRole(env, person, id, "user");
      return { kind, id: found, name };
    })()
  );

/** The revision App `id`'s draft is at: what a plan of a change to it is over. */
export const draftRevisionOf = async (
  env: Env,
  id: string
): Promise<number> => {
  const { revision } = await draftOf(env, id);
  return revision;
};
