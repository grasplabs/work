import type { Card } from "@grasp-os/shared/teammates";

import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { keep, keptAs, ofTeammate } from "./kept.ts";
import { tellDesks } from "./sync.ts";

/** What the person made of a draft: their words, the revision they wrote them in, and whom it goes to. */
export interface Words {
  text: string;
  revision: number;
  to: string | null;
}

type Which = Pick<Card, "draftId" | "teammateId">;

/** The name a person's words in a draft are kept under. */
export const wordsIn = ({ teammateId, draftId }: Which): string =>
  ofTeammate(teammateId, `draft ${draftId}`);

/** The name of their words in one that was settled, for an undo to bring back with it. */
export const settledWords = ({ teammateId, draftId }: Which): string =>
  ofTeammate(teammateId, `settled ${draftId}`);

const isWords = (value: unknown): value is Words =>
  typeof value === "object" && value !== null && "revision" in value;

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
  // Theirs still where someone else settled it under them.
  const words = keptAs(core, settledWords(back)) ?? keptAs(core, wordsIn(back));
  if (isWords(words)) {
    keep(core, settledWords(back));
    keep(core, wordsIn(back), { ...words, revision: back.revision });
  }
  void tellDesks();
  return back;
};
