import type { ChatSummary } from "@grasp-os/shared/chat";
import { useEffect, useState } from "react";

import { connectionNames } from "../connections/integrations.ts";
import type { CoreConnection } from "../core-connection.ts";
import { withTimeout } from "../core.ts";
import type { Session } from "../core.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { useChatList } from "./chat-list.ts";
import type { SourceName } from "./sources.tsx";

// What Grasp's one chat names beside its conversation (global-chat.tsx):
// the open chat's summary, for its title and its menu, and where answers
// came from, for its sources.

/** Where answers came from, by ID. */
export interface ChatNames {
  /** The connections' names, by ID, for provenance. */
  sourceNames: ReadonlyMap<string, SourceName>;
}

/**
 * How long the names wait on the catalog, well inside the read's own few
 * seconds (`timeoutMs`): an uncached catalog can take longer, and the
 * connection list names every source without it.
 */
export const catalogWaitMs = 2000;

/** The catalog's entries, or none where core refused them or was slow to. */
const catalogEntries = async (session: Session) => {
  try {
    const { entries } = await withTimeout(
      session.connections.catalog(),
      catalogWaitMs
    );
    return entries;
  } catch {
    return [];
  }
};

/**
 * The names of the connections the person can see, by ID, as the
 * Connectors page names them: a list refused only leaves those IDs
 * unnamed, a catalog refused or slow names each by what the list says
 * alone.
 */
const readSourceNames = async (
  session: Session
): Promise<ReadonlyMap<string, SourceName>> => {
  const names = new Map<string, SourceName>();
  try {
    const [listed, entries] = await Promise.all([
      session.connections.list(),
      catalogEntries(session),
    ]);
    const named = connectionNames(entries, listed);
    for (const { id, provider } of listed) {
      const name = named.get(id);
      if (name !== undefined) {
        const logo = entries.find((entry) => entry.id === provider)?.logo;
        names.set(id, { name, provider, logo: logo ?? null });
      }
    }
  } catch {
    // Refused: the IDs stay unnamed.
  }
  return names;
};

/** The chat's names, as core says them (a frame read, `useFrameRead`). */
export const readChatNames = async (
  core: CoreConnection
): Promise<Loaded<ChatNames>> =>
  await loadFromCore(core, async (session) => ({
    sourceNames: await readSourceNames(session),
  }));

/** What shows an open chat's name, told of each rename (`retitle`). */
const named = new Set<(chatId: string, title: string) => void>();

/** Shows the new name the person gave chat `chatId`, wherever in the tab they gave it, at its head. */
export const retitle = (chatId: string, title: string): void => {
  for (const rename of named) {
    rename(chatId, title);
  }
};

/**
 * The open chat's summary, read as it opens and again once a turn ends
 * (its agent may have named it); none before, or where core can't say. Its
 * name is the last given since: here (`retitle`), or anywhere, as core
 * pushes it to the person's list.
 */
export const useChatSummary = (
  chatId: string | undefined,
  running: boolean
): ChatSummary | undefined => {
  const core = useCore();
  const { chats, past } = useChatList();
  const listed =
    chatId === undefined
      ? undefined
      : (past.get(chatId) ?? chats.find(({ id }) => id === chatId))?.title;
  const [read, setRead] = useState<ChatSummary>();
  useEffect(() => {
    // Only while that chat is the one read: a rename answered after the
    // person moved to another chat never names that one.
    const rename = (renamed: string, title: string): void => {
      setRead((now) => (now?.id === renamed ? { ...now, title } : now));
    };
    named.add(rename);
    return () => {
      named.delete(rename);
    };
  }, []);
  useEffect(() => {
    if (chatId !== undefined && listed !== undefined) {
      retitle(chatId, listed);
    }
  }, [chatId, listed]);
  useEffect(() => {
    if (chatId === undefined || running) {
      return () => {
        // Nothing read.
      };
    }
    const left = new AbortController();
    const readNow = async (): Promise<void> => {
      const answer = await loadFromCore(
        core,
        async (session) => await session.chats.summary(chatId),
        left.signal
      );
      if (answer.state === "ready") {
        setRead(answer.data);
      }
    };
    void readNow();
    return () => {
      left.abort();
    };
  }, [core, chatId, running]);
  // Another chat's summary never shows.
  return read?.id === chatId ? read : undefined;
};
