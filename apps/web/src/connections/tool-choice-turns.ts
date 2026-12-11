import { useSyncExternalStore } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { reportError } from "../error-reports.ts";

// Each connection's changes of its tools' choices, and the reads of them,
// in turn, for the whole tab rather than one open page (GRA-2383): a page
// left and opened again while a change is on its way reads the choices
// only once that change is made, never what core had before it. Kept by
// the tab's connection to core, as other reads the tab shares are
// (integration-panel.tsx `toolsRead`).

/** One tab's queues, and its changes on their way, by connection. */
interface Turns {
  queues: Map<string, Promise<void>>;
  /** How many changes each connection has queued or on their way. */
  changing: Map<string, number>;
  listeners: Set<() => void>;
  /** One for the tab, so React keeps its subscription. */
  subscribe: (listener: () => void) => () => void;
}

const turnsOf = new WeakMap<CoreConnection, Turns>();

const turnsFor = (core: CoreConnection): Turns => {
  const known = turnsOf.get(core);
  if (known !== undefined) {
    return known;
  }
  const listeners = new Set<() => void>();
  const turns: Turns = {
    queues: new Map(),
    changing: new Map(),
    listeners,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  turnsOf.set(core, turns);
  return turns;
};

/**
 * Runs `run` once all queued for connection `id` is done, in its place: a
 * connection's changes and reads in turn, so a read never overtakes a
 * change, nor one asked before a change answers after one asked after it.
 * Another connection's go meanwhile. A turn that fails is reported as the
 * page's fault and the next goes all the same: the queue lasts as long as
 * the tab, and one failed turn must never hold up those after it. It
 * ends once its own turn has.
 */
export const inTurn = async (
  core: CoreConnection,
  id: string,
  run: () => Promise<void>
): Promise<void> => {
  const { queues } = turnsFor(core);
  const before = queues.get(id) ?? Promise.resolve();
  const turn = (async () => {
    await before;
    try {
      await run();
    } catch (error) {
      void reportError("uncaught", error);
    }
  })();
  queues.set(id, turn);
  await turn;
};

/**
 * A change of connection `id`'s choices, and the read after it, in turn
 * (`inTurn`): the connection is changing (`useChanging`) from when it is
 * queued until that read is in, when it ends.
 */
export const changeInTurn = async (
  core: CoreConnection,
  id: string,
  run: () => Promise<void>
): Promise<void> => {
  const turns = turnsFor(core);
  const told = (): void => {
    for (const listener of turns.listeners) {
      listener();
    }
  };
  turns.changing.set(id, (turns.changing.get(id) ?? 0) + 1);
  told();
  await inTurn(core, id, async () => {
    try {
      await run();
    } finally {
      const left = (turns.changing.get(id) ?? 1) - 1;
      if (left === 0) {
        turns.changing.delete(id);
      } else {
        turns.changing.set(id, left);
      }
      told();
    }
  });
};

/** Whether connection `id` has a change queued or on its way, in this tab. */
export const useChanging = (
  core: CoreConnection,
  id: string | undefined
): boolean => {
  const turns = turnsFor(core);
  return useSyncExternalStore(
    turns.subscribe,
    () => id !== undefined && turns.changing.has(id)
  );
};
