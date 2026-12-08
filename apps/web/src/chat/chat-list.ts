import { chatListPage, listOrder } from "@grasp-os/shared/chat";
import type {
  ChatListPlace,
  ChatListUpdate,
  ChatSummary,
} from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { deadline, timeoutMs, unlessAborted } from "../core.ts";
import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { follow } from "./follow-chat.ts";

// The person's list of chats as core pushes it (`chats.watchList`): one
// watch per tab, whoever shows it (the sidebar's recent chats, the chats
// window), started with the first to show it and stopped a moment after
// the last. Core sends the list's first page first, then each chat whose
// row changed (made, renamed, asked in, answered, read, here or on another
// device), however far down it is, and those that left the list. Older
// chats come a page at a time as the person scrolls (`more`), after the
// last chat the tab has: the tab holds every chat from the top down to
// that one (`edge`), so a pushed chat past it waits for its page, and one
// that moved above it, asked in meanwhile, never comes twice. Nothing
// polls, and nothing is read again. After a dropped connection the watch
// starts again, and its first page replaces what the tab had: a change
// missed further down is never shown stale.

/** The person's chats, as the tab follows them. */
export interface ChatList {
  /** Their chats in their list, in its order (`listOrder`). */
  chats: ChatSummary[];
  /** How many they archived. */
  archived: number;
  /**
   * Whether search covers all they said: not while what was said as their
   * storage held its most waits to be indexed.
   */
  searchComplete: boolean;
  /** Whether core sent the list yet. */
  loaded: boolean;
  /** Whether older chats come after the last of `chats`, a page at a time (`useMoreChats`). */
  more: boolean;
  /** Whether the next page is being read. */
  loadingMore: boolean;
  /**
   * The last chat of the pages read, while more come: the tab holds every
   * chat in the list down to it, and none after it.
   */
  edge?: ChatListPlace;
  /**
   * The chats core said left the list since it sent its first page
   * (deleted or archived, here or elsewhere), and haven't come back: so
   * a search's results, read before, can leave them out too.
   */
  gone: ReadonlySet<string>;
  /** Why following stopped, if it did: the list stays as it was. */
  failure?: string;
  /**
   * Why the next page couldn't be read, if it couldn't: never asked for
   * again by itself, only when the person tries again (more-chats.tsx).
   */
  moreFailure?: string;
}

const notLoaded: ChatList = {
  chats: [],
  archived: 0,
  searchComplete: true,
  loaded: false,
  more: false,
  loadingMore: false,
  gone: new Set(),
};

/** Where `chat` stands in the list. */
const placeOf = ({ lastAt, id }: ChatSummary): ChatListPlace => ({
  lastAt,
  id,
});

/** Whether the tab holds `chat`'s place in the list: up to its `edge`. */
const holds = (list: ChatList, chat: ChatSummary): boolean =>
  list.edge === undefined || listOrder(chat, list.edge) <= 0;

/**
 * `list`'s chats with `chats` in place of what it had of each, those past
 * its edge left out, and `removed` gone.
 */
const withChats = (
  list: ChatList,
  chats: readonly ChatSummary[],
  removed: readonly string[] = []
): ChatSummary[] => {
  const gone = new Set([...chats.map(({ id }) => id), ...removed]);
  return [
    ...list.chats.filter(({ id }) => !gone.has(id)),
    ...chats.filter((chat) => holds(list, chat)),
  ].toSorted(listOrder);
};

/** Where a page of `chats` leaves the list's edge: none once it is the last. */
const edgeAfter = (
  chats: readonly ChatSummary[]
): Pick<ChatList, "edge" | "more"> => {
  const last = chats.at(-1);
  return chats.length === chatListPage && last !== undefined
    ? { edge: placeOf(last), more: true }
    : { more: false };
};

/** `list` with `update` applied: its first page, or each change and removal. */
export const applyListUpdate = (
  list: ChatList,
  update: ChatListUpdate
): ChatList => {
  if (update.kind === "first") {
    return {
      chats: update.chats.toSorted(listOrder),
      archived: update.archived,
      searchComplete: update.searchComplete,
      loaded: true,
      loadingMore: false,
      gone: new Set(),
      ...edgeAfter(update.chats),
    };
  }
  const back = new Set(update.chats.map(({ id }) => id));
  return {
    ...list,
    chats: withChats(list, update.chats, update.removed),
    archived: update.archived,
    searchComplete: update.searchComplete,
    gone: new Set(
      [...list.gone, ...update.removed].filter((id) => !back.has(id))
    ),
  };
};

/**
 * `list` with its next `page` read (`ChatsApi.list` after its edge), then
 * each change core pushed since the page was asked for (`since`) once more
 * on top, so a page read before a change never shows it stale, and one a
 * change dropped past the edge then comes.
 */
export const applyPage = (
  list: ChatList,
  page: readonly ChatSummary[],
  since: readonly ChatListUpdate[]
): ChatList => {
  // Its edge the page's, none once it is the last; no failure, as it came.
  const read: ChatList = {
    chats: list.chats,
    archived: list.archived,
    searchComplete: list.searchComplete,
    loaded: list.loaded,
    loadingMore: false,
    gone: list.gone,
    ...(list.failure === undefined ? {} : { failure: list.failure }),
    ...edgeAfter(page),
  };
  const paged = {
    ...read,
    chats: withChats({ ...read, edge: undefined }, page),
  };
  let now = paged;
  for (const update of since) {
    now = applyListUpdate(now, update);
  }
  return now;
};

interface Watch {
  core: CoreConnection;
  list: ChatList;
  listeners: Set<() => void>;
  stop: () => void;
  /** Each first page counts up: a page asked for before the last is dropped. */
  started: number;
  /** What core pushed since the page being read was asked for. */
  since?: ChatListUpdate[];
  /** A try to follow it failed: tried again behind it, its first page not waited for. */
  failed: boolean;
}

/** The tab's one watch of the list, while anyone shows it. */
let watch: Watch | undefined;

const changed = (now: Watch, list: ChatList): void => {
  now.list = list;
  for (const listener of now.listeners) {
    listener();
  }
};

const start = (core: CoreConnection): Watch => {
  const started: Watch = {
    core,
    list: notLoaded,
    listeners: new Set(),
    started: 0,
    failed: false,
    stop: () => {
      // Replaced below, once following starts.
    },
  };
  started.stop = follow(
    core,
    async (session, ended) => {
      try {
        return await session.chats.watchList(
          Object.assign(
            (update: ChatListUpdate) => {
              if (update.kind === "first") {
                started.started += 1;
                delete started.since;
              } else {
                started.since?.push(update);
              }
              changed(started, applyListUpdate(started.list, update));
            },
            // Core let go of it: followed again (follow-chat.ts `follow`).
            { [Symbol.dispose]: ended }
          )
        );
      } catch (error) {
        started.failed = true;
        changed(started, started.list);
        throw error;
      }
    },
    // Only once the person's session ended: anything else is tried
    // again, as nothing reads the list otherwise.
    (failure) => {
      changed(started, { ...started.list, failure });
    },
    { untilSignedOut: true }
  );
  return started;
};

/**
 * Reads the list's next page after its edge, once: none while one is
 * being read, or when there is no more.
 */
const readMore = (followed: Watch): void => {
  const { edge, loadingMore } = followed.list;
  if (edge === undefined || loadingMore) {
    return;
  }
  const asked = followed.started;
  const since: ChatListUpdate[] = [];
  followed.since = since;
  const { moreFailure: _tried, ...trying } = followed.list;
  changed(followed, { ...trying, loadingMore: true });
  // Still this watch's, and no first page came since it was asked for.
  const current = () => watch === followed && followed.started === asked;
  void (async () => {
    try {
      const page = await followed.core.withSession(
        async (session) => await session.chats.list({ before: edge }),
        undefined,
        { repeatable: true }
      );
      if (current()) {
        delete followed.since;
        changed(followed, applyPage(followed.list, page, since));
      }
    } catch (error) {
      if (current()) {
        delete followed.since;
        changed(followed, {
          ...followed.list,
          loadingMore: false,
          moreFailure: failureText(error),
        });
      }
    }
  })();
};

/** The tab's watch of the list on `core`, started if it has none. */
const followedOn = (core: CoreConnection): Watch => {
  if (watch?.core !== core) {
    watch?.stop();
    watch = start(core);
  }
  return watch;
};

/** One subscribe function per connection, so React keeps its subscription. */
const subscribers = new WeakMap<
  CoreConnection,
  (listener: () => void) => () => void
>();

const subscriberFor = (
  core: CoreConnection
): ((listener: () => void) => () => void) => {
  let subscriber = subscribers.get(core);
  if (subscriber === undefined) {
    subscriber = (listener) => {
      const followed = followedOn(core);
      followed.listeners.add(listener);
      return () => {
        followed.listeners.delete(listener);
        // Stopped once nobody showed it for as long as a read of core may
        // take, so whoever shows it next keeps it: the window after the
        // sidebar, React subscribing again, and the frame whose loader
        // waited for its first page (`chatListFollowed`), which shows once
        // the page's own reads are in too.
        setTimeout(() => {
          if (followed.listeners.size === 0 && watch === followed) {
            followed.stop();
            watch = undefined;
          }
        }, timeoutMs);
      };
    };
    subscribers.set(core, subscriber);
  }
  return subscriber;
};

/** Whether whoever waits for the list's first page waits no more. */
const answered = (followed: Watch): boolean =>
  followed.list.loaded ||
  followed.list.failure !== undefined ||
  followed.failed;

/**
 * Follows the person's list on `core` and waits for its first page, or
 * for a try to follow it to fail: before the frame first shows (frame/
 * frame-entered.ts), so its recent chats are there from its first paint.
 * At once while it is followed; not longer than a read of core may take:
 * past that, or once a try failed, the list shows as it comes.
 */
export const chatListFollowed = async (core: CoreConnection): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<true>();
  const unsubscribe = subscriberFor(core)(() => {
    if (watch?.core === core && answered(watch)) {
      resolve(true);
    }
  });
  try {
    if (!answered(followedOn(core))) {
      await unlessAborted(promise, deadline());
    }
  } catch {
    // Core didn't send it in time: the sidebar shows it once it does.
  } finally {
    unsubscribe();
  }
};

/** The person's chats, as core pushes them. */
export const useChatList = (): ChatList => {
  const core = useCore();
  return useSyncExternalStore(subscriberFor(core), () =>
    watch?.core === core ? watch.list : notLoaded
  );
};

/** Reads the next page of the person's list, as they scroll to its end (`ChatList.more`). */
export const useMoreChats = (): (() => void) => {
  const core = useCore();
  return () => {
    if (watch?.core === core) {
      readMore(watch);
    }
  };
};
