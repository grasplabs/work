import type { ConnectionToolChoice } from "@grasp-os/shared/connect";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { inTurn } from "./tool-choice-turns.ts";

// What core answers of connections' tools and their choices, read once for
// a page whatever shows them: what Grasp may do there and the overview's
// word on it (connection-tools.tsx), how many reads a shared connection
// gives those it opens to (connection-audience.tsx), and the toast that
// ends connecting (connected-toast.tsx). So they never differ on one page,
// and a change made in one shows in all.

/** A page's reads of its connections' choices. */
export interface PageChoices {
  /** What was read of each connection, by its ID. */
  read: Readonly<Record<string, Loaded<ConnectionToolChoice[]>>>;
  /** Reads a connection's choices for as long as it is held, once however many hold it; gives what lets go. */
  hold: (connectionId: string) => () => void;
  /** Reads one connection's choices now, within a turn of its own (`changeInTurn`). */
  readNow: (connectionId: string) => Promise<void>;
  /** Reads every connection held again, each in its turn: after a change over all of them. */
  readHeld: () => Promise<void>;
}

/** The page's reads, for `useChoicesOf` to ask. A read is in turn with the tab's changes (tool-choice-turns.ts). */
export const usePageChoices = (): PageChoices => {
  const core = useCore();
  // By connection: a read that lands late, after another was picked, keeps
  // to its own, and one picked again shows what was read until it is anew.
  const [read, setRead] = useState<PageChoices["read"]>({});
  const held = useRef(
    new Map<string, { holders: number; left: AbortController }>()
  );
  const readNow = async (
    connectionId: string,
    signal?: AbortSignal
  ): Promise<void> => {
    const choices = await loadFromCore(
      core,
      async (session) =>
        await session.connections.connectionToolChoices(connectionId),
      signal
    );
    if (signal?.aborted !== true) {
      setRead((had) => ({ ...had, [connectionId]: choices }));
    }
  };
  return {
    read,
    hold: (connectionId) => {
      const reads = held.current;
      const holding = reads.get(connectionId) ?? {
        holders: 0,
        left: new AbortController(),
      };
      holding.holders += 1;
      if (holding.holders === 1) {
        reads.set(connectionId, holding);
        const { signal } = holding.left;
        void inTurn(core, connectionId, async () => {
          if (!signal.aborted) {
            await readNow(connectionId, signal);
          }
        });
      }
      return () => {
        holding.holders -= 1;
        if (holding.holders === 0) {
          reads.delete(connectionId);
          holding.left.abort();
        }
      };
    },
    readNow: async (connectionId) => {
      await readNow(connectionId);
    },
    readHeld: async () => {
      await Promise.all(
        [...held.current.keys()].map(async (connectionId) => {
          await inTurn(core, connectionId, async () => {
            await readNow(connectionId);
          });
        })
      );
    },
  };
};

/** What the page read of `connectionId`'s choices: none while it is read, or for no connection. */
export const useChoicesOf = (
  page: PageChoices,
  connectionId: string | undefined
): Loaded<ConnectionToolChoice[]> | undefined => {
  const hold = useEffectEvent((id: string) => page.hold(id));
  useEffect(
    () => (connectionId === undefined ? undefined : hold(connectionId)),
    [connectionId]
  );
  return connectionId === undefined ? undefined : page.read[connectionId];
};

/**
 * How many of a connection's tools that only read the chat may use now:
 * Read, not blocked, their kind of access on. A new connection to a suite
 * or an app starts with them (connect's tool-choices.ts). Undefined while
 * they are read or none is asked, `null` where they couldn't be read.
 */
export const useReadsAllowed = (
  page: PageChoices,
  connectionId: string | undefined
): number | null | undefined => {
  const choices = useChoicesOf(page, connectionId);
  if (choices === undefined) {
    return undefined;
  }
  return choices.state === "ready"
    ? choices.data.filter(
        ({ choice, blocked, classOff }) =>
          choice === "read" && !blocked && classOff === undefined
      ).length
    : null;
};
