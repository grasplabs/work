import { createContext, use, useEffect, useRef, useState } from "react";

import type { Session } from "../core/core.ts";
import { useCore } from "../core/use-core.ts";
import { failureText } from "../errors/error-words.ts";

// Starting a sign-in at an app's provider, wherever it is pressed: the
// connect dialog (connect-dialog.tsx), and a card in a chat for an app that
// takes its sign-in alone (chat/cards/connector-proposal-card.tsx). Core
// checks who may, and where the browser comes back to.

/** What the page that opened the dialog keeps once its sign-in starts (ConnectDialog's `onLeaving`). */
export const Leaving = createContext<(() => Promise<void>) | undefined>(
  undefined
);

/**
 * Starting the sign-in at core, which answers with the provider's address
 * to send the browser to. "Try again" starts another attempt while one is
 * still waiting: only the newest attempt counts, so an older one that
 * answers late neither sends the browser away nor ends the wait. `attempt`
 * numbers them, so the waiting row starts over with each. `onFailed` hears
 * the error of the newest attempt, and gives the words for it where the
 * dialog has its own; otherwise it is said in the page's words for its
 * code.
 */
export const useSignInStart = () => {
  const core = useCore();
  const leaving = use(Leaving);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const newest = useRef(0);
  // Closed, the dialog's attempts count no more: one that answers later
  // neither sends the browser away nor says it failed. Nor do a page's that
  // the browser kept as it left and shows again on Back: it waits for nothing.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    const shownAgain = ({ persisted }: PageTransitionEvent): void => {
      if (persisted) {
        newest.current += 1;
        setBusy(false);
      }
    };
    window.addEventListener("pageshow", shownAgain);
    return () => {
      closed.current = true;
      window.removeEventListener("pageshow", shownAgain);
    };
  }, []);
  const begin = async (
    action: (session: Session) => Promise<{ url: string }>,
    onFailed?: (error: unknown) => string | undefined
  ): Promise<void> => {
    newest.current += 1;
    const mine = newest.current;
    const current = (): boolean => !closed.current && newest.current === mine;
    setAttempt(mine);
    setBusy(true);
    setFailure(undefined);
    try {
      const started = await core.withSession(action);
      if (current()) {
        // What led here is kept only now the sign-in has started: closed unfinished, nothing is.
        await leaving?.();
      }
      if (current()) {
        // Still busy: the browser leaves for the provider.
        window.location.assign(started.url);
      }
    } catch (error) {
      if (current()) {
        setFailure(onFailed?.(error) ?? failureText(error));
        setBusy(false);
      }
    }
  };
  return { attempt, begin, busy, failure };
};
