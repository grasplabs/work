import { chatListPage } from "@grasp-os/shared/chat";
import type { ChatListOptions, ChatSummary } from "@grasp-os/shared/chat";
import { useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";

// A list of the person's chats read from core a page at a time
// (`chats.list`), not followed: the archived ones, those filed in a
// project, the chats to add to one. Read again from the start each time
// it is asked to (`reload`), as once something in it changed; the next
// page as the person scrolls to its end (`more`). The latest read only:
// one that comes late for an earlier read is dropped.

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

/** A list from its `first` page, past every read `asked` before it. */
const fromFirst = (
  first: readonly ChatSummary[] | undefined,
  asked: number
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

/** The person's chats as `options` names them, a page at a time. */
export interface ChatPages {
  chats?: ChatSummary[];
  more: boolean;
  loading: boolean;
  failure?: string;
  /** Reads the next page, once: none while one is read, or when there is no more. */
  readMore: () => void;
  /** Reads the list again from the start, keeping what it shows until it comes. */
  reload: () => void;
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
  const [read, setRead] = useState<Read>(() => fromFirst(first, 0));
  if (first !== undefined && first !== read.first) {
    setRead(fromFirst(first, read.asked + 1));
  }
  const readFrom = (after?: ChatSummary): void => {
    const asked = read.asked + 1;
    const kept = after === undefined ? [] : (read.chats ?? []);
    setRead({ ...read, asked, loading: true });
    void (async () => {
      const result = await pageOf(core, options, after);
      setRead((now) => {
        if (now.asked !== asked) {
          return now;
        }
        return "failure" in result
          ? { ...now, loading: false, failure: result.failure }
          : {
              ...(now.first === undefined ? {} : { first: now.first }),
              asked,
              chats: [...kept, ...result.page],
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
    reload: () => {
      readFrom();
    },
  };
};
