import type { Public as Soul } from "@grasp-os/shared/teammates";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLocation } from "@tanstack/react-router";
import { useState } from "react";
import type { ComponentPropsWithRef } from "react";

import { useOpenedAt } from "../current-page.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { useReadAgain } from "../teammates/sync.ts";
import { useCore } from "../use-core.ts";
import { useChatList } from "./chat-list.ts";
import { soulNow, useChatWith, useSoulIn } from "./chat-soul.ts";
import { useFollowedChat } from "./chat-watch.ts";
import { usePins } from "./pins.ts";

// The Souls a person pinned to the sidebar, from the menu of a chat with one
// (chat-more.tsx). The pin holds the ID alone: name and look are core's.

const styles = stylex.create({
  // The head is larger than an icon and takes an icon's room, so the names stand in one line.
  head: {
    display: "inline-flex",
    flexShrink: 0,
    marginInline: `calc((${size.sidebarIcon} - 1.25rem) / 2)`,
  },
});

/** How often one that couldn't be read is asked for again. */
const againMs = 15_000;

/** The row itself: its Soul's head where another has its icon, then the row's own words. */
const SoulRow = ({
  soul,
  children,
  ...button
}: ComponentPropsWithRef<"button"> & { soul: Soul }) => (
  <button {...button} type="button">
    <span {...stylex.props(styles.head)}>
      <SoulHead
        look={soul}
        mood={soul.state === "paused" ? "paused" : "watching"}
        size="2xs"
      />
    </span>
    {children}
  </button>
);

/** The Soul whose page or chat is open, by its ID; `looks` while it matters. */
const useOpenSoul = (looks: boolean): string | undefined => {
  const opened = useOpenedAt();
  const { search } = useLocation();
  const at = opened({ to: "/chats/$chatId" });
  const chatId = looks && at !== false ? at.chatId : undefined;
  // The list says it at once; a chat too old to be in it does as it is read.
  const { chats } = useChatList();
  const listed = chats.find(({ id }) => id === chatId)?.about;
  const followed = useSoulIn(chatId, useFollowedChat(chatId).view);
  if (opened({ to: "/teammates" }) !== false) {
    return "item" in search ? search.item : undefined;
  }
  return listed?.kind === "teammate" ? listed.id : followed;
};

/** `userId`'s pinned Souls as rows, each once core has said who it is; a press opens the chat with it. */
export const usePinnedSouls = (userId: string): AppShellNavRow[] => {
  const core = useCore();
  /** What core last said of each: null once it is gone. */
  const [read, setRead] = useState<ReadonlyMap<string, Soul | null>>(new Map());
  const gone = new Set([...read.keys()].filter((id) => read.get(id) === null));
  const { pinnedIds } = usePins("soul", userId, gone);
  useReadAgain(
    async (signal) => {
      const answers = await Promise.all(
        pinnedIds.map(
          async (id) => [id, await soulNow(core, id, signal)] as const
        )
      );
      if (!signal.aborted) {
        setRead((was) => {
          const now = new Map<string, Soul | null>();
          for (const [id, answer] of answers) {
            const soul = answer === undefined ? was.get(id) : answer;
            if (soul !== undefined) {
              now.set(id, soul);
            }
          }
          return now;
        });
      }
    },
    {
      onReturn: true,
      everyMs: pinnedIds.every((id) => read.has(id)) ? undefined : againMs,
    },
    pinnedIds.join(" ")
  );
  const openId = useOpenSoul(pinnedIds.length > 0);
  const { busy, chatWith } = useChatWith();
  return pinnedIds.flatMap((id) => {
    const soul = read.get(id);
    return soul === undefined || soul === null
      ? []
      : [
          {
            id,
            label: soul.name,
            render: <SoulRow soul={soul} />,
            current: id === openId,
            onClick: () => {
              if (!busy) {
                void chatWith(soul);
              }
            },
          },
        ];
  });
};
