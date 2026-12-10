import type { ChatMessage } from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

import { thinkingIn } from "./play.ts";

// What this tab saw of Grasp's thinking (grasplabs/prototype
// `data/brain-thinking.ts`, its logic alone): when each step reached it, so
// it plays as it comes, and the answers whose picture the person put away.
// Nothing of it is kept in the browser: the steps are core's, kept with the
// answer. Apart from how the brain draws it (use-thinking.ts), so the chat
// thread on every page reads it without loading any of that.

/** What the tab saw of Grasp's thinking; a new one whenever any of it changes. */
interface ThinkingLog {
  /** When each step reached the tab, by its call. */
  arrived: ReadonlyMap<string, number>;
  /** The questions whose picture the person put away. */
  putAway: ReadonlySet<number>;
}

const empty: ThinkingLog = {
  arrived: new Map(),
  putAway: new Set(),
};

let log = empty;
const listeners = new Set<() => void>();

const change = (next: Partial<ThinkingLog>): void => {
  log = { ...log, ...next };
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * The steps of a chat that reached this tab while Grasp answers
 * (`running`): when each first did, so it plays as it comes. Steps read
 * with an answer already done never play by themselves.
 */
export const noteArrivals = (
  messages: readonly ChatMessage[],
  running: boolean
): void => {
  if (!running) {
    return;
  }
  const now = Date.now();
  const fresh = (thinkingIn(messages).at(-1)?.calls ?? []).filter(
    (call) => !log.arrived.has(call)
  );
  if (fresh.length > 0) {
    change({
      arrived: new Map([
        ...log.arrived,
        ...fresh.map((call): [string, number] => [call, now]),
      ]),
    });
  }
};

/** The person put a question's picture away: the brain is itself again. */
export const putThinkingAway = (questionId: number): void => {
  if (log.putAway.has(questionId)) {
    return;
  }
  change({ putAway: new Set([...log.putAway, questionId]) });
};

/** Forgets what the tab saw: it was the thinking of whoever signed out. */
export const forgetThinking = (): void => {
  change(empty);
};

/** What the tab saw of Grasp's thinking, renewed as it changes. */
export const useThinkingLog = (): ThinkingLog =>
  useSyncExternalStore(subscribe, () => log);
