import type {
  ConnectionToolChoices,
  ConnectorTools,
} from "@grasp-os/shared/connector-tools";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { changeInTurn, inTurn } from "./tool-choice-turns.ts";

// What core answers of connections' tools and their choices, read once for
// a page whatever shows them: what Grasp may do there and the overview's
// word on it (connection-tools.tsx), how many reads a shared connection
// gives those it opens to (connection-audience.tsx), and the toast that
// ends connecting (connected-toast.tsx). So they never differ on one page,
// and a change made in one shows in all. A list connect hasn't read yet is
// loaded once the page saw so, and its tools show as soon as they are in.

/** A page's reads of its connections' choices. */
export interface PageChoices {
  /** What was read of each connection, by its ID. */
  read: Readonly<Record<string, Loaded<ConnectionToolChoices>>>;
  /** Reads a connection's choices for as long as it is held, once however many hold it; gives what lets go. */
  hold: (connectionId: string) => () => void;
  /** Reads one connection's choices now, within a turn of its own (`changeInTurn`). */
  readNow: (connectionId: string) => Promise<void>;
  /** Reads every connection held again, each in its turn: after a change over all of them. */
  readHeld: () => Promise<void>;
  /**
   * Has Grasp load a connection's list that wasn't read, then reads its
   * choices: whether its tools are in now.
   */
  load: (connectionId: string) => Promise<boolean>;
  /** The turns its loads go in (tool-choice-turns.ts): one is on its way while they change. */
  loads: string;
}

/**
 * Each tab's loads of a connection's list on their way, by connection, so
 * a page left and opened again meanwhile waits for one rather than take it
 * for failed: connect marks a list tried as its read starts, and can't
 * tell one still on its way from one that failed. A page loaded anew,
 * another tab or a read a chat started knows of none here, and may say so
 * of a list still loading, until it is tried again.
 */
const loadingOf = new WeakMap<CoreConnection, Map<string, Promise<boolean>>>();

/** What `load` of connection `id` comes to, kept in `loadingOf` until then. */
const whileLoading = async (
  core: CoreConnection,
  id: string,
  load: Promise<boolean>
): Promise<boolean> => {
  const loading = loadingOf.get(core) ?? new Map<string, Promise<boolean>>();
  loadingOf.set(core, loading);
  loading.set(id, load);
  try {
    return await load;
  } finally {
    if (loading.get(id) === load) {
      loading.delete(id);
    }
  }
};

/**
 * How long a page waits for a list to load: longer than connect gives the
 * server to list its tools.
 */
const listLoadMs = 40_000;

/**
 * Has Grasp load a list of `connector`'s for an admin's block view, where
 * none of `blocks` was read yet: the tools as that left them. It goes in
 * turn with the page's other loads (`loads`), as none may find another's
 * still on its way and take it for failed; one that never came back counts
 * as failed.
 */
export const loadBlocks = async (
  core: CoreConnection,
  loads: string,
  connector: string,
  blocks: ConnectorTools
): Promise<ConnectorTools> => {
  let answer: ConnectorTools = { ...blocks, lists: "failed" };
  await changeInTurn(core, loads, async () => {
    const asked = await loadFromCore(
      core,
      async (session) =>
        await session.connections.connectorTools(connector, true),
      undefined,
      listLoadMs
    );
    if (asked.state === "ready") {
      answer = asked.data;
    }
  });
  return answer;
};

/**
 * The page's reads, for `useChoicesOf` to ask. A read is in turn with the
 * tab's changes (tool-choice-turns.ts); the lists `page` has loaded load
 * one after another, also once it was left and opened again.
 */
export const usePageChoices = (page: string): PageChoices => {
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
  ): Promise<Loaded<ConnectionToolChoices>> => {
    const choices = await loadFromCore(
      core,
      async (session) =>
        await session.connections.connectionToolChoices(connectionId),
      signal
    );
    if (signal?.aborted !== true) {
      setRead((had) => ({ ...had, [connectionId]: choices }));
    }
    return choices;
  };
  const loads = `load:${page}`;
  const loadInTurn = async (connectionId: string): Promise<boolean> => {
    // One that never came back counts as failed, as for `loadBlocks`: it
    // can be tried again from there.
    let answer: ConnectionToolChoices = { list: "failed", never: 0, tools: [] };
    await changeInTurn(core, loads, async () => {
      const asked = await loadFromCore(
        core,
        async (session) =>
          await session.connections.connectionToolChoices(connectionId, true),
        undefined,
        listLoadMs
      );
      if (asked.state === "ready") {
        answer = asked.data;
      }
    });
    if (answer.list !== "read") {
      const data = answer;
      setRead((had) => ({ ...had, [connectionId]: { state: "ready", data } }));
      return false;
    }
    // Its tools are shown as they are in their turn, never before a change
    // of their choices already on its way.
    await inTurn(core, connectionId, async () => {
      await readNow(connectionId);
    });
    return true;
  };
  const load = async (connectionId: string): Promise<boolean> =>
    await whileLoading(core, connectionId, loadInTurn(connectionId));
  /**
   * The first read of a connection held: after a load of its list still on
   * its way, unread until then; else loading one that wasn't read. One it
   * waited for that failed is tried again only when someone asks.
   */
  const readFirst = async (
    connectionId: string,
    signal: AbortSignal
  ): Promise<void> => {
    const loading = loadingOf.get(core)?.get(connectionId);
    if (loading !== undefined) {
      setRead((had) => ({
        ...had,
        [connectionId]: {
          state: "ready",
          data: { list: "unread", never: 0, tools: [] },
        },
      }));
      await loading.catch(() => false);
    }
    await inTurn(core, connectionId, async () => {
      if (signal.aborted) {
        return;
      }
      const now = await readNow(connectionId, signal);
      if (
        loading === undefined &&
        !signal.aborted &&
        now.state === "ready" &&
        now.data.list !== "read"
      ) {
        // Not awaited: it reads the choices again in a turn after this.
        void load(connectionId);
      }
    });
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
        void readFirst(connectionId, holding.left.signal);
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
    load,
    loads,
  };
};

/** What the page read of `connectionId`'s choices: none while it is read, or for no connection. */
export const useChoicesOf = (
  page: PageChoices,
  connectionId: string | undefined
): Loaded<ConnectionToolChoices> | undefined => {
  const hold = useEffectEvent((id: string) => page.hold(id));
  useEffect(
    () => (connectionId === undefined ? undefined : hold(connectionId)),
    [connectionId]
  );
  return connectionId === undefined ? undefined : page.read[connectionId];
};

/**
 * How many of a connection's tools that only read the chat may use now:
 * Read, not paid, not blocked, their permission on. A new connection to a suite
 * or an app starts with them (connect's calls/tool-choices.ts). Undefined while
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
    ? choices.data.tools.filter(
        ({ choice, blocked, classOff, paid }) =>
          choice === "read" &&
          !blocked &&
          classOff === undefined &&
          paid !== true
      ).length
    : null;
};
