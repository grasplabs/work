import type { OriginalEmail } from "@grasp-os/shared/home-preferences";

import type { CoreConnection } from "../core/core-connection.ts";

// The mails Home read whole, so a card opened again asks for nothing: each
// by its item and the state of its conversation, once however many ask
// while it is on its way. Kept in the tab's memory alone, for its
// connection, so for the person signed in on it, and forgotten as that
// person's session ends (core/core-connection.ts); nothing is stored. A mail
// that couldn't be read isn't kept: the next card opened asks again.

/** One mail at one state of its conversation. */
interface Kept {
  state: string;
  /** Not there until it was read. */
  mail?: OriginalEmail;
  reading: Promise<OriginalEmail | null>;
}

/** The mails kept at once: past it, the one opened longest ago goes. */
const most = 50;

let kept = new WeakMap<CoreConnection, Map<string, Kept>>();

/** Forgets every mail read: they were the person's who signed out. */
export const forgetOriginals = (): void => {
  kept = new WeakMap();
};

const read = async (
  core: CoreConnection,
  itemId: string,
  state: string
): Promise<OriginalEmail | null> => {
  try {
    return await core.withSession(
      async (session) => await session.home.originalEmail({ itemId, state }),
      undefined,
      { repeatable: true }
    );
  } catch {
    return null;
  }
};

/** The mail of `itemId` as it stands at `state`, if it was read already. */
export const keptOriginal = (
  core: CoreConnection,
  itemId: string,
  state: string
): OriginalEmail | undefined => {
  const one = kept.get(core)?.get(itemId);
  return one?.state === state ? one.mail : undefined;
};

/** Reads the mail of `itemId` at `state`, once while it is kept; null when it can't be read. */
export const readOriginal = async (
  core: CoreConnection,
  itemId: string,
  state: string
): Promise<OriginalEmail | null> => {
  const mails = kept.get(core) ?? new Map<string, Kept>();
  kept.set(core, mails);
  const known = mails.get(itemId);
  const one: Kept =
    known?.state === state
      ? known
      : { state, reading: read(core, itemId, state) };
  // Opened last, it goes last.
  mails.delete(itemId);
  mails.set(itemId, one);
  const [oldest] = mails.keys();
  if (mails.size > most && oldest !== undefined) {
    mails.delete(oldest);
  }
  const mail = await one.reading;
  if (mail !== null) {
    one.mail = mail;
  } else if (mails.get(itemId) === one) {
    mails.delete(itemId);
  }
  return mail;
};
