import type { ChatSearchHit, ChatSearchOptions } from "@grasp-os/shared/chat";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { useChatList } from "./chat-list.ts";

// Searching the person's chats by their titles and what was said in them
// (`chats.search`), as they type: the chats window's search, and the
// picker that adds one of their chats to a project. A search asked while
// it didn't cover all that was said is asked again once it does, as the
// person's list says (`ChatListUpdate.searchComplete`), so what it found
// is never left short.

/** How long typing rests before core is asked what was said. */
const searchRestMs = 200;

/** What core found for a search: the query it was asked, and the chats. */
export interface Found {
  query: string;
  hits: ChatSearchHit[];
}

/**
 * Asks core what was said, once typing rests, among the chats `options`
 * names: the latest search only, so an answer that comes late for an
 * earlier one is dropped; and the latest again once search covers all
 * that was said.
 */
export const useSaidSearch = (options?: ChatSearchOptions) => {
  const core = useCore();
  const [found, setFound] = useState<Found>();
  const [failure, setFailure] = useState<string>();
  const timer = useRef(0);
  const latest = useRef("");
  const { searchComplete } = useChatList();
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    []
  );
  /** Asks core for `query`, keeping its answer while it is still the latest. */
  const ask = async (query: string): Promise<void> => {
    try {
      const hits = await core.withSession(
        async (session) => await session.chats.search(query, options),
        undefined,
        { repeatable: true }
      );
      if (latest.current === query) {
        setFound({ query, hits });
      }
    } catch (error) {
      if (latest.current === query) {
        setFailure(failureText(error));
      }
    }
  };
  const search = (text: string): void => {
    const query = text.trim();
    latest.current = query;
    window.clearTimeout(timer.current);
    setFailure(undefined);
    if (query === "") {
      return;
    }
    timer.current = window.setTimeout(() => {
      void ask(query);
    }, searchRestMs);
  };
  const askAgain = useEffectEvent(() => {
    if (latest.current !== "") {
      void ask(latest.current);
    }
  });
  // Covering all that was said again: the latest search, asked again.
  useEffect(() => {
    if (searchComplete) {
      askAgain();
    }
  }, [searchComplete]);
  return { found, failure, search };
};
