import type { Card as DraftCard, Input } from "@grasp-os/shared/teammates";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { readWithin } from "../core-connection.ts";
import { codeOf, failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { useReadAgain, writingMs } from "./sync.ts";

// One draft as core has it, followed while it is open. What was read stays
// through a read that fails: the person may be writing in it. Only core
// saying that it is gone, or no longer theirs, takes it away.

/** How often one that couldn't be read is tried again, as the person is told it is. */
const retryMs = 15_000;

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

export const useDraft = (
  { teammateId, generation, draftId }: Input<"draft">,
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
          await session.teammates.draft({ teammateId, generation, draftId })
      );
      if (newest()) {
        setCard(read);
        if (card !== undefined && card.state !== read.state) {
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
        const why = failureText(error);
        const code = codeOf(error) ?? "";
        if (goneCodes.has(code)) {
          setGone(true);
        } else if (code === "teammate.conflict") {
          // Its teammate changed (an owner, a backup): the page reads who it
          // is now, and this is read again under that.
          await router.invalidate();
        } else {
          setFailed(why);
        }
      }
    }
  };
  const everyMs = (): number | undefined => {
    if (!seen || gone) {
      return undefined;
    }
    if (card?.state === "writing") {
      return writingMs;
    }
    return card === undefined || failed !== undefined ? retryMs : undefined;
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
