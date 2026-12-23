import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";

import { teammateObject } from "./durable-objects.ts";
import { live, readsPlaybook, refuse } from "./teammate-access.ts";

// The teammate a chat is with (`ChatBinding.about`), as the chat's person
// may have it now: read by its ID alone as a question comes and again
// before each request to the model (chat-harness.ts), never from the page
// or from what an earlier read found. So a new playbook, a new owner, a
// pause or an erasure counts from the next request. The chat keeps none of
// it (chat-agent.ts `teammateShown`): once someone may not read a
// playbook, all their chat still holds of it is what the teammate itself
// said in its answers.

/** A teammate as a chat with it is told of it (agent.ts `teammateNoteText`). */
export interface ChatTeammate {
  name: string;
  role: string;
  /** Whose teammate it is; null for nobody's now. */
  ownerName: string | null;
  /** How it works, by its owner: only for who may read it. */
  playbook?: string;
}

/**
 * Teammate `id` as `personId` may chat with it, each in a chat of their
 * own: its owner also while it is paused; anyone else, its backup too, only
 * while it is active, as for any new work (`teammate.paused`). Its playbook
 * is told to who may read it in its settings (`readsPlaybook`). Anyone
 * else's chat isn't told that there is one either: the model can't give
 * away what it never had. Refused as one that isn't there
 * (`teammate.not_found`) for a guest, once it or the person is gone, and
 * while its owner is suspended, when it works for nobody.
 */
export const chatTeammate = async (
  env: Env,
  personId: string,
  id: string
): Promise<ChatTeammate> => {
  const parsed = teammateIdSchema.safeParse(id);
  if (!parsed.success) {
    return refuse("not_found");
  }
  const key = { teammateId: parsed.data };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- at most one retry after a concurrent ownership change
    const row = await live(env, personId, key, "public", "others");
    const told = { name: row.name, role: row.role, ownerName: row.owner_name };
    if (!readsPlaybook(row, personId)) {
      // What an owner chooses to share of a playbook with colleagues would be
      // told here, and nowhere else.
      return told;
    }
    const desk = teammateObject(env, key.teammateId);
    try {
      // oxlint-disable-next-line no-await-in-loop -- at most one retry after a concurrent ownership change
      return { ...told, playbook: await desk.instructions(personId, key) };
    } catch (error) {
      if (
        attempt === 1 ||
        teammateErrors.codeOf(error) !== "teammate.forbidden"
      ) {
        throw error;
      }
      // Theirs to read no more since `row` was: read again, as it is now.
    }
  }
  return refuse("forbidden");
};
