import { chatListPage } from "@grasp-os/shared/chat";
import type { ChatListOptions, ChatSummary } from "@grasp-os/shared/chat";
import { useRef, useState } from "react";

import type { CoreConnection } from "../../core/core-connection.ts";
import { useCore } from "../../core/use-core.ts";
import { failureText } from "../../errors/error-words.ts";
import type { MoreChatsState } from "./more-chats.tsx";

// A list of the person's chats read from core a page at a time
// (`chats.list`), not followed: the archived ones. Read again from the
// start each time it is asked to (`reload`), as once something in it
// changed; the next page as the person scrolls to its end (`readMore`). A
// read that failed is tried again as it was asked (`retry`): from the
// start, or the next page. The latest read only: one that comes late for
// an earlier read is dropped.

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
}

/** What a read of a page gave: the chats and whether more come, or why it couldn't be read. */
type PagesRead = Awaited<ReturnType<typeof pageAfter>>;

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

/** `kept` with the page after it read on, or why it couldn't be read. */
const pageAfter = async (
  core: CoreConnection,
  options: Omit<ChatListOptions, "before">,
  kept: readonly ChatSummary[]
): Promise<{ chats: ChatSummary[]; more: boolean } | { failure: string }> => {
  const result = await pageOf(core, options, kept.at(-1));
  if ("failure" in result) {
    return result;
  }
  const ids = new Set(kept.map(({ id }) => id));
  return {
    chats: [...kept, ...result.page.filter(({ id }) => !ids.has(id))],
    more: result.page.length === chatListPage,
  };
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
  /** Tries the read that failed again, as it was asked. */
  retry: () => void;
}

/** The person's chats as `options` names them (`ChatsApi.list`), a page at a time. */
export const useChatPages = (
  options: Omit<ChatListOptions, "before">
): ChatPages => {
  const core = useCore();
  const [read, setRead] = useState<Read>({
    more: false,
    loading: false,
    asked: 0,
  });
  // The last read asked for: counted here, as one may be asked for by a
  // render that another has replaced since.
  const latest = useRef(0);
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
        return {
          ...now,
          loading: false,
          failure: result.failure,
          failedFrom: from,
        };
      }
      return {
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
    keep(asked, from, await pageAfter(core, options, kept));
  };
  /** Reads on from `kept`, what the list shows kept until it comes. */
  const readOn = (
    kept: readonly ChatSummary[],
    from: "start" | "more"
  ): void => {
    latest.current += 1;
    const asked = latest.current;
    setRead(({ failure: _failure, failedFrom: _from, ...now }) => ({
      ...now,
      asked,
      loading: true,
    }));
    void readInto(asked, kept, from);
  };
  const readMore = (): void => {
    const shown = read.chats ?? [];
    if (read.more && !read.loading && shown.length > 0) {
      readOn(shown, "more");
    }
  };
  const reload = (): void => {
    readOn([], "start");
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
