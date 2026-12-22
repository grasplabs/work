import type { ChatSummary } from "@grasp-os/shared/chat";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ChatSkillSuggestion } from "../brain/brain-suggestion.tsx";
import {
  LoadingLines,
  NotFound,
  PageNotLoaded,
} from "../frame/page-states.tsx";
import { TitleEdit } from "../frame/title-edit.tsx";
import { useAnswered } from "../load-from-core.tsx";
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
import { useNotSent, useQuestions } from "./pending-question.ts";
import { reading, readingStyles, threadTop } from "./reading.stylex.ts";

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

// Once the title fits in the left margin, it keeps out of the reading
// column. The bar lets wheel gestures and message links through.
const wide = "@container chat-page (width >= 68rem)";

// Rows dissolve under the bar: nearly gone where its title stands, and at
// full strength where the first one starts, so nothing dims as it scrolls.
const fadeTop = `transparent, rgb(0 0 0 / 4%) ${space["4"]}, rgb(0 0 0 / 12%) ${space["6"]}, rgb(0 0 0 / 22%) ${space["8"]}, rgb(0 0 0 / 40%) ${space["10"]}, rgb(0 0 0 / 65%) ${space["12"]}, black ${space["16"]}`;
// Where the title stands over the reading column, as on a phone, they are gone
// before they reach it: no words run through its own.
const fadeUnderTitle = `transparent ${space["10"]}, rgb(0 0 0 / 30%) ${space["12"]}, black ${space["16"]}`;

const styles = stylex.create({
  // The page down the card: borderless header row over the reading column.
  // Its width is what the thread's rail of questions asks (question-rail.tsx).
  page: {
    containerName: "chat-page",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    overflow: "clip",
    minHeight: 0,
    position: "relative",
    [threadTop.room]: size.appShellBar,
  },
  thread: {
    [messageScrollerVars.fadeTop]: {
      default: fadeUnderTitle,
      [wide]: fadeTop,
    },
  },
  header: {
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    height: size.appShellBar,
    paddingInlineEnd: space["4"],
    // It floats over the thread, which runs up to the page's top edge.
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    zIndex: 1,
    pointerEvents: "none",
  },
  titleWithTrigger: {
    paddingInlineStart: `calc(${size.appShellPageInline} + (${size.sidebarIcon} + ${size.sidebarIconButton}) / 2 + ${space["3"]})`,
  },
  title: {
    paddingInlineStart: space["4"],
    pointerEvents: "auto",
    maxWidth: {
      default: null,
      [wide]: `calc((100cqi - ${reading.width}) / 2)`,
    },
    display: "flex",
    alignItems: "center",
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
    pointerEvents: "auto",
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["2"],
  },
  // On a phone its column is the window's width (`readingStyles.column`).
  loading: {
    paddingBlockStart: size.appShellBar,
    paddingInline: { default: 0, [media.maxSm]: space["4"] },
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
  const { identity } = useRouteContext({ from: "/_shell" });
  const navigate = useNavigate();
  const page = useRef<HTMLDivElement>(null);
  const chat = useGlobalChat();
  const { words, sourceNames, retitle } = chat;
  // Whether the frame's chat is this page's: anything else shows nothing.
  const ours = chat.chatId === chatId;
  // Core has none of it any more (deleted since the page loaded, here or
  // elsewhere): not found, and never selected again.
  const { gone } = useFollowedChat(chatId);
  const unsent = useNotSent(chatId).length > 0;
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
  const arriving = useQuestions(chatId).length > 0;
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
  const {
    onRename: handleRename,
    errorText,
    maxLength,
  } = useRenameChat(chatId, retitle);
  // The rename where the name stands, opened by its own keys or the menu's Rename.
  const [renaming, setRenaming] = useState(false);
  // What wasn't sent in it can still be taken back, into a new chat.
  if (gone === true && !unsent) {
    return <NotFound />;
  }
  return (
    <div
      data-app-shell-self-clip=""
      data-slot="chat-page"
      ref={page}
      {...stylex.props(styles.page)}
    >
      <header {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.title, away && styles.titleWithTrigger)}>
          {stage === "named" ? (
            <TitleEdit
              editing={renaming}
              errorText={errorText}
              maxLength={maxLength}
              onEditingChange={setRenaming}
              onRename={handleRename}
              value={name}
            >
              <span {...stylex.props(styles.titleText)}>{name}</span>
            </TitleEdit>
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
      <section
        aria-label={name}
        {...stylex.props(chatColumn.canvas, styles.thread)}
      >
        {ours ? (
          <>
            <ChatConversation
              chat={
                gone === true
                  ? {
                      ...chat,
                      notSent: {
                        ...chat.notSent,
                        onEdit: (question) => {
                          chat.notSent.onEdit(question);
                          void navigate({ to: "/", search: {} });
                        },
                      },
                    }
                  : chat
              }
              compact={false}
              focusBox={() => {
                boxOf(page.current)?.focus();
              }}
              // The page is keyed by its chat, and shows only that one.
              seen
            />
            <div {...stylex.props(chatColumn.foot, readingStyles.column)}>
              {identity.staff ? null : (
                <ChatSkillSuggestion
                  key={JSON.stringify([identity.userId, chatId])}
                  userId={identity.userId}
                  chatId={chatId}
                  idle={
                    !!summary &&
                    chat.view.loaded &&
                    !chat.view.running &&
                    !summary.running &&
                    !summary.waiting &&
                    !arriving
                  }
                  onHide={() => {
                    boxOf(page.current)?.focus();
                  }}
                />
              )}
              <ChatFooter chat={chat} inColumn listening />
            </div>
          </>
        ) : (
          <div {...stylex.props(styles.loading, readingStyles.column)}>
            <LoadingLines />
          </div>
        )}
      </section>
    </div>
  );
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
  // What wasn't sent in it shows whatever became of the chat.
  const unsent = useNotSent(chatId).length > 0;
  const title = read?.state === "ready" ? read.data.title : undefined;
  if (read !== undefined && read.state !== "ready" && !unsent) {
    return <PageNotLoaded crumbs={[{ label: t`Chat` }]} page={read} />;
  }
  // Another chat is another page: nothing typed in one stays for the next.
  return <ChatPage chatId={chatId} key={chatId} title={title} />;
};
