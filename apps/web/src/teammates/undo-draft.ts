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

/** What this tab last copied of a draft, in the revision it was copied from: written again, it isn't of it any more. */
export interface Copied extends Pick<Card, "block" | "revision" | "to"> {
  text: string;
}

/** The name that is kept under. */
export const copiedOf = ({ teammateId, draftId }: Which): string =>
  ofTeammate(teammateId, `copied ${draftId}`);

/** The name of their words in one that was settled, for an undo to bring back with it. */
export const settledWords = ({ teammateId, draftId }: Which): string =>
  ofTeammate(teammateId, `settled ${draftId}`);

/**
 * The person's words a settled draft was settled with: those they wrote in
 * the revision before it, as finishing or dismissing one moves it on by one.
 * Words from before it was written again by someone else are none of it.
 */
export const wordsSettled = (
  { revision }: Pick<Card, "revision">,
  kept: readonly (Words | undefined)[]
): Words | undefined => kept.find((words) => words?.revision === revision - 1);

const isWords = (value: unknown): value is Words =>
  typeof value === "object" && value !== null && "revision" in value;
const isCopied = (value: unknown): value is Copied =>
  isWords(value) && "block" in value;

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
  // Theirs still where someone else settled it under them. Those from before
  // someone else had it written again stay kept, for the person to put back.
  const words = wordsSettled(
    { revision },
    [keptAs(core, settledWords(back)), keptAs(core, wordsIn(back))].filter(
      isWords
    )
  );
  keep(core, settledWords(back));
  if (words !== undefined) {
    keep(core, wordsIn(back), { ...words, revision: back.revision });
  }
  // Settled and brought back, it is what was copied still.
  const copied = keptAs(core, copiedOf(back));
  if (isCopied(copied) && copied.revision === revision - 1) {
    keep(core, copiedOf(back), { ...copied, revision: back.revision }, true);
  }
  void tellDesks();
  return back;
};
