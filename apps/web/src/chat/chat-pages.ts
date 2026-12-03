import { chatListPage, listOrder } from "@grasp-os/shared/chat";
import type { ChatListOptions, ChatSummary } from "@grasp-os/shared/chat";
import { useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import type { MoreChatsState } from "./more-chats.tsx";

// A list of the person's chats read from core a page at a time
// (`chats.list`), not followed: the archived ones, those filed in a
// project, the chats to add to one. Read again from the start each time
// it is asked to (`reload`), as once something in it changed; the next
// page as the person scrolls to its end (`readMore`). A first page the
// page reads itself (a route's loader) takes the place of the list's
// first, the pages read after it kept, so the person keeps their place.
// The latest read only: one that comes late for an earlier read is
// dropped.

interface Read {
  /** The chats read, in the list's order; none before the first page. */
  chats?: ChatSummary[];
  /** Whether more come after the last of them. */
  more: boolean;
  /** Whether a page is being read. */
  loading: boolean;
  failure?: string;
  /** Counts each read up, so one that comes late is dropped. */
  asked: number;
  /** The first page given, which a new one replaces everything with. */
  first?: readonly ChatSummary[];
}

/** A list from its `first` page. */
const fromFirst = (first: readonly ChatSummary[] | undefined): Read => ({
  ...(first === undefined ? {} : { chats: [...first], first }),
  more: first?.length === chatListPage,
  loading: false,
  asked: 0,
});

/**
 * `read` with a new `first` page in place of its first: the chats read
 * after it that come after its last kept, past every read asked before.
 */
const withFirst = (read: Read, first: readonly ChatSummary[]): Read => {
  const last = first.at(-1);
  const ids = new Set(first.map(({ id }) => id));
  const after =
    first.length === chatListPage && last !== undefined
      ? (read.chats ?? []).filter(
          (chat) => listOrder(chat, last) > 0 && !ids.has(chat.id)
        )
      : [];
  return {
    first,
    chats: [...first, ...after],
    more: after.length > 0 ? read.more : first.length === chatListPage,
    loading: false,
    asked: read.asked + 1,
  };
};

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
  /** Takes chat `id` out of what it shows, as one taken out of the list. */
  drop: (id: string) => void;
}

/**
 * The person's chats as `options` names them (`ChatsApi.list`), a page at
 * a time; from `first` when the page has its first page already, and
 * from a new one each time it gives one.
 */
export const useChatPages = (
  options: Omit<ChatListOptions, "before">,
  first?: readonly ChatSummary[]
): ChatPages => {
  const core = useCore();
  const [read, setRead] = useState<Read>(() => fromFirst(first));
  if (first !== undefined && first !== read.first) {
    setRead(withFirst(read, first));
  }
  const readFrom = (after?: ChatSummary, fresh = false): void => {
    const asked = read.asked + 1;
    const { chats: shown, ...rest } = read;
    setRead({
      ...rest,
      ...(fresh || shown === undefined ? {} : { chats: shown }),
      asked,
      loading: true,
    });
    void (async () => {
      const result = await pageOf(core, options, after);
      setRead((now) => {
        if (now.asked !== asked) {
          return now;
        }
        if ("failure" in result) {
          return { ...now, loading: false, failure: result.failure };
        }
        const kept = after === undefined ? [] : (now.chats ?? []);
        const ids = new Set(kept.map(({ id }) => id));
        return {
          ...(now.first === undefined ? {} : { first: now.first }),
          asked,
          chats: [...kept, ...result.page.filter(({ id }) => !ids.has(id))],
          more: result.page.length === chatListPage,
          loading: false,
        };
      });
    })();
  };
  return {
    ...(read.chats === undefined ? {} : { chats: read.chats }),
    more: read.more,
    loading: read.loading,
    ...(read.failure === undefined ? {} : { failure: read.failure }),
    readMore: () => {
      const last = read.chats?.at(-1);
      if (read.more && !read.loading && last !== undefined) {
        readFrom(last);
      }
    },
    reload: (fresh = false) => {
      readFrom(undefined, fresh);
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

/** How the last row of `pages` stands (more-chats.tsx). */
export const moreOf = (pages: ChatPages): MoreChatsState => ({
  more: pages.more && pages.chats !== undefined,
  loading: pages.loading,
  failed: pages.failure !== undefined,
  readMore: pages.readMore,
});
