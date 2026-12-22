import { useBlocker } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import type { Unsaved } from "../drafts/unsaved-note.tsx";

// Leaving a workflow with something typed that its draft doesn't hold: the
// person is asked first (pages/leave-confirm-dialog.tsx, as a page of an
// App with a form being filled in asks), or by the browser where the tab
// itself goes. The workflow's own views share its address, so going between
// them never asks. A change that saves as it should asks nothing either:
// the press that leaves also leaves its field, which saves it, and leaving
// waits for that a moment.

/** How long leaving waits for a save on its way before it asks. */
const saveWaitMs = 1000;

/** What the dialog that asks before leaving takes; `unsaved` is what the canvas says isn't in the draft. */
export const useLeaveUnsaved = (
  unsaved: Unsaved | undefined
): { open: boolean; onLeave: () => void; onStay: () => void } => {
  const state = unsaved?.state;
  // As it is while a leave waits, between renders.
  const now = useRef(state);
  const waiting = useRef(new Set<() => void>());
  useEffect(() => {
    now.current = state;
    for (const look of waiting.current) {
      look();
    }
  }, [state]);

  /** Whether leaving loses something, once what saves by itself did, or didn't in time. */
  const loses = async (): Promise<boolean> => {
    if (now.current === undefined) {
      return false;
    }
    if (
      now.current === "typing" &&
      document.activeElement instanceof HTMLElement
    ) {
      // Back, or a key: the field was never left, which saves it.
      document.activeElement.blur();
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const look = (): void => {
      if (now.current === undefined || now.current === "stuck") {
        resolve(true);
      }
    };
    const timer = setTimeout(() => {
      resolve(false);
    }, saveWaitMs);
    waiting.current.add(look);
    look();
    await promise;
    clearTimeout(timer);
    waiting.current.delete(look);
    return now.current !== undefined;
  };

  const leaving = useBlocker({
    shouldBlockFn: async ({ current, next }) =>
      current.pathname !== next.pathname && (await loses()),
    enableBeforeUnload: () => state !== undefined,
    withResolver: true,
  });
  return {
    open: leaving.status === "blocked",
    onLeave: () => {
      leaving.proceed?.();
    },
    onStay: () => {
      leaving.reset?.();
    },
  };
};
