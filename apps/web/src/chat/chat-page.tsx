import type { ChatSummary } from "@grasp-os/shared/chat";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  LoadingLines,
  NotFound,
  PageNotLoaded,
} from "../frame/page-states.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { setActiveChat } from "./active-chat.ts";
import {
  boxOf,
  ChatConversation,
  chatColumn,
  ChatFooter,
} from "./chat-body.tsx";
import { useChatList } from "./chat-list.ts";
import { ChatMoreMenu, useRenameChat } from "./chat-more.tsx";
import { ChatTitleComing, useTitleStage } from "./chat-title.tsx";
import { useFollowedChat } from "./chat-watch.ts";
import { useGlobalChat } from "./global-chat.tsx";
import { usePending } from "./pending-question.ts";

// A chat as its own page (routes/_shell.chats.$chatId.tsx): its title in
// a borderless top row, renamed where it stands or from the chat's menu
// beside it, the conversation in one reading column down the card, and
// the box to ask in at its foot. The chat is the address's, which the
// page makes the person's open chat (active-chat.ts), so it is
// Grasp's one chat of the frame (global-chat.tsx): the dock on another
// page, opened there, goes on with it, from the same watch. Only that
// chat shows here, and only it is asked in: whatever selected another one
// meanwhile (a read or a send answered late) is undone before the page
// paints, and until then the page shows no conversation and no box. A
// chat core no longer has is not found, and not selected again.

const styles = stylex.create({
  // The page down the card: borderless header row over the reading column.
  page: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
  },
  header: {
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    height: size.appShellBar,
    paddingInline: size.appShellPageInline,
  },
  headerWithTrigger: {
    paddingInlineStart: `calc(${size.appShellPageInline} + ${size.sidebarIconButton} + ${space["2"]})`,
  },
  title: {
    display: "flex",
    alignItems: "center",
    flexGrow: 1,
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  titleText: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actions: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["2"],
  },
});

/** Chat `chatId`'s page; `title` as core named it when the page loaded. */
export const ChatPage = ({
  chatId,
  title,
}: {
  chatId: string;
  title: string | undefined;
}) => {
  const page = useRef<HTMLDivElement>(null);
  const chat = useGlobalChat();
  const { words, sourceNames, retitle } = chat;
  // Whether the frame's chat is this page's: anything else shows nothing.
  const ours = chat.chatId === chatId;
  // Core has none of it any more (deleted since the page loaded, here or
  // elsewhere): not found, and never selected again.
  const { gone } = useFollowedChat(chatId);
  useLayoutEffect(() => {
    setActiveChat(chatId, "chat");
  }, [chatId]);
  // Another chat selected since (a read or a send answered late): this
  // page's again. A chat left unselected (deleted) stays so.
  const other = chat.chatId !== undefined && !ours;
  useLayoutEffect(() => {
    if (other && gone !== true) {
      setActiveChat(chatId, "chat");
    }
  }, [other, gone, chatId]);
  // Opened by a question Chat's start sent, whose box went with that page:
  // the cursor goes on in this one, as T3 Code focuses a thread's box as
  // it opens. Never taken from where the person put it.
  const arriving = usePending(chatId) !== undefined;
  useEffect(() => {
    const focused = document.activeElement;
    if (ours && arriving && (focused === null || focused === document.body)) {
      boxOf(page.current)?.focus();
    }
  }, [ours, arriving]);
  const summary = ours ? chat.summary : undefined;
  // As the person's list has it until the page's own read answers.
  const listed = useChatList().chats.find(({ id }) => id === chatId);
  // Opened by Chat's start as it started the chat: its title comes in
  // (chat-title.tsx), never its first question shown and then swapped.
  // Its names newest first: renamed since or named once a turn ended, as
  // the page loaded it, and as the person's list has it.
  const titled = useTitleStage(chatId, [summary?.title, title, listed?.title]);
  const { stage } = titled;
  const name = titled.name ?? words.title;
  const { state, isMobile } = useSidebar();
  const away = isMobile || state === "collapsed";
  const uiWords = useI18n();
  const {
    onRename: handleRename,
    errorText,
    maxLength,
  } = useRenameChat(chatId, retitle);
  // The rename where the name stands, opened by its own keys or the menu's Rename.
  const [renaming, setRenaming] = useState(false);
  if (gone === true) {
    return <NotFound />;
  }
  return (
    <div ref={page} {...stylex.props(styles.page)}>
      <header
        {...stylex.props(styles.header, away && styles.headerWithTrigger)}
      >
        <div {...stylex.props(styles.title)}>
          {stage === "named" ? (
            <InlineEdit
              aria-label={uiWords.appShell.rename}
              editing={renaming}
              errorText={errorText}
              maxLength={maxLength}
              onEditingChange={setRenaming}
              onSubmit={handleRename}
              value={name}
              variant="popup"
            >
              <span {...stylex.props(styles.titleText)}>{name}</span>
            </InlineEdit>
          ) : (
            <ChatTitleComing name={name} stage={stage} />
          )}
        </div>
        {summary === undefined ? null : (
          <div {...stylex.props(styles.actions)}>
            <ChatMoreMenu
              chat={summary}
              key={summary.id}
              onRename={() => {
                // Its name still coming: the head takes its own title now,
                // drawn before the rename opens, so the rename opens as from
                // a press on it and its field takes the focus.
                flushSync(() => {
                  titled.finish();
                });
                setRenaming(true);
              }}
              sourceNames={sourceNames}
            />
          </div>
        )}
      </header>
      <section aria-label={name} {...stylex.props(chatColumn.column)}>
        {ours ? (
          <>
            <ChatConversation
              chat={chat}
              // The page's column is the thread's: no reading column of its
              // own inside it, so its rows stand as far in as the box
              // (#2503's).
              compact
              focusBox={() => {
                boxOf(page.current)?.focus();
              }}
              // The page is keyed by its chat, and shows only that one.
              seen
            />
            <ChatFooter chat={chat} inColumn listening />
          </>
        ) : (
          <LoadingLines />
        )}
      </section>
    </div>
  );
};

/** What `page` answers, once it has: nothing before, or with no read. */
const useAnswered = <T,>(page: Promise<T> | undefined): T | undefined => {
  const [answered, setAnswered] = useState<{ page: Promise<T>; value: T }>();
  useEffect(() => {
    if (page === undefined) {
      return () => {
        // Nothing read.
      };
    }
    let current = true;
    void (async () => {
      const value = await page;
      if (current) {
        setAnswered({ page, value });
      }
    })();
    return () => {
      current = false;
    };
  }, [page]);
  return answered !== undefined && answered.page === page
    ? answered.value
    : undefined;
};

/**
 * Chat `chatId`'s page, shown at once, as its route reads the chat's
 * summary (`page`) beside it: the chat, or, once the read says core has
 * none of it for the person, not found, and where the read failed
 * otherwise, why, with Try again; never a chat to ask in that core didn't
 * give, but one the tab is starting (chat-starts.ts), which is read not
 * at all (`page` none): its first question makes it.
 */
export const LoadedChatPage = ({
  chatId,
  page,
}: {
  chatId: string;
  page: Promise<Loaded<ChatSummary>> | undefined;
}) => {
  const { t } = useLingui();
  const read = useAnswered(page);
  if (read !== undefined && read.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Chat` }]} page={read} />;
  }
  // Another chat is another page: nothing typed in one stays for the next.
  return <ChatPage chatId={chatId} key={chatId} title={read?.data.title} />;
};
