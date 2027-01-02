import type { ChatSummary } from "@grasp-os/shared/chat";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { stephen } from "@grasp-os/souls/design";
import { toast } from "@grasp-os/ui/components/toast";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Navigate, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ChatSkillSuggestion } from "../brain/brain-suggestion.tsx";
import { useConnectionReturn } from "../connections/connection-return.ts";
import { useAnswered } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import {
  LoadingLines,
  NotFound,
  PageNotLoaded,
} from "../frame/page-states.tsx";
import { TitleEdit } from "../frame/title-edit.tsx";
import { setActiveChat } from "./active-chat.ts";
import { ChatBar } from "./chat-bar.tsx";
import {
  boxOf,
  ChatConversation,
  chatColumn,
  ChatFooter,
  preloadThread,
} from "./chat-body.tsx";
import { ChatMoreMenu, useRenameChat } from "./chat-more.tsx";
import { ChatOverDocument } from "./chat-over-document.tsx";
import { soulTint, tintOf, useSentTo } from "./chat-soul.ts";
import { ChatTitleComing, useTitleStage } from "./chat-title.tsx";
import { useFollowedChat } from "./chat-watch.ts";
import { useNotSent, useQuestions } from "./composer/pending-question.ts";
import { useGlobalChat } from "./global-chat.tsx";
import type { GlobalChat } from "./global-chat.tsx";
import { useListedChat } from "./list/chat-list.ts";
import { OverLog } from "./over-log.tsx";
import { readingStyles, threadTop } from "./reading.stylex.ts";
import { SoulBar } from "./soul-bar.tsx";
import { StephenBar } from "./stephen-bar.tsx";
import { useStephenIn } from "./with-stephen.ts";

// A chat as its own page (routes/_shell.chats.$chatId.tsx): its title in
// the bar over it (chat-bar.tsx), renamed where it stands or from the
// chat's menu beside it, the conversation in one reading column down the
// card, and the box to ask in at its foot. The chat is the address's, which the
// page makes the person's open chat (active-chat.ts), so it is
// Grasp's one chat of the frame (global-chat.tsx): the dock on another
// page, opened there, goes on with it, from the same watch. Only that
// chat shows here, and only it is asked in: whatever selected another one
// meanwhile (a read or a send answered late) is undone before the page
// paints, and until then the page shows no conversation and no box. A
// chat core no longer has is not found, and not selected again.

const styles = stylex.create({
  // The page down the card: the bar floating over the reading column.
  // Its width is what the thread's rail of questions asks
  // (chat/thread/question-rail.tsx).
  page: {
    containerName: "chat-page",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    overflow: "clip",
    minHeight: 0,
    position: "relative",
  },
  titleText: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // On a phone its column is the window's width (`readingStyles.column`).
  loading: {
    paddingBlockStart: threadTop.room,
    paddingInline: { default: 0, [media.maxSm]: space["4"] },
  },
});

/**
 * A chat core has none of. One opened with a Soul (`with`) and never asked in
 * is gone with the tab that opened it: its Soul's page is where to go on.
 */
const NoChat = ({ with: soul }: { with: Soul | undefined }) =>
  soul === undefined ? (
    <NotFound />
  ) : (
    <Navigate replace search={{ item: soul.teammateId }} to="/souls" />
  );

/** Whether nothing is under way in `chat`, as its page and its own `summary` have it. */
const rests = (
  { view }: GlobalChat,
  summary: ChatSummary | undefined
): boolean =>
  !!summary &&
  view.loaded &&
  !view.running &&
  !summary.running &&
  !summary.waiting;

/** The bar over a chat of Grasp's own: its title, renamed where it stands, or Stephen (`stephens`) where it was begun with him. */
const OwnBar = ({
  chatId,
  chat: { sourceNames, retitle, view },
  summary,
  titled,
  name,
  stephens,
}: {
  chatId: string;
  chat: GlobalChat;
  summary: ChatSummary | undefined;
  titled: ReturnType<typeof useTitleStage>;
  name: string;
  stephens: boolean;
}) => {
  const { stage } = titled;
  const {
    onRename: handleRename,
    errorText,
    maxLength,
  } = useRenameChat(chatId, retitle);
  // The rename where the name stands, opened by its own keys or the menu's Rename.
  const [renaming, setRenaming] = useState(false);
  const menu =
    summary === undefined ? undefined : (
      <ChatMoreMenu
        chat={summary}
        key={summary.id}
        // Stephen's bar has no title to rename in.
        onRename={
          stephens
            ? undefined
            : () => {
                // Its name still coming: the head takes its own title now,
                // drawn before the rename opens, so the rename opens as from
                // a press on it and its field takes the focus.
                flushSync(() => {
                  titled.finish();
                });
                setRenaming(true);
              }
        }
        sourceNames={sourceNames}
      />
    );
  return stephens ? (
    <StephenBar
      menu={menu}
      read={{ ids: view.provenance.sources, names: sourceNames }}
    />
  ) : (
    <ChatBar menu={menu}>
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
    </ChatBar>
  );
};

/** Where its first row starts: under its bar, or under the pill of whom it is with. */
const topFor = (withSoul: boolean, stephens: boolean) =>
  withSoul || stephens ? readingStyles.underPill : readingStyles.underBar;

/**
 * Says why a sign-in that a card of the chat started came back without
 * connecting. It stays until it is closed, or they leave the chat: they come
 * back from another site, and may look here late.
 */
const useSaysNotConnected = (): void => {
  const said = useConnectionReturn()?.said;
  useEffect(() => {
    const shown =
      said === undefined
        ? undefined
        : toast.error(said, { duration: Number.POSITIVE_INFINITY });
    return () => {
      // With no ID it would close every message there is.
      if (shown !== undefined) {
        toast.dismiss(shown);
      }
    };
  }, [said]);
};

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
  const { words, sourceNames, view } = chat;
  useSaysNotConnected();
  // Whether the frame's chat is this page's: anything else shows nothing.
  const ours = chat.chatId === chatId;
  // Whom it is with is known from the way here before the frame's chat is it.
  const sent = useSentTo(chatId);
  const soul = ours ? chat.soul : sent;
  const stephens = useStephenIn(chatId) !== undefined && soul === undefined;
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
  // A new one with a Soul, or opened by a question Chat's start sent, whose
  // box went with that page: the cursor goes on in this one, as T3 Code
  // focuses a thread's box as it opens. Never taken from where the person
  // put it.
  const arriving = useQuestions(chatId).length > 0;
  const lands = arriving || (chat.empty && chat.soul !== undefined);
  useEffect(() => {
    const focused = document.activeElement;
    if (ours && lands && (focused === null || focused === document.body)) {
      boxOf(page.current)?.focus();
    }
  }, [ours, lands]);
  // A Soul's first question shows as it is sent, under its greeting, with no
  // wait for the thread's code.
  const greets = soul !== undefined;
  useEffect(() => {
    if (greets) {
      void preloadThread();
    }
  }, [greets]);
  const summary = ours ? chat.summary : undefined;
  // As the person's list has it until the page's own read answers.
  const listed = useListedChat(chatId);
  // Opened by Chat's start as it started the chat: its title comes in
  // (chat-title.tsx), never its first question shown and then swapped.
  // Its names newest first: renamed since or named once a turn ended, as
  // the person's list has it, and as the page loaded it.
  const titled = useTitleStage(chatId, [summary?.title, listed?.title, title]);
  const name = soul?.name ?? titled.name ?? words.title;
  // What wasn't sent in it can still be taken back, into a new chat.
  if (gone === true && !unsent) {
    return <NoChat with={sent} />;
  }
  return (
    <div
      data-app-shell-self-clip=""
      data-slot="chat-page"
      ref={page}
      {...stylex.props(
        styles.page,
        stephens ? tintOf(stephen) : soulTint(soul)
      )}
    >
      {soul === undefined ? (
        <OwnBar
          chat={chat}
          chatId={chatId}
          name={name}
          stephens={stephens}
          summary={summary}
          titled={titled}
        />
      ) : (
        <SoulBar
          soul={soul}
          sourceNames={sourceNames}
          sources={view.provenance.sources}
          summary={summary}
        />
      )}
      <section
        aria-label={name}
        {...stylex.props(
          chatColumn.canvas,
          topFor(soul !== undefined, stephens)
        )}
      >
        {ours ? (
          <OverLog
            foot={
              <div {...stylex.props(chatColumn.foot, readingStyles.column)}>
                {identity.staff ? null : (
                  <ChatSkillSuggestion
                    key={JSON.stringify([identity.userId, chatId])}
                    userId={identity.userId}
                    chatId={chatId}
                    idle={!arriving && rests(chat, summary)}
                    onHide={() => {
                      boxOf(page.current)?.focus();
                    }}
                  />
                )}
                <ChatFooter chat={chat} inColumn listening />
              </div>
            }
          >
            <ChatConversation
              renderOver={(about) => (
                <ChatOverDocument {...about} chat={chat} />
              )}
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
          </OverLog>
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
  const sent = useSentTo(chatId);
  if (read?.state === "missing" && sent !== undefined && !unsent) {
    return <NoChat with={sent} />;
  }
  if (read !== undefined && read.state !== "ready" && !unsent) {
    return <PageNotLoaded crumbs={[{ label: t`Chat` }]} page={read} />;
  }
  // Another chat is another page: nothing typed in one stays for the next.
  return <ChatPage chatId={chatId} key={chatId} title={title} />;
};
