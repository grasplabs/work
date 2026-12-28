import type { ChatSearchHit } from "@grasp-os/shared/chat";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useCore } from "../../core/use-core.ts";
import { failureText } from "../../errors/error-words.ts";
import { useChatList } from "./chat-list.ts";

// Searching the person's chats by their titles and what was said in them
// (`chats.search`), as they type, in the chats window. A search asked
// while it didn't cover all that was said is asked again once it does, as
// the person's list says (`ChatListUpdate.searchComplete`), so what it
// found is never left short.

/** How long typing rests before core is asked what was said. */
const searchRestMs = 200;

/** What core found for a search: the query it was asked, and the chats. */
export interface Found {
  query: string;
  hits: ChatSearchHit[];
}

/**
 * Asks core what was said, once typing rests: the latest search only, so an answer that comes late for an
 * earlier one is dropped; and the latest again once search covers all
 * that was said.
 */
export const useSaidSearch = () => {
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
        async (session) => await session.chats.search(query),
        undefined,
        { repeatable: true }
      );
      if (latest.current === query) {
        setFound({ query, hits });
        // Asked again by itself, after one that failed.
        setFailure(undefined);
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
