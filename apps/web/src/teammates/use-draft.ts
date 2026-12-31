import { errorCodeOf } from "@grasp-os/shared/errors";
import type { Card as DraftCard, Input } from "@grasp-os/shared/teammates";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { readWithin } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { useCore } from "../core/use-core.ts";
import { failureText } from "../errors/error-words.ts";
import { isGoing } from "./message.ts";
import { useReadAgain, waitingMs, writingMs } from "./sync.ts";
import { forgetHeld } from "./undo-draft.ts";

// One draft as core has it, followed while it is open. What was read stays
// through a read that fails: the person may be writing in it. Only core
// saying that it is gone, or no longer theirs, takes it away.

/** How often one that couldn't be read is tried again, as the person is told it is. */
const retryMs = 15_000;

/** How often one that is on its way out is looked at while Undo is meant to be there. */
const goingMs = 1000;

/** How long it is looked at every second before slowing to `retryMs`. */
const goingFastMs = 10_000;

/** Core's answers that mean this draft is not the person's to check any more. */
const goneCodes = new Set(["teammate.not_found", "teammate.forbidden"]);

export interface DraftRead {
  /** As last read; none until then. */
  card: DraftCard | undefined;
  /** It isn't there any more, or not the person's to check. */
  gone: boolean;
  /** Why the last read failed, what was read before it staying. */
  failed: string | undefined;
  /** Core's answer to something done to it, which is newer than any read under way. */
  put: (card: DraftCard) => void;
}

/** A draft, and its Soul's generation, where the page knows it: a chat doesn't. */
type Known = Omit<Input<"draft">, "generation"> &
  Partial<Pick<Input<"draft">, "generation">>;

/**
 * The draft as its Soul has it, by the generation known here. Where the Soul
 * is at another by now (an owner, a backup), under that, once `changed` is told.
 */
const readDraft = async (
  session: Session,
  { teammateId, generation, draftId }: Known,
  changed: () => void
): Promise<DraftCard> => {
  try {
    if (generation !== undefined) {
      return await session.teammates.draft({ teammateId, generation, draftId });
    }
  } catch (error) {
    if (errorCodeOf(error) !== "teammate.conflict") {
      throw error;
    }
  }
  const now = await session.teammates.get({ teammateId });
  if (generation !== undefined) {
    changed();
  }
  return await session.teammates.draft({
    teammateId,
    generation: now.generation,
    draftId,
  });
};

export const useDraft = (
  {
    teammateId,
    generation,
    draftId,
    state,
    delivery,
  }: Known &
    /** What the page says of it already, before it is first read. */
    Partial<Pick<DraftCard, "delivery" | "state">>,
  /** Finished or dismissed while it was open here, in another window or by someone else. */
  onSettled?: (card: DraftCard) => void,
  /** Whether it is on screen, or was: until then nothing of it is read. */
  seen = true
): DraftRead => {
  const core = useCore();
  const router = useRouter();
  const [card, setCard] = useState<DraftCard>();
  const [gone, setGone] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [slowGoing, setSlowGoing] = useState<string>();
  const going =
    seen && !gone && card !== undefined && isGoing(card)
      ? `${teammateId} ${draftId}`
      : undefined;
  useEffect(() => {
    if (going === undefined) {
      return nothing;
    }
    const timer = setTimeout(setSlowGoing, goingFastMs, going);
    return () => {
      clearTimeout(timer);
      setSlowGoing(undefined);
    };
  }, [going]);
  // Counts the reads and what was put, so an older read's answer is left.
  const last = useRef(0);
  const readAgain = async (
    signal: AbortSignal,
    tellOthers: () => Promise<void>
  ) => {
    if (!seen) {
      return;
    }
    last.current += 1;
    const mine = last.current;
    const newest = () => mine === last.current && !signal.aborted;
    try {
      const read = await readWithin(
        core,
        async (session) =>
          await readDraft(
            session,
            {
              teammateId,
              // The page may never hear of its Soul's next one, as of a reply Home lists no more.
              generation:
                card === undefined
                  ? generation
                  : Math.max(generation ?? 0, card.generation),
              draftId,
            },
            () => {
              // Who it is now, and what the person may do there, is the page's to say.
              void router.invalidate({ sync: true });
            }
          )
      );
      if (newest()) {
        setCard(read);
        forgetHeld(core, read);
        const was = card ?? { state, delivery };
        if (
          was.state !== undefined &&
          (was.state !== read.state ||
            was.delivery?.state !== read.delivery?.state)
        ) {
          if (read.state === "done" || read.state === "dismissed") {
            onSettled?.(read);
          }
          // Written by now, or settled elsewhere: the lists and counts say so too.
          void tellOthers();
        }
        setFailed(undefined);
        setGone(false);
      }
    } catch (error) {
      if (newest()) {
        if (goneCodes.has(errorCodeOf(error) ?? "")) {
          setGone(true);
        } else {
          setFailed(failureText(error));
        }
      }
    }
  };
  const everyMs = (): number | undefined => {
    if (!seen || gone) {
      return undefined;
    }
    if (card?.state === "writing") {
      return (card.failureCode ?? null) === null ? writingMs : waitingMs;
    }
    if (card === undefined || failed !== undefined) {
      return retryMs;
    }
    if (going === undefined) {
      return undefined;
    }
    return slowGoing === going ? retryMs : goingMs;
  };
  useReadAgain(
    readAgain,
    {
      everyMs: everyMs(),
      // Someone else may have checked it meanwhile; what is settled or gone only hears of changes.
      onReturn:
        seen && !gone && card?.state !== "done" && card?.state !== "dismissed",
    },
    seen ? `${teammateId} ${generation} ${draftId}` : undefined
  );
  return {
    card,
    gone,
    failed,
    put: (next) => {
      last.current += 1;
      setCard(next);
      setFailed(undefined);
    },
  };
};
