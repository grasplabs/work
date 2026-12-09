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
  HourglassIcon,
  PencilIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { useOpenedAt } from "../current-page.ts";
import { useCoreAction } from "../use-core-action.ts";
import { chatLink, useGoToChat } from "./chat-link.ts";
import { useChatList, useMoreChats } from "./chat-list.ts";
import { useChatsWindow } from "./chat-switcher.tsx";
import { DeleteChatDialog } from "./delete-chat-dialog.tsx";
import { useChatOpenBeside } from "./global-chat.tsx";

// The person's recent chats in the sidebar, as the reference's (#2503's
// chat/sidebar-chats.tsx): the most recently used first, a few of them,
// each a link to its own page, with its menu (open, rename, archive,
// delete) and renamed in place too; the search (⌘K) finds the rest. The
// list is core's, pushed as it changes (chat-list.ts): a chat asked in
// moves up as core takes the question, its Working mark comes and goes
// with its answer and its unread dot once that ends, here, in the
// background or on another device, with nothing read again.

/** How many recent chats the sidebar lists. */
const recentCount = 8;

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
 * and renamed in place; All chats after them, the chats window; and the
 * question a delete asks first. No rows when the person has none.
 */
export const useRecentChats = (): {
  rows: AppShellNavRow[];
  more: AppShellNavMore;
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
  const [deleting, setDeleting] = useState<ChatSummary>();
  // The window doesn't navigate: the row, a button, closes the phone's sheet itself.
  const more: AppShellNavMore = {
    label: t`All chats`,
    onClick: () => {
      openChats(true);
    },
  };
  const actions: AppShellRowAction[] = [
    { value: "open", label: t`Open`, icon: ArrowRightIcon },
    { value: "rename", label: t`Rename`, icon: PencilIcon, rename: true },
    { value: "archive", label: t`Archive`, icon: ArchiveIcon },
    "separator",
    { value: "delete", label: t`Delete`, icon: TrashIcon, destructive: true },
  ];
  const rows = chats.slice(0, recentCount).map((chat): AppShellNavRow => {
    const { title } = chat;
    const current = opened(chatLink(chat.id)) !== false;
    return {
      id: chat.id,
      // In the sections' weight above them: a chat is a place like they are.
      label: title,
      // The chat's own page (chat-link.ts), marked while it is open.
      render: <Link {...chatLink(chat.id)} />,
      current,
      // Its agent is still answering: the Working mark at the row's end.
      working: chat.running,
      // Its answer waits on their OK of a change: a still pause mark where
      // the Working mark stands, named in the row's tooltip. Working comes
      // first, as in every list of chats (chat-window.tsx `RowEnd`); a chat
      // that waits is never unread (`ChatSummary.waiting`), and the row's
      // status takes the place of either mark besides.
      ...(chat.waiting && !chat.running
        ? { status: { icon: HourglassIcon, label: t`Waiting for you` } }
        : {}),
      // Answered while the person wasn't looking (chat/unread.ts): a dot,
      // never on the chat open in front of them, on its page or beside
      // this one, which is read as it ends.
      unread: chat.unread && !current && chat.id !== beside,
      actions,
      onAction: (value) => {
        if (value === "open") {
          goToChat(chat.id);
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
