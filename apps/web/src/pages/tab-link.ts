import type { CoreConnection, SessionEnded } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { isTransient, retrying } from "../core/core.ts";
import { VersionFeed } from "./app-versions.ts";
import type { VersionListener } from "./app-versions.ts";

// What an App frame's page asks core: over the tab's one connection, the
// shell's own (core/core-connection.ts, spec 11.2), so a tab holds one
// authenticated connection however many frames it opens, a running App's
// page and a draft's preview alike, and one reading of the person's
// session. The frames themselves never see it: each reaches its App at
// the App's own address (page-host.ts), and the page asks here only what
// is its own (opening the page, the App's version, decisions, links,
// renewals).
//
// The connection is for one person. Once their session ends (signed out,
// revoked, or someone else signed in on the browser), every frame on it
// is told and stops before the page loads again. Nothing a frame sends or
// its App answers ends it: only core's own answers to the page.

type Ended = (why: SessionEnded) => void;

/**
 * The pauses before trying again what a frame needs to start, such as its
 * open: growing, but only a few, so a page whose core keeps failing says
 * so. Jittered, so frames whose calls failed together, as when core
 * restarts, don't all ask again at the same moment.
 */
const startRetryMs = [1000, 2000, 4000] as const;

/**
 * Runs `run` on the session `session` waits for, and a few times again,
 * with a growing pause, while it fails in a way that may pass (core
 * failing, or the connection breaking) and the frame is still `open`,
 * which is checked again right before each `run`. After a break, the next
 * try waits for the connection made again, for as long as that takes. Not
 * getting a session at all fails at once: the frame left, or the person's
 * session ended.
 */
const retryingOn = async <T>(
  session: () => Promise<Session>,
  run: (session: Session) => Promise<T>,
  open: () => boolean
): Promise<T> => {
  let connected = false;
  return await retrying(
    async () => {
      connected = false;
      const current = await session();
      // Checked in the turn `run` is called: a frame that left while the
      // session came sends nothing.
      if (!open()) {
        throw new Error("The frame was stopped.");
      }
      connected = true;
      return await run(current);
    },
    startRetryMs.map((ms) => ms / 2 + (Math.random() * ms) / 2),
    (failure) => connected && open() && isTransient(failure)
  );
};

/** Each tab connection's subscriptions to its Apps' versions. */
const feeds = new WeakMap<CoreConnection, VersionFeed>();

/** The version feed of `core`: one per connection, for all its frames. */
const feedOf = (core: CoreConnection): VersionFeed => {
  let feed = feeds.get(core);
  if (feed === undefined) {
    // Waits across reconnects for as long as the connection lasts.
    const always = new AbortController().signal;
    feed = new VersionFeed(
      async () => await core.session(always, { patient: true })
    );
    feeds.set(core, feed);
  }
  return feed;
};

/** What a frame needs of its connection to core. */
export interface FrameLink {
  /**
   * The signed-in session, once connected: waited for across reconnects
   * for as long as it takes, and refused once the session ended.
   */
  session: () => Promise<Session>;
  /** Runs `run` on the session, and again while it fails in a way that may pass. */
  retrying: <T>(run: (session: Session) => Promise<T>) => Promise<T>;
  /**
   * Holds the connection's heartbeat (`CoreConnection.keepAlive`) while a
   * frame's call waits on the frame's own socket: `onDropped` is called
   * once the page finds core no longer answers (`reach`), as a socket
   * that died without saying so does, so the frame lets go of its own
   * too. Returns what lets go of it.
   */
  keepAlive: (onDropped: () => void) => () => void;
  /**
   * Has `listener` told of `app`'s current version, through the one
   * subscription of it on the connection (app-versions.ts), until the
   * returned function is called.
   */
  followVersion: (app: string, listener: VersionListener) => () => void;
}

/** A frame's place on its connection to core. */
export interface Joined {
  link: FrameLink;
  /** The frame is gone: it hears no more of the connection, which stays. */
  leave: () => void;
}

/**
 * Joins the tab's connection `core`: `onEnded` is called once if the
 * person's session ends while the frame is on it. The frame waits for the
 * connection across reconnects for as long as it takes, as its start has
 * a deadline of its own (`pageLimits.openMs`) and a running page waits
 * out a reconnect, but no longer than it is on it: once it leaves, what
 * it still waits for is refused, so nothing it asked for is sent once
 * core is back.
 */
export const tabLink = (core: CoreConnection, onEnded: Ended): Joined => {
  const left = new AbortController();
  const stopListening = core.onEnded(onEnded);
  const session = async (): Promise<Session> =>
    await core.session(left.signal, { patient: true });
  return {
    link: {
      session,
      // Ending closes the connection, so a session is refused from then.
      retrying: async (run) =>
        await retryingOn(session, run, () => !left.signal.aborted),
      keepAlive: (onDropped) => {
        const release = core.keepAlive();
        const stopWatching = core.watchReach(() => {
          if (core.reach !== "reachable") {
            onDropped();
          }
        });
        return () => {
          stopWatching();
          release();
        };
      },
      followVersion: (app, listener) => feedOf(core).follow(app, listener),
    },
    leave: () => {
      stopListening();
      left.abort(new Error("The frame was stopped."));
    },
  };
};
