import { chatListPage, listOrder } from "@grasp-os/shared/chat";
import type { ChatListOptions, ChatSummary } from "@grasp-os/shared/chat";
import { useEffect, useEffectEvent, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import type { MoreChatsState } from "./more-chats.tsx";

// A list of the person's chats read from core a page at a time
// (`chats.list`), not followed: the archived ones, those filed in a
// project, the chats to add to one. Read again from the start each time
// it is asked to (`reload`), as once something in it changed; the next
// page as the person scrolls to its end (`readMore`). A new first page the
// page reads itself (a route's loader, read again after a change) is read
// on from, through as far as the person had read, so they keep their
// place and nothing that moved into what they had read is missed; past a
// few pages read, from that first page alone. A read that failed is tried
// again as it was asked (`retry`): from the start, or the next page. The
// latest read only: one that comes late for an earlier read is dropped.

/** Most chats read again after a new first page to keep the person's place; past it, the first page alone. */
const keptPlaceMost = chatListPage * 4;

interface Read {
  /** The chats read, in the list's order; none before the first page. */
  chats?: ChatSummary[];
  /** Whether more come after the last of them. */
  more: boolean;
  /** Whether a page is being read. */
  loading: boolean;
  failure?: string;
  /** What the read that failed was: from the start, or the next page. */
  failedFrom?: "start" | "more";
  /** Counts each read up, so one that comes late is dropped. */
  asked: number;
  /** The first page given, which a new one is read on from. */
  first?: readonly ChatSummary[];
  /**
   * After a new first page, the read on from it (`kept`) through the last
   * chat the person had read, as read `asked` (`useChatPages`).
   */
  refill?: {
    kept: readonly ChatSummary[];
    through: ChatSummary;
    asked: number;
  };
}

/** What a read of pages gave: the chats and whether more come, or why it couldn't be read. */
type PagesRead = Awaited<ReturnType<typeof pagesAfter>>;

/** A list from its `first` page, past every read `asked` before it. */
const fromFirst = (
  first: readonly ChatSummary[] | undefined,
  asked = 0
): Read => ({
  ...(first === undefined ? {} : { chats: [...first], first }),
  more: first?.length === chatListPage,
  loading: false,
  asked,
});

/** The page of the person's chats `options` names after `after`, or why it couldn't be read. */
const pageOf = async (
  core: CoreConnection,
  options: Omit<ChatListOptions, "before">,
  after: ChatSummary | undefined
): Promise<{ page: ChatSummary[] } | { failure: string }> => {
  try {
    return {
      page: await core.withSession(
        async (session) =>
          await session.chats.list({
            ...options,
            ...(after === undefined
              ? {}
              : { before: { lastAt: after.lastAt, id: after.id } }),
          }),
        undefined,
        { repeatable: true }
      ),
    };
  } catch (error) {
    return { failure: failureText(error) };
  }
};

/**
 * `kept` with the pages after it read on: one, or as many as it takes to
 * reach `through`'s place in the list; or why one couldn't be read.
 */
const pagesAfter = async (
  core: CoreConnection,
  options: Omit<ChatListOptions, "before">,
  kept: readonly ChatSummary[],
  through?: ChatSummary
): Promise<{ chats: ChatSummary[]; more: boolean } | { failure: string }> => {
  const chats = [...kept];
  const ids = new Set(chats.map(({ id }) => id));
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const result = await pageOf(core, options, chats.at(-1));
    if ("failure" in result) {
      return result;
    }
    for (const chat of result.page) {
      if (!ids.has(chat.id)) {
        ids.add(chat.id);
        chats.push(chat);
      }
    }
    const more = result.page.length === chatListPage;
    const last = chats.at(-1);
    const reached =
      through === undefined ||
      last === undefined ||
      listOrder(last, through) >= 0;
    if (!more || reached) {
      return { chats, more };
    }
  }
};

/** The person's chats as `options` names them, a page at a time. */
export interface ChatPages {
  chats?: ChatSummary[];
  more: boolean;
  loading: boolean;
  failure?: string;
  /** Reads the next page, once: none while one is read, or when there is no more. */
  readMore: () => void;
  /**
   * Reads the list again from the start, keeping what it shows until it
   * comes; from nothing, `fresh`.
   */
  reload: (fresh?: boolean) => void;
  /** Tries the read that failed again, as it was asked. */
  retry: () => void;
  /** Takes chat `id` out of what it shows, as one taken out of the list. */
  drop: (id: string) => void;
}

/**
 * The person's chats as `options` names them (`ChatsApi.list`), a page at
 * a time; from `first` when the page has its first page already, and on
 * from a new one each time it gives one.
 */
export const useChatPages = (
  options: Omit<ChatListOptions, "before">,
  first?: readonly ChatSummary[]
): ChatPages => {
  const core = useCore();
  const [read, setRead] = useState<Read>(() => fromFirst(first));
  /**
   * Reads on from `kept` (from the start when it is empty), through
   * `through` when given, into the read asked as `asked`, and keeps what
   * came, or why it couldn't (`from`).
   */
  /** Keeps what read `asked` gave (`from` the start or the next page), unless a later read was asked. */
  const keep = (
    asked: number,
    from: "start" | "more",
    result: PagesRead
  ): void => {
    setRead((now) => {
      if (now.asked !== asked) {
        return now;
      }
      if ("failure" in result) {
        const { refill: _refill, ...rest } = now;
        return {
          ...rest,
          loading: false,
          failure: result.failure,
          failedFrom: from,
        };
      }
      return {
        ...(now.first === undefined ? {} : { first: now.first }),
        asked,
        chats: result.chats,
        more: result.more,
        loading: false,
      };
    });
  };
  /** Reads on from `kept` (from the start when it is empty) into read `asked`. */
  const readInto = async (
    asked: number,
    kept: readonly ChatSummary[],
    from: "start" | "more"
  ): Promise<void> => {
    keep(asked, from, await pagesAfter(core, options, kept));
  };
  /** Reads on from `kept`, what the list shows kept until it comes unless `fresh`. */
  const readOn = (
    kept: readonly ChatSummary[],
    from: "start" | "more",
    fresh = false
  ): void => {
    const asked = read.asked + 1;
    const {
      chats: shown,
      failure: _failure,
      failedFrom: _from,
      refill: _refill,
      ...rest
    } = read;
    setRead({
      ...rest,
      ...(fresh || shown === undefined ? {} : { chats: shown }),
      asked,
      loading: true,
    });
    void readInto(asked, kept, from);
  };
  // A new first page: read on from it through the last chat the person
  // had read (below), or from it alone when they had read only it, or more
  // than `keptPlaceMost`.
  if (first !== undefined && first !== read.first) {
    const loaded = read.chats ?? [];
    const last = loaded.at(-1);
    const { failure: _failure, failedFrom: _from, ...rest } = read;
    setRead(
      first.length < chatListPage ||
        loaded.length <= chatListPage ||
        loaded.length > keptPlaceMost ||
        last === undefined
        ? fromFirst(first, read.asked + 1)
        : {
            ...rest,
            first,
            refill: { kept: first, through: last, asked: read.asked + 1 },
            asked: read.asked + 1,
            loading: true,
          }
    );
  }
  const readThrough = useEffectEvent(
    async (kept: readonly ChatSummary[], through: ChatSummary) =>
      await pagesAfter(core, options, kept, through)
  );
  const settle = useEffectEvent(keep);
  // Each read on through, once, as it was asked.
  const { refill } = read;
  useEffect(() => {
    if (refill !== undefined) {
      void (async () => {
        settle(
          refill.asked,
          "start",
          await readThrough(refill.kept, refill.through)
        );
      })();
    }
  }, [refill]);
  const readMore = (): void => {
    const shown = read.chats ?? [];
    if (read.more && !read.loading && shown.length > 0) {
      readOn(shown, "more");
    }
  };
  const reload = (fresh = false): void => {
    readOn([], "start", fresh);
  };
  return {
    ...(read.chats === undefined ? {} : { chats: read.chats }),
    more: read.more,
    loading: read.loading,
    ...(read.failure === undefined ? {} : { failure: read.failure }),
    readMore,
    reload,
    retry: () => {
      if (read.failedFrom === "more") {
        readMore();
      } else {
        reload();
      }
    },
    drop: (id) => {
      setRead((now) =>
        now.chats === undefined
          ? now
          : { ...now, chats: now.chats.filter((chat) => chat.id !== id) }
      );
    },
  };
};

/**
 * How the last row of `pages` stands (more-chats.tsx): once a read
 * failed, there to try it again as it was asked, even with every chat
 * read before.
 */
export const moreOf = (pages: ChatPages): MoreChatsState => ({
  more:
    (pages.more || pages.failure !== undefined) && pages.chats !== undefined,
  loading: pages.loading,
  failed: pages.failure !== undefined,
  readMore: pages.failure === undefined ? pages.readMore : pages.retry,
});
