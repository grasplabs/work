import { agentErrors } from "@grasp-os/shared/agent";
import { applyPartial } from "@grasp-os/shared/chat";
import type {
  ChatBinding,
  ChatHistoryPage,
  ChatMessage,
  ChatPartial,
  ChatProvenance,
  ChatQueued,
  ChatReading,
  ChatStop,
  ChatUpdate,
  ChatWaits,
  ChatWork,
} from "@grasp-os/shared/chat";
import { chatToolEventsKept } from "@grasp-os/shared/chat-tools";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import { authErrors } from "@grasp-os/shared/errors";
import type { ModelWait } from "@grasp-os/shared/models";
import type { SubscriptionApi } from "@grasp-os/shared/pages";
import { RpcStub } from "capnweb";

import type { CoreConnection } from "../core/core-connection.ts";
import { CoreTimeoutError, isTransient, retrying, wait } from "../core/core.ts";
import type { Session } from "../core/core.ts";
import { failureText } from "../errors/error-words.ts";

// Following one chat as it streams (`chats.watch` in core), on the tab's
// connection, which connects again when it drops. After a drop, the watch starts
// again after the last message this page has, so nothing is missed or
// shown twice; a reload starts from the first. The person's list of chats
// is followed the same way (chat/list/chat-list.ts).

/** A chat as the page shows it, put together from its updates. */
export interface ChatView {
  messages: ChatMessage[];
  /** The response being written; `null` between responses. */
  partial: ChatPartial | null;
  /** The calls the chat's code made, oldest first: the latest core keeps. */
  tools: ChatToolEvent[];
  /** How far the call that reads many files now is, if one does. */
  reading?: ChatReading | undefined;
  running: boolean;
  /**
   * The last message there was as the turn that runs began, or its latest
   * response: whatever the agent said up to it wasn't that turn's last word.
   * By a response too, as two turns can follow on one another with no update
   * between them that says nothing ran.
   */
  ranAfter?: number | undefined;
  /** The questions sent while it runs that its agent hasn't taken yet, oldest first. */
  queued: ChatQueued[];
  provenance: ChatProvenance;
  /** Why the last question stopped short; `null` once another starts. */
  stopped: ChatStop | null;
  /** Whether the last turn ended cut off, for Continue to pick up. */
  cutOff: boolean;
  /**
   * What the agent worked on, the most recently first: the same list
   * until what it worked on changes (`ChatUpdate.worked`).
   */
  worked: readonly ChatWork[];
  /**
   * What the chat is about, its mode and where its plan stands
   * (`ChatUpdate.binding`): the same until it changes; none before the
   * first update.
   */
  binding?: ChatBinding;
  /**
   * The connections and packages its agent asked for that wait (`ChatWaits`):
   * the same until they change; none before the first update.
   */
  waits?: ChatWaits;
  /** Whether the turn checks the drafts it wrote now, past its answer. */
  checking: boolean;
  /** What the turn's model request waits on now, if anything. */
  waiting: ModelWait | null;
  /** Last message read, from the first window and successful marks in this tab. */
  seenUpTo: number | null;
  /** Whether the first update has come. */
  loaded: boolean;
  /**
   * Whether the chat has messages before the first of `messages`: its
   * watch sends the newest page (`ChatUpdate.older`), and older ones are
   * read a page at a time as the person scrolls back (`withOlder`).
   */
  older: boolean;
  /**
   * Whether it is the tab's last view of the chat (chat-watch.ts), shown
   * until its watch's first update replaces it.
   */
  stale?: boolean;
  /**
   * Whether the watch is still catching up after a drop or between frames
   * of a snapshot. What the tab shows may be behind.
   */
  resuming?: boolean;
}

export const emptyView: ChatView = {
  messages: [],
  partial: null,
  tools: [],
  running: false,
  queued: [],
  provenance: { sources: [] },
  stopped: null,
  cutOff: false,
  worked: [],
  checking: false,
  waiting: null,
  loaded: false,
  seenUpTo: null,
  older: false,
};

/** `kept` with `added` merged by ID, oldest first, the latest core keeps; the same list while nothing is added. */
const mergedTools = (
  kept: ChatToolEvent[],
  added: readonly ChatToolEvent[] | undefined
): ChatToolEvent[] => {
  if (added === undefined || added.length === 0) {
    return kept;
  }
  const byId = new Map(kept.map((event) => [event.id, event]));
  for (const event of added) {
    byId.set(event.id, event);
  }
  return [...byId.values()]
    .toSorted((a, b) => a.id - b.id)
    .slice(-chatToolEventsKept);
};

/**
 * What waits as core sent it, `now`, with what the page has, `had`, of each
 * kind core is still reading (`stop` is `null`): nothing new is known of it,
 * so a card that shows stays, and what isn't known stays unknown.
 */
const waitsAfter = (
  had: ChatWaits | undefined,
  now: ChatWaits | undefined
): ChatWaits | undefined => {
  const unread = new Set<string>(
    now?.refused.flatMap(({ kind, stop }) => (stop === null ? [kind] : []))
  );
  if (now === undefined || had === undefined || unread.size === 0) {
    return now;
  }
  const isUnread = ({ kind }: { kind: string }) => unread.has(kind);
  return {
    at: unread.has("step") ? had.at : now.at,
    waiting: [...now.waiting, ...had.waiting.filter(isUnread)],
    more: {
      ...now.more,
      ...Object.fromEntries(
        Object.entries(had.more).filter(([kind]) => unread.has(kind))
      ),
    },
    refused: [
      ...now.refused.filter(({ stop }) => stop !== null),
      ...had.refused.filter(isUnread),
    ],
  };
};

/** `now`, unless unsent or the same as `had`: then `had` itself, so nothing reads again for it. */
const sameOr = <T>(had: T, now: T | undefined): T =>
  now === undefined || JSON.stringify(now) === JSON.stringify(had) ? had : now;

/**
 * `view` with `update` applied: new messages and calls added once, in
 * order, a message it has that reads otherwise now (`replaced`: one an
 * erasure withheld since) in place of the one it had, and a window
 * (`older` set) in place of every message it had.
 */
export const applyUpdate = (view: ChatView, update: ChatUpdate): ChatView => {
  // A window: what it had goes.
  const kept = update.older === undefined ? view.messages : [];
  const last = kept.at(-1)?.id ?? 0;
  const replaced = new Map(
    (update.replaced ?? []).map((message) => [message.id, message] as const)
  );
  const added = update.messages.filter(({ id }) => id > last);
  // The same list for each word of an answer: the thread works its rows
  // out again only for another.
  const messages =
    replaced.size === 0 && added.length === 0
      ? kept
      : [
          ...kept.map((message) => replaced.get(message.id) ?? message),
          ...added,
        ];
  // Nothing written, and the update right after what `view` holds: one after
  // a gap (a chat opened, a watch taken up again) doesn't say when its turn began.
  const next = view.loaded && view.resuming !== true && update.partial === null;
  const before = next ? view.messages : messages;
  return {
    messages,
    partial: applyPartial(view.partial, update.partial),
    tools: mergedTools(view.tools, update.tools),
    reading: update.reading,
    running: update.running,
    ranAfter: next && view.running ? view.ranAfter : before.at(-1)?.id,
    queued: update.queued ?? [],
    // Sent first, then only when it changes.
    provenance: update.provenance ?? view.provenance,
    stopped: update.stopped,
    cutOff: update.cutOff,
    worked: sameOr(view.worked, update.worked),
    binding: sameOr(view.binding, update.binding),
    waits: sameOr(view.waits, waitsAfter(view.waits, update.waits)),
    checking: update.checking,
    waiting: update.waiting,
    loaded: true,
    seenUpTo: update.seenUpTo === undefined ? view.seenUpTo : update.seenUpTo,
    ...(update.more === true ? { resuming: true } : {}),
    // With each window; a watch taken up again with only what came since
    // leaves them as they were.
    older: update.older ?? view.older,
  };
};

/**
 * `view` with an older page of its chat (`ChatsApi.history`) put before
 * its messages, when it was read before the first of them: one read for
 * a view replaced since (its first update, over a kept view) is let go.
 */
export const withOlder = (
  view: ChatView,
  before: number,
  page: ChatHistoryPage
): ChatView =>
  view.messages[0]?.id === before
    ? {
        ...view,
        messages: [
          ...page.messages.filter(({ id }) => id < before),
          ...view.messages,
        ],
        older: page.older,
      }
    : view;

/**
 * The pauses before trying again to start following while core fails: only
 * a few, so a chat whose core keeps failing says so, and then goes on
 * trying as after a drop. Each try as the chat opens waits a few seconds
 * for the tab's connection, and says core can't be reached if none comes;
 * every one after it said so, or after a drop, waits for the next
 * connection as long as it takes, so a chat (or the list) is followed the
 * moment core is back, however long it was gone.
 */
const startRetryMs = [1000, 2000, 4000] as const;

/** Lets go of a watch; one whose connection is gone already is let go. */
const releaseQuietly = async (subscription: {
  release: () => Promise<void>;
}): Promise<void> => {
  try {
    await subscription.release();
  } catch {
    // The connection is gone, and core drops the watch with it.
  }
};

/** The pauses between tries to follow what is followed until sign-out: longer each time, then the longest. */
const untilSignedOutMs = [1000, 2000, 4000, 8000, 15_000] as const;

/**
 * `attempt` until it succeeds, waiting longer between tries: given up only
 * once the person's session ended (signed out) or following stopped.
 */
const retryingUntilSignedOut = async <T>(
  attempt: () => Promise<T>,
  stopped: AbortSignal
): Promise<T> => {
  for (let tries = 0; ; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      return await attempt();
    } catch (error) {
      if (
        stopped.aborted ||
        authErrors.codeOf(error) === "auth.unauthenticated"
      ) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- waiting longer between tries
    await wait(
      untilSignedOutMs[Math.min(tries, untilSignedOutMs.length - 1)] ?? 0
    );
  }
};

/**
 * The pauses before following again once a follow ended by itself (its
 * connection dropped, or core let go of it) or couldn't start: longer each
 * time it ends soon after it began, so no way a follow can end ever makes a
 * tight loop; back to the first once a follow lasted `steadyMs`. Each with full
 * jitter, so tabs that lost core together don't come back together.
 */
const followAgainMs = [0, 1000, 2000, 4000, 8000, 15_000] as const;

/** Waits out the pause before trying again, after `times` ends or failures in a row. */
export const pauseAfter = async (times: number): Promise<void> => {
  const pause = followAgainMs[Math.min(times, followAgainMs.length - 1)] ?? 0;
  await wait(Math.random() * pause);
};

/** How long a follow must have lasted for its next end to start the pauses over. */
const steadyMs = 30_000;

/** What a follow's hold is: how it is let go of, and why core let go of it. */
type Hold = Pick<SubscriptionApi, "release" | "endedBy"> & Disposable;

/** Why core let go of `hold`, if it says; null when it can't be asked. */
const endedBy = async (hold: Hold): Promise<"displaced" | null> => {
  try {
    return await hold.endedBy();
  } catch {
    return null;
  }
};

/** Calls `back` once, the next time the page comes back to the front. */
const onceVisible = (back: () => void): void => {
  const visible = (): void => {
    if (document.visibilityState === "visible") {
      document.removeEventListener("visibilitychange", visible);
      back();
    }
  };
  document.addEventListener("visibilitychange", visible);
};

/**
 * Follows what `watch` subscribes to over `core`, until stopped. `watch`
 * gets `ended`, which its callback calls once core lets go of it (the
 * callback's `Symbol.dispose`). Followed again whenever it ends by itself:
 * the connection it was on dropped, or core let go of it (its object
 * gone, or more follows than core keeps), after a pause that grows while
 * it keeps ending soon (`followAgainMs`). One core let go of because the
 * person follows the same thing in more places than core keeps
 * (`displaced`) is followed again only once the page comes back to the
 * front: following again at once would only push out the person's next
 * oldest, which would do the same. `onFailed` gets why it can't be
 * followed, and whether that is because core has no such thing for the
 * person (`agent.chat_not_found`): over for good when core refused it, and
 * tried on when core was out of reach or failing (`isTransient`), until it
 * is followed or stopped. Returns what stops it.
 */
export const follow = (
  core: CoreConnection,
  watch: (session: Session, ended: () => void) => Promise<Hold>,
  onFailed: (reason: string, gone: boolean) => void,
  {
    untilSignedOut = false,
    onDropped,
  }: {
    /**
     * Whether it is followed whatever fails, until the person's session
     * ends (the list of chats, which nothing reads again): every failure
     * tried again, ever less often, and a connection waited for as long
     * as it takes.
     */
    untilSignedOut?: boolean;
    /** It ended by itself: what the page has may be behind until it follows again. */
    onDropped?: () => void;
  } = {}
): (() => void) => {
  let closed = false;
  // Gives up waiting for a connection once following stops.
  const stopping = new AbortController();
  let release: (() => void) | undefined;
  /** Follows in a row that ended soon after they began. */
  let endedSoon = 0;
  /** Whether `onFailed` was told, and nothing was followed since: one try after each pause then. */
  let told = false;
  /** Follows again after a pause, longer each time in a row (`endedSoon`). */
  const startAgain = async (): Promise<void> => {
    await pauseAfter(endedSoon);
    if (!closed) {
      // oxlint-disable-next-line no-use-before-define -- each starts the other
      void start(true);
    }
  };
  const start = async (again: boolean): Promise<void> => {
    let current = true;
    /** The follow's hold, once it was made (none if it wasn't). */
    const held = Promise.withResolvers<Hold | null>();
    const startedAt = Date.now();
    let tries = 0;
    /**
     * The follow try `mine` made ended by itself: followed again, once, as
     * the header says. A try that failed ends as well, its callback let go
     * of, which counts for nothing: what comes after it is this start's.
     */
    const ended = async (mine: number): Promise<void> => {
      const hold = await held.promise;
      if (hold === null || mine !== tries || !current || closed) {
        return;
      }
      current = false;
      onDropped?.();
      endedSoon = Date.now() - startedAt >= steadyMs ? 0 : endedSoon + 1;
      if ((await endedBy(hold)) === "displaced") {
        onceVisible(() => {
          if (!closed) {
            void start(true);
          }
        });
        return;
      }
      await startAgain();
    };
    // Not marked safe twice: a follow is a subscription, and a dropped one
    // is followed again by this loop's own tries (`retrying`), after its
    // pause, from where the view got to, which a repeat would skip.
    const attempt = async () =>
      await core.withSession(
        async (session) => {
          tries += 1;
          const mine = tries;
          return await watch(session, () => {
            void ended(mine);
          });
        },
        again || untilSignedOut ? stopping.signal : undefined
      );
    try {
      const followed = untilSignedOut
        ? await retryingUntilSignedOut(attempt, stopping.signal)
        : await retrying(
            attempt,
            told ? [] : startRetryMs,
            // No connection came in its few seconds: say so, rather than
            // wait on, as a page does when core is out of reach. Stopped:
            // nothing more to try.
            (failure) =>
              !stopping.signal.aborted &&
              isTransient(failure) &&
              !(failure instanceof CoreTimeoutError)
          );
      told = false;
      held.resolve(followed);
      release = () => {
        current = false;
        void releaseQuietly(followed);
        followed[Symbol.dispose]();
      };
      if (closed) {
        release();
        return;
      }
      // The connection dropped: followed again on the next. Core answers
      // the follow with a stub.
      const stub: unknown = followed;
      if (stub instanceof RpcStub) {
        stub.onRpcBroken(() => {
          void ended(tries);
        });
      }
    } catch (error) {
      held.resolve(null);
      current = false;
      if (!closed) {
        onFailed(
          failureText(error),
          agentErrors.codeOf(error) === "agent.chat_not_found"
        );
        if (isTransient(error)) {
          told = true;
          endedSoon += 1;
          await startAgain();
        }
      }
    }
  };
  void start(false);
  return () => {
    closed = true;
    stopping.abort();
    release?.();
  };
};

/**
 * Follows `chatId` over `core`: `onUpdate` gets every update, `onFailed`
 * why it can't be followed (`follow`), and whether that is because core has
 * no such chat for the person (`gone`: deleted, or not theirs). Any other
 * refusal (too many pages following chats, say) leaves the chat theirs, and
 * only says why. After a drop it watches again after the last message the
 * page has. Returns what stops it.
 */
export const followChat = (
  core: CoreConnection,
  chatId: string,
  onUpdate: (update: ChatUpdate) => void,
  onFailed: (reason: string, gone: boolean) => void,
  /** The connection dropped: watched again, from the next update on. */
  onDropped?: () => void
): (() => void) => {
  let after: number | null = null;
  let stopped = false;
  const received = (update: ChatUpdate): void => {
    const last = update.messages.at(-1);
    if (last !== undefined) {
      after = last.id;
    }
    onUpdate(update);
  };
  const stop = follow(
    core,
    async (session, ended) =>
      await session.chats.watch(
        chatId,
        after,
        Object.assign(received, {
          [Symbol.dispose]: () => {
            // A watch can end after its first update and before core's
            // answer: no follow yet, and the page is behind all the same.
            if (!stopped) {
              onDropped?.();
            }
            ended();
          },
        })
      ),
    onFailed,
    onDropped === undefined ? {} : { onDropped }
  );
  return () => {
    stopped = true;
    stop();
  };
};
