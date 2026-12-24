import type { ChatSummary } from "@grasp-os/shared/chat";
import { chatTitleSchema } from "@grasp-os/shared/chat";
import type {
  AppShellNavMore,
  AppShellNavRow,
  AppShellRowAction,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ArchiveIcon,
  ArrowRightIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { useOpenedAt } from "../current-page.ts";
import { StephenMark } from "../souls/stephen-mark.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { retitle } from "./chat-details.ts";
import { chatLink, useGoToChat } from "./chat-link.ts";
import { useChatList, useMoreChats, usePastChats } from "./chat-list.ts";
import { useChatsWindow } from "./chat-switcher.tsx";
import { DeleteChatDialog } from "./delete-chat-dialog.tsx";
import { useChatOpenBeside } from "./global-chat.tsx";
import { usePins } from "./pins.ts";

// The person's recent chats in the sidebar, as the reference's (#2503's
// chat/sidebar-chats.tsx): the most recently used first, a few of them,
// each a link to its own page, with its menu (open, rename, archive,
// delete) and renamed in place too; the search (⌘K) finds the rest. The
// list is core's, pushed as it changes (chat-list.ts): a chat asked in
// moves up as core takes the question, its Working mark comes and goes
// with its answer and its unread dot once that ends, here, in the
// background or on another device, with nothing read again.

const styles = stylex.create({
  // Over the status's empty drawing, so it takes the room Stephen at work does,
  // while letting taps fall straight through to the row's client-side Link.
  waiting: {
    display: "inline-flex",
    marginInlineStart: `calc(-1 * ${size.iconSm})`,
    pointerEvents: "none",
  },
});

// A row's status draws an icon; Stephen's head is none, so it stands in its place.
const drawnByStephen: IconData = [];

/**
 * Stephen, at a chat that waits, in the place of its row's status mark: the
 * row then names it, says it in its tooltip and gives it way to its actions
 * as it does any status.
 */
const WaitingMark = () => {
  const [place, setPlace] = useState<Element | null>(null);
  return (
    <>
      <span
        hidden
        ref={(here) => {
          setPlace(
            here
              ?.closest("li")
              ?.querySelector("[data-slot=sidebar-row-status]") ?? null
          );
        }}
      />
      {place === null
        ? null
        : createPortal(
            <span {...stylex.props(styles.waiting)}>
              <StephenMark state="waiting" />
            </span>,
            place
          )}
    </>
  );
};

/** How many recent chats the sidebar lists before showing "Show all". */
const recentCount = 5;

/**
 * Renaming and archiving a chat from its row, then reading the page again,
 * so the sidebar's list and the chat show the change. A row has no place
 * of its own to say it failed: a toast says it.
 */
const useRowChanges = () => {
  const { t } = useLingui();
  const router = useRouter();
  const { run } = useCoreAction();
  return {
    rename: async (chat: ChatSummary, name: string): Promise<void> => {
      const parsed = chatTitleSchema.safeParse(name);
      const renamed =
        parsed.success &&
        (await run(async (session) => {
          await session.chats.rename(chat.id, parsed.data);
          retitle(chat.id, parsed.data);
          return true;
        }));
      if (renamed === true) {
        // A screen reader hears it once core has kept it, never before.
        announce(t`Renamed to ${name}`);
        await router.invalidate();
        return;
      }
      toast.error(t`The chat couldn't be renamed. Try again.`);
    },
    archive: async (chat: ChatSummary): Promise<void> => {
      const archived = await run(async (session) => {
        await session.chats.archive(chat.id);
        return true;
      });
      if (archived === true) {
        await router.invalidate();
        return;
      }
      toast.error(t`The chat couldn't be archived. Try again.`);
    },
  };
};

/**
 * The sidebar's recent chats, as rows: each opens its chat on its own
 * page, by its title alone, marked while it is the open chat, with its menu
 * and renamed in place; Show all after them, the chats window; and the
 * question a delete asks first. No rows when the person has none.
 */
export const useRecentChats = (
  userId: string
): {
  rows: AppShellNavRow[];
  more: AppShellNavMore | undefined;
  dialog: ReactNode;
} => {
  const { t } = useLingui();
  const list = useChatList();
  const { chats } = list;
  const readMore = useMoreChats();
  // Fewer than it lists while more come (those it had archived or
  // deleted meanwhile): the next page, once, as no page is being read and
  // none failed.
  const short =
    chats.length < recentCount &&
    list.more &&
    !list.loadingMore &&
    list.moreFailure === undefined;
  useEffect(() => {
    if (short) {
      readMore();
    }
  }, [short, readMore]);
  const opened = useOpenedAt();
  const goToChat = useGoToChat();
  const openChats = useChatsWindow();
  const changes = useRowChanges();
  const beside = useChatOpenBeside();
  const { pinnedIds, togglePin } = usePins("chat", userId, list.gone);
  const pinnedSet = new Set(pinnedIds);
  const [deleting, setDeleting] = useState<ChatSummary>();
  // Pinned chats always stay at the top, followed by recent unpinned chats.
  const pinnedChats = [
    ...chats.filter((chat) => pinnedSet.has(chat.id)),
    ...usePastChats(pinnedIds),
  ];
  const unpinnedChats = chats.filter((chat) => !pinnedSet.has(chat.id));
  const ordered = [...pinnedChats, ...unpinnedChats];
  const visibleCount = Math.max(recentCount, pinnedChats.length);
  // Show "Show all" only when there are more chats than the sidebar lists.
  const more: AppShellNavMore | undefined =
    ordered.length > visibleCount || list.more || list.archived > 0
      ? {
          label: t`Show all`,
          onClick: () => {
            openChats(true);
          },
        }
      : undefined;
  const rows = ordered.slice(0, visibleCount).map((chat): AppShellNavRow => {
    const { title } = chat;
    const current = opened(chatLink(chat.id)) !== false;
    const pinned = pinnedSet.has(chat.id);
    const togglePinned = (): void => {
      const nowPinned = togglePin(chat.id);
      announce(nowPinned ? t`Pinned ${title}` : t`Unpinned ${title}`);
    };
    const actions: AppShellRowAction[] = [
      { value: "open", label: t`Open`, icon: ArrowRightIcon },
      pinned
        ? { value: "pin", label: t`Unpin`, icon: PinOffIcon }
        : { value: "pin", label: t`Pin`, icon: PinIcon },
      { value: "rename", label: t`Rename`, icon: PencilIcon, rename: true },
      { value: "archive", label: t`Archive`, icon: ArchiveIcon },
      "separator",
      { value: "delete", label: t`Delete`, icon: TrashIcon, destructive: true },
    ];
    return {
      id: chat.id,
      // In the sections' weight above them: a chat is a place like they are.
      label: title,
      // The chat's own page (chat-link.ts), marked while it is open.
      render: <Link {...chatLink(chat.id)} />,
      current,
      // Pinned to the top of the sidebar list; its pin beside the ⋯
      // pins or unpins it in one press.
      pinned,
      pin: {
        label: pinned ? t`Unpin chat` : t`Pin chat`,
        onToggle: togglePinned,
      },
      // Its agent is still answering: the Working mark at the row's end.
      working: chat.running,
      renderActivity: (state) => <StephenMark state={state} />,
      // Its answer waits on their OK of a change: Stephen with a dot
      // where the Working mark stands, named in the row's tooltip. Working comes
      // first, as in every list of chats (chat-window.tsx `RowEnd`); a chat
      // that waits is never unread (`ChatSummary.waiting`), and the row's
      // status takes the place of either mark besides.
      ...(chat.waiting && !chat.running
        ? {
            status: { icon: drawnByStephen, label: t`Waiting for you` },
            endAction: <WaitingMark />,
          }
        : {}),
      // Answered while the person wasn't looking (chat/unread.ts): a dot,
      // never on the chat open in front of them, on its page or beside
      // this one, which is read as it ends.
      unread: chat.unread && !current && chat.id !== beside,
      actions,
      onAction: (value) => {
        if (value === "open") {
          goToChat(chat.id);
        } else if (value === "pin") {
          togglePinned();
        } else if (value === "archive") {
          void changes.archive(chat);
        } else if (value === "delete") {
          setDeleting(chat);
        }
      },
      onRename: (name) => {
        void changes.rename(chat, name);
      },
    };
  });
  const dialog =
    deleting === undefined ? null : (
      <DeleteChatDialog
        active={opened(chatLink(deleting.id)) !== false}
        chat={deleting}
        onOpenChange={(next) => {
          if (!next) {
            setDeleting(undefined);
          }
        }}
        open
      />
    );
  return { rows, more, dialog };
};
