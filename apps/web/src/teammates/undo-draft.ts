import type { Card } from "@grasp-os/shared/teammates";

import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { keep, keptAs } from "./kept.ts";
import { tellDesks } from "./sync.ts";

/** What the person made of a draft: their words, and the revision they wrote them in. */
export interface Words {
  text: string;
  revision: number;
}

/** The name a person's words in a draft are kept under. */
export const wordsIn = (draftId: string): string => `draft ${draftId}`;

/** The name of their words in one that was settled, for an undo to bring back with it. */
export const settledWords = (draftId: string): string => `settled ${draftId}`;

/** Brings back a draft that was finished or dismissed, the person's own words in it. */
export const undoDraft = async (
  core: CoreConnection,
  session: Session,
  { teammateId, generation, draftId, revision }: Card
): Promise<Card> => {
  const back = await session.teammates.undoDraft({
    teammateId,
    generation,
    draftId,
    revision,
  });
  const text = keptAs(core, settledWords(draftId));
  if (typeof text === "string") {
    keep(core, settledWords(draftId));
    keep(core, wordsIn(draftId), { text, revision: back.revision });
  }
  tellDesks();
  return back;
};
