import type { OriginalEmail } from "@grasp-os/shared/home-preferences";
import { useEffect, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { useCore } from "../use-core.ts";

// What Home read of a mailbox for a card, so a card opened again asks for
// nothing: the mail whole, and the signature its reply goes out with. Each
// is read once for its item at one state, however many ask while it is on
// its way. Kept in the tab's memory alone, for its connection, so for the
// person signed in on it, and forgotten as that person's session ends
// (core-connection.ts); nothing is stored. What couldn't be read isn't
// kept: the next card opened asks again.

/** What was read for one item at one state. */
interface Kept<T> {
  state: string;
  /** Not there until it was read. */
  value?: T;
  reading: Promise<T | null>;
}

/** The items kept at once: past it, the one opened longest ago goes. */
const most = 50;

/** Keeps what `ask` gives for an item at a state. */
const keeps = <T extends object>(
  ask: (
    session: Session,
    input: { itemId: string; state: string }
  ) => Promise<T>
) => {
  let kept = new WeakMap<CoreConnection, Map<string, Kept<T>>>();
  const read = async (
    core: CoreConnection,
    itemId: string,
    state: string
  ): Promise<T | null> => {
    try {
      return await core.withSession(
        async (session) => await ask(session, { itemId, state }),
        undefined,
        { repeatable: true }
      );
    } catch {
      return null;
    }
  };
  return {
    forget: () => {
      kept = new WeakMap();
    },
    /** What was read for `itemId` as it stands at `state`, if it was. */
    known: (
      core: CoreConnection,
      itemId: string,
      state: string
    ): T | undefined => {
      const one = kept.get(core)?.get(itemId);
      return one?.state === state ? one.value : undefined;
    },
    /** Reads it, once while it is kept; null when it can't be read. */
    read: async (
      core: CoreConnection,
      itemId: string,
      state: string
    ): Promise<T | null> => {
      const items = kept.get(core) ?? new Map<string, Kept<T>>();
      kept.set(core, items);
      const before = items.get(itemId);
      const one: Kept<T> =
        before?.state === state
          ? before
          : { state, reading: read(core, itemId, state) };
      // Opened last, it goes last.
      items.delete(itemId);
      items.set(itemId, one);
      const [oldest] = items.keys();
      if (items.size > most && oldest !== undefined) {
        items.delete(oldest);
      }
      const value = await one.reading;
      if (value !== null) {
        one.value = value;
      } else if (items.get(itemId) === one) {
        items.delete(itemId);
      }
      return value;
    },
  };
};

/** The mails read whole, each at the state of its conversation. */
export const originals = keeps<OriginalEmail>(
  async (session, input) => await session.home.originalEmail(input)
);

/** The signatures replies go out with, each for its draft; `text` is null for none. */
export const signatures = keeps<{ text: string | null }>(
  async (session, { itemId }) => ({
    text: await session.home.signature({ itemId }),
  })
);

/** Forgets all that was read: it was the person's who signed out. */
export const forgetOriginals = (): void => {
  originals.forget();
  signatures.forget();
};

/**
 * What `from` keeps for `itemId` at `state`, read once it is `wanted`:
 * undefined until it is there, null when it can't be read.
 */
export const useKeptRead = <T extends object>(
  from: ReturnType<typeof keeps<T>>,
  itemId: string,
  state: string | null,
  wanted: boolean
): T | null | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{ state: string; value: T | null }>();
  const known = state === null ? undefined : from.known(core, itemId, state);
  const asks =
    wanted && state !== null && known === undefined && read?.state !== state;
  useEffect(() => {
    let current = true;
    const load = async () => {
      if (!asks) {
        return;
      }
      const value = await from.read(core, itemId, state);
      if (current) {
        setRead({ state, value });
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, from, itemId, state, asks]);
  if (state === null) {
    return null;
  }
  return known ?? (read?.state === state ? read.value : undefined);
};
