import type { ChatSummary } from "@grasp-os/shared/chat";
import { urlConnectorIdSchema } from "@grasp-os/shared/connect";
import { useEffect, useState } from "react";

import {
  connectionNames,
  integrationsOf,
} from "../connections/integrations.ts";
import type { CoreConnection } from "../core-connection.ts";
import { withTimeout } from "../core.ts";
import type { Session } from "../core.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { SourceName } from "./sources.tsx";

// What Grasp's one chat names beside its conversation (global-chat.tsx):
// the open chat's summary, for its title and its menu, and where answers
// came from, for its sources.

/** One the person's chats can look in, and its page among the connectors. */
export interface ChatApp extends SourceName {
  key: string;
}

/** Where answers came from, by ID, and which apps the person's chats can use now. */
export interface ChatNames {
  /** The connections' names, by ID, for provenance. */
  sourceNames: ReadonlyMap<string, SourceName>;
  /** Apps a chat with this person can really reach: active, offered, and theirs or in their audience. */
  chatApps: readonly ChatApp[];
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
 * Connectors page names them, and the apps their chats can actually reach
 * now: active, offered (neither hidden nor sync-only), and either theirs or
 * shared with an audience that holds them. A list refused leaves both empty;
 * a catalog refused or slow names provenance from the list alone and leaves
 * chat apps empty rather than listing hidden or sync-only connections.
 */
const readSourceNames = async (session: Session): Promise<ChatNames> => {
  const sourceNames = new Map<string, SourceName>();
  const chatApps: ChatApp[] = [];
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
        sourceNames.set(id, { name, provider, logo: logo ?? null });
      }
    }
    for (const integration of integrationsOf(entries, listed)) {
      if (
        !integration.offered ||
        urlConnectorIdSchema.safeParse(integration.name).success
      ) {
        continue;
      }
      if (
        integration.connections.some(
          ({ status, scope, inAudience }) =>
            status === "active" && (scope === "personal" || inAudience === true)
        )
      ) {
        chatApps.push({
          name: integration.name,
          provider: integration.id,
          key: integration.key,
          logo: integration.logo,
        });
      }
    }
  } catch {
    // Refused: the IDs stay unnamed.
  }
  return { sourceNames, chatApps };
};

export const readChatNames = async (
  core: CoreConnection
): Promise<Loaded<ChatNames>> =>
  await loadFromCore(core, async (session) => await readSourceNames(session));

/** The chat's names, as core says them (a frame read, `useFrameRead`). */
export const chatNames: FrameRead<Loaded<ChatNames>> = {
  name: "chat-names",
  read: readChatNames,
};

/**
 * The open chat's summary, read as it opens and again once a turn ends
 * (its agent may have named it); none before, or where core can't say.
 * `retitle` shows a new name the person gave chat `chatId` at once, only
 * while that chat is the one read: a rename answered after the person
 * moved to another chat never names that one.
 */
export const useChatSummary = (
  chatId: string | undefined,
  running: boolean
): {
  summary: ChatSummary | undefined;
  retitle: (chatId: string, title: string) => void;
} => {
  const core = useCore();
  const [read, setRead] = useState<ChatSummary>();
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
  const summary = read?.id === chatId ? read : undefined;
  return {
    summary,
    retitle: (renamed, title) => {
      setRead((now) => (now?.id === renamed ? { ...now, title } : now));
    },
  };
};
