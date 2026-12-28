import { agentErrors } from "@grasp-os/shared/agent";
import { chatListPage, listOrder } from "@grasp-os/shared/chat";
import type {
  ChatListPlace,
  ChatListUpdate,
  ChatSummary,
} from "@grasp-os/shared/chat";
import { useEffect, useSyncExternalStore } from "react";

import type { CoreConnection } from "../../core/core-connection.ts";
import { deadline, isTransient, unlessAborted } from "../../core/core.ts";
import { useCore } from "../../core/use-core.ts";
import { failureText } from "../../errors/error-words.ts";
import { tellEach } from "../../listeners.ts";
import { follow, pauseAfter } from "../follow-chat.ts";

// The person's list of chats as core pushes it (`chats.watchList`): one
// watch per tab, whoever shows it (the sidebar's recent chats, the chats
// window), started with the frame's first read or the first to show it,
// and kept while the person is signed in (`watch`). Core sends the list's first page first, then each chat whose
// row changed (made, renamed, asked in, answered, read, here or on another
// device), however far down it is, and those that left the list. Older
// chats come a page at a time as the person scrolls (`more`), after the
// last chat the tab has: the tab holds every chat from the top down to
// that one (`edge`), so a pushed chat past it waits for its page, and one
// that moved above it, asked in meanwhile, never comes twice. Nothing
// polls, and nothing is read again. A pinned chat further down is read on
// its own (`usePastChats`). After a dropped connection the watch
// starts again, and its first page replaces the pages the tab had; what
// it had of chats further down stays, and the pinned ones are read again.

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
   * Chats after the last of `chats`, by ID, as core last said: each it
   * pushed, and those the sidebar shows all the same (pinned), read on
   * their own (`usePastChats`).
   */
  past: ReadonlyMap<string, ChatSummary>;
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
  past: new Map(),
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

/**
 * `list`'s chats past its edge, with `chats` in place of what it had of
 * each: without `removed`, and without those `held` in the list itself now.
 */
const pastWith = (
  list: ChatList,
  held: readonly ChatSummary[],
  chats: readonly ChatSummary[] = [],
  removed: readonly string[] = []
): ChatList["past"] => {
  const past = new Map(list.past);
  for (const chat of chats) {
    past.set(chat.id, chat);
  }
  for (const id of [...held.map((chat) => chat.id), ...removed]) {
    past.delete(id);
  }
  return past;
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
    const page = edgeAfter(update.chats);
    // What the tab had further down stays, as it last was.
    const further = list.chats.filter(
      (chat) => page.edge !== undefined && listOrder(chat, page.edge) > 0
    );
    return {
      chats: update.chats.toSorted(listOrder),
      archived: update.archived,
      searchComplete: update.searchComplete,
      loaded: true,
      loadingMore: false,
      past: pastWith(list, update.chats, further),
      gone: new Set(),
      ...page,
    };
  }
  const back = new Set(update.chats.map(({ id }) => id));
  const chats = withChats(list, update.chats, update.removed);
  return {
    ...list,
    chats,
    past: pastWith(list, chats, update.chats, update.removed),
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
    past: list.past,
    gone: list.gone,
    ...(list.failure === undefined ? {} : { failure: list.failure }),
    ...edgeAfter(page),
  };
  const chats = withChats({ ...read, edge: undefined }, page);
  const paged = { ...read, chats, past: pastWith(read, chats) };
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
  /** First pages and removals invalidate reads backed by any chat. */
  removals: number;
  /** Each first page counts up: a page asked for before the last is dropped. */
  started: number;
  /** What core pushed since the page being read was asked for. */
  since?: ChatListUpdate[];
  /**
   * The chats whose word is core's own since the last first page, by ID:
   * being read (`readPast`), or read or pushed. What changed of any other
   * during a drop was never pushed: it is read again.
   */
  asked: Map<string, "reading" | "known">;
  /** A try to follow it failed: tried again, its first page not waited for. */
  failed: boolean;
  /** Its first page came, or a try to follow it failed. */
  answered: PromiseWithResolvers<true>;
}

/**
 * The tab's one watch of the list, from when the frame is first entered
 * (`chatListFollowed`) or the list first shown, for as long as the person
 * is signed in on the connection (`follow`'s `untilSignedOut`): on a page
 * without the frame it is one quiet subscription. Let go of sooner only
 * when it fails or drops while nobody shows it, so it is never tried
 * again for nobody.
 */
let watch: Watch | undefined;

/** Whether whoever waits for the list's first page waits no more. */
const isAnswered = (followed: Watch): boolean =>
  followed.list.loaded ||
  followed.list.failure !== undefined ||
  followed.failed;

const changed = (now: Watch, list: ChatList): void => {
  now.list = list;
  if (isAnswered(now)) {
    now.answered.resolve(true);
  }
  tellEach(now.listeners);
};

/**
 * Lets go of `followed` while nobody shows it; whoever waits for its first
 * page waits no more, and the frame, once it shows, follows the list again.
 */
const letGoIfUnseen = (followed: Watch): void => {
  if (followed.listeners.size === 0) {
    followed.stop();
    if (watch === followed) {
      watch = undefined;
    }
    followed.answered.resolve(true);
  }
};

const start = (core: CoreConnection): Watch => {
  const started: Watch = {
    core,
    list: notLoaded,
    listeners: new Set(),
    started: 0,
    removals: 0,
    asked: new Map(),
    failed: false,
    answered: Promise.withResolvers(),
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
              if (update.kind === "first" || update.removed.length > 0) {
                started.removals += 1;
              }
              if (update.kind === "first") {
                started.started += 1;
                started.asked = new Map();
                delete started.since;
              } else {
                started.since?.push(update);
                for (const id of [
                  ...update.chats.map((chat) => chat.id),
                  ...update.removed,
                ]) {
                  started.asked.set(id, "known");
                }
              }
              changed(started, applyListUpdate(started.list, update));
            },
            // Core let go of it: followed again (chat/follow-chat.ts `follow`).
            { [Symbol.dispose]: ended }
          )
        );
      } catch (error) {
        started.failed = true;
        changed(started, started.list);
        letGoIfUnseen(started);
        throw error;
      }
    },
    // Only once the person's session ended: anything else is tried
    // again, while anyone shows the list.
    (failure) => {
      changed(started, { ...started.list, failure });
    },
    {
      untilSignedOut: true,
      onDropped: () => {
        letGoIfUnseen(started);
      },
    }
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

/**
 * Reads chat `id`, which the list holds no page of, into its `past`; one
 * core has no more, or that was archived, has left the list (`gone`).
 * While core can't be reached it is tried again, and shows as it was. What
 * core pushed of it meanwhile is newer, and stays.
 */
const readPast = async (followed: Watch, id: string): Promise<void> => {
  const { asked } = followed;
  asked.set(id, "reading");
  // Still this watch's, no first page came since, and core pushed nothing of it.
  const current = () =>
    watch === followed &&
    followed.asked === asked &&
    asked.get(id) === "reading";
  for (let failed = 1; current(); failed += 1) {
    let chat: ChatSummary | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      chat = await followed.core.withSession(
        async (session) => await session.chats.summary(id),
        undefined,
        { repeatable: true }
      );
    } catch (error) {
      if (isTransient(error)) {
        // oxlint-disable-next-line no-await-in-loop -- one try after another
        await pauseAfter(failed);
        continue;
      }
      if (agentErrors.codeOf(error) !== "agent.chat_not_found") {
        return;
      }
    }
    if (!current()) {
      return;
    }
    asked.set(id, "known");
    const { list } = followed;
    if (chat === undefined || chat.archived) {
      changed(followed, {
        ...list,
        past: pastWith(list, [], [], [id]),
        gone: new Set([...list.gone, id]),
      });
    } else if (!list.chats.some((each) => each.id === id)) {
      changed(followed, { ...list, past: pastWith(list, [], [chat]) });
    }
    return;
  }
};

/** The tab's watch of the list on `core`, started if it has none. */
const followedOn = (core: CoreConnection): Watch => {
  if (watch?.core !== core) {
    watch?.stop();
    watch = start(core);
  }
  return watch;
};

/**
 * Follows the person's list on `core` and waits for its first page, or
 * for a try to follow it to fail: before the frame first shows (frame/
 * frame-entered.ts), so its recent chats are there from its first paint.
 * At once while it is followed; not longer than a read of core may take.
 */
export const chatListFollowed = async (core: CoreConnection): Promise<void> => {
  const followed = followedOn(core);
  if (isAnswered(followed)) {
    return;
  }
  try {
    await unlessAborted(followed.answered.promise, deadline());
  } catch {
    // Core didn't send it in time: the sidebar shows it once it does.
  }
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
      };
    };
    subscribers.set(core, subscriber);
  }
  return subscriber;
};

/** The person's chats, as core pushes them. */
export const useChatList = (): ChatList => {
  const core = useCore();
  return useSyncExternalStore(subscriberFor(core), () =>
    watch?.core === core ? watch.list : notLoaded
  );
};

/** Chat `chatId` as core last said it on the watch's connection, if it did. */
const listedIn = (
  { list, asked }: Watch,
  chatId: string
): ChatSummary | undefined =>
  list.chats.find(({ id }) => id === chatId) ??
  (asked.get(chatId) === "known" ? list.past.get(chatId) : undefined);

/**
 * Chat `chatId` as core last said it on this connection, however far down
 * the list it is. One past its pages since before a drop may have changed
 * meanwhile, so it doesn't count until core says it again.
 */
export const useListedChat = (
  chatId: string | undefined
): ChatSummary | undefined => {
  const core = useCore();
  return useSyncExternalStore(subscriberFor(core), () =>
    watch?.core === core && chatId !== undefined
      ? listedIn(watch, chatId)
      : undefined
  );
};

/**
 * The chats among `ids` the list has no page of yet, in its order, each
 * once core has said what it is: read as they are first asked for, and
 * again after a drop. One no longer asked for isn't tried any more.
 */
export const usePastChats = (ids: readonly string[]): ChatSummary[] => {
  const core = useCore();
  const { chats, loaded, past, gone } = useChatList();
  const listed = new Set(chats.map(({ id }) => id));
  const beyond = loaded
    ? ids.filter((id) => !listed.has(id) && !gone.has(id))
    : [];
  useEffect(() => {
    if (watch?.core !== core) {
      return;
    }
    for (const [id, state] of watch.asked) {
      if (state === "reading" && !beyond.includes(id)) {
        watch.asked.delete(id);
      }
    }
    for (const id of beyond) {
      if (!watch.asked.has(id)) {
        void readPast(watch, id);
      }
    }
  });
  return beyond.flatMap((id) => past.get(id) ?? []).toSorted(listOrder);
};

/** Invalidates chat-derived reads on a removal or a fresh list after a drop. */
export const useChatRemovalRevision = (): number => {
  const core = useCore();
  return useSyncExternalStore(subscriberFor(core), () =>
    watch?.core === core ? watch.removals : 0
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
