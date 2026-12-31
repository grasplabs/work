import type { Public as Soul } from "@grasp-os/shared/teammates";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { skeletonVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ComponentPropsWithRef, ReactNode } from "react";

import { useCore } from "../../core/use-core.ts";
import { useOpenedAt } from "../../current-page.ts";
import { SoulHead } from "../../souls/soul-head.tsx";
import { useReadAgain } from "../../teammates/sync.ts";
import { soulNow, useChatWith, useSentTo, useSoulIn } from "../chat-soul.ts";
import { useFollowedBinding } from "../chat-watch.ts";
import { usePins } from "./pins.ts";

// The Souls a person pinned to the sidebar, from the menu of a chat with one
// (chat/chat-more.tsx). The pin holds the ID alone: name and look are core's.

const styles = stylex.create({
  // The head is larger than an icon and takes an icon's room, so the names stand in one line.
  head: {
    display: "inline-flex",
    flexShrink: 0,
    marginInline: `calc((${size.sidebarIcon} - 1.25rem) / 2)`,
  },
  waiting: { [skeletonVars.size]: "1.25rem" },
  words: { width: "50%" },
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

/** A row until core has said who it is: the same box, quiet, and nothing to press. */
const WaitingRow = (button: ComponentPropsWithRef<"button">) => (
  <button {...button} aria-busy="true" disabled type="button">
    <span {...stylex.props(styles.head, styles.waiting)}>
      <Skeleton variant="circular" />
    </span>
    <Skeleton style={styles.words} />
  </button>
);

/** The Soul whose page or chat is open, by its ID; `looks` while it matters. */
const useOpenSoul = (looks: boolean): string | undefined => {
  const opened = useOpenedAt();
  const { search } = useLocation();
  const at = opened({ to: "/chats/$chatId" });
  const chatId = looks && at !== false ? at.chatId : undefined;
  // The way there says it before the chat is read.
  const sent = useSentTo(chatId)?.teammateId;
  const inChat = useSoulIn(chatId, { binding: useFollowedBinding(chatId) });
  if (opened({ to: "/teammates" }) !== false) {
    return "item" in search ? search.item : undefined;
  }
  return sent ?? inChat;
};

/** What core last said of each pinned Soul: one refused shows nothing, null is gone. */
type Said = ReadonlyMap<string, Soul | "refused" | null>;

/** Reads pinned Soul `id`, on its own: again as Souls change, and every so often while it `waits`. */
const ReadSoul = ({
  id,
  waits,
  setSaid,
}: {
  id: string;
  waits: boolean;
  setSaid: (next: (was: Said) => Said) => void;
}) => {
  const core = useCore();
  useReadAgain(
    async (signal) => {
      const soul = await soulNow(core, id, signal);
      if (!signal.aborted && soul !== undefined) {
        setSaid((was) => new Map(was).set(id, soul));
      }
    },
    { onReturn: true, everyMs: waits ? againMs : undefined },
    id
  );
  // Pinned no more, nothing said of it counts for when it is pinned again.
  useEffect(
    () => () => {
      setSaid((was) => new Map([...was].filter(([of]) => of !== id)));
    },
    [id, setSaid]
  );
  return null;
};

/**
 * `userId`'s pinned Souls as rows, there at once and each filled as core
 * says who it is; a press opens the chat with it. `reads`, drawn beside
 * them, does the reading: none without a pin.
 */
export const usePinnedSouls = (
  userId: string
): { rows: AppShellNavRow[]; reads: ReactNode } => {
  const { t } = useLingui();
  const [said, setSaid] = useState<Said>(new Map());
  const gone = new Set([...said.keys()].filter((id) => said.get(id) === null));
  const { pinnedIds } = usePins("soul", userId, gone);
  const openId = useOpenSoul(pinnedIds.length > 0);
  const { setOpenMobile } = useSidebar();
  const { busy, chatWith } = useChatWith();
  const reads = pinnedIds.map((id) => (
    <ReadSoul id={id} key={id} setSaid={setSaid} waits={!said.has(id)} />
  ));
  const rows = pinnedIds.flatMap((id): AppShellNavRow[] => {
    const soul = said.get(id);
    if (soul === "refused") {
      return [];
    }
    // Gone, it is no pin any more (`gone`).
    if (soul === undefined || soul === null) {
      const label = t`Loading`;
      return [{ id, label, render: <WaitingRow aria-label={label} /> }];
    }
    return [
      {
        id,
        label: soul.name,
        render: <SoulRow soul={soul} />,
        current: id === openId,
        onClick: () => {
          // On a phone the sheet goes with the press, before core answers.
          setOpenMobile(false);
          if (!busy) {
            void chatWith(soul);
          }
        },
      },
    ];
  });
  return { rows, reads };
};
