import type { Card as DraftCard, Input } from "@grasp-os/shared/teammates";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { codeOf, failureText } from "../error-words.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { useCore } from "../use-core.ts";
import { tellDesks, useReadAgain, writingMs } from "./sync.ts";

// One draft as core has it, followed while it is open. What was read stays
// through a read that fails: the person may be writing in it. Only core
// saying that it is gone, or no longer theirs, takes it away.

/** How often a draft is looked at once it is written. */
const quietMs = 60_000;

/** Core's answers that mean this draft is not the person's to check any more. */
const goneCodes = new Set(["teammate.not_found", "teammate.forbidden"]);

export interface DraftRead {
  /** As last read; none until then. */
  card: DraftCard | undefined;
  /** It can't be read any more, and why. */
  gone: string | undefined;
  /** Why the last read failed, what was read before it staying. */
  failed: string | undefined;
  readAgain: () => Promise<void>;
  /** Core's answer to something done to it, which is newer than any read under way. */
  put: (card: DraftCard) => void;
}

export const useDraft = ({
  teammateId,
  generation,
  draftId,
}: Input<"draft">): DraftRead => {
  const core = useCore();
  const router = useRouter();
  const [card, setCard] = useState<DraftCard>();
  const [gone, setGone] = useState<string>();
  const [failed, setFailed] = useState<string>();
  // Counts the reads and what was put, so an older read's answer is left.
  const last = useRef(0);
  const readAgain = async () => {
    last.current += 1;
    const mine = last.current;
    try {
      const read = await core.withSession(
        async (session) =>
          await session.teammates.draft({ teammateId, generation, draftId }),
        undefined,
        { repeatable: true }
      );
      if (mine === last.current) {
        setCard(read);
        if (card !== undefined && card.state !== read.state) {
          // Written by now, or settled elsewhere: the lists and counts say so too.
          tellDesks();
        }
        setFailed(undefined);
        setGone(undefined);
      }
    } catch (error) {
      if (mine === last.current) {
        const why = failureText(error);
        const code = codeOf(error) ?? "";
        if (goneCodes.has(code)) {
          setGone(why);
        } else if (code === "teammate.conflict") {
          // Its teammate changed (an owner, a backup): the page reads who it
          // is now, and this is read again under that.
          frameChanged();
          await router.invalidate();
        } else {
          setFailed(why);
        }
      }
    }
  };
  useReadAgain(
    () => {
      void readAgain();
    },
    card?.state === "writing" ? writingMs : quietMs,
    `${teammateId} ${generation} ${draftId}`
  );
  return {
    card,
    gone,
    failed,
    readAgain,
    put: (next) => {
      last.current += 1;
      setCard(next);
      setFailed(undefined);
    },
  };
};
