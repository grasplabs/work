import type { ChatSummary } from "@grasp-os/shared/chat";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { PencilIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Link,
  useMatch,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import { bindLayer } from "@ui-sdk/core";
import { useDeferredValue, useEffect, useEffectEvent, useRef } from "react";
import type { ComponentProps, ReactNode } from "react";

import type { PanelPlacement } from "../frame/panels/float-window.tsx";
import type { PanelPosition } from "../frame/panels/floating.ts";
import { PanelBody, PanelHead, PanelTitle } from "../frame/panels/head.tsx";
import { setActiveChat, startAfresh } from "./active-chat.ts";
import { BrainQuestions } from "./approvals/brain-questions.tsx";
import {
  boxOf,
  ChatConversation,
  chatColumn,
  ChatFooter,
} from "./chat-body.tsx";
import {
  chatWidth,
  closeChat,
  expandChat,
  heightenChat,
  moveChat,
  openChat,
  resizeChat,
  useChatLayout,
  useChatMorphing,
} from "./chat-layout.ts";
import { chatLink } from "./chat-link.ts";
import { useChatMenu, usePinItem, useRenameChat } from "./chat-more.tsx";
import { ChatOverDocument } from "./chat-over-document.tsx";
import { allows, useOpenChat } from "./chat-presence.ts";
import { soulTint } from "./chat-soul.ts";
import { DockSwitch } from "./dock-switch.tsx";
import { useGlobalChat } from "./global-chat.tsx";
import { OverLog } from "./over-log.tsx";
import { readingStyles, threadTop } from "./reading.stylex.ts";

// Grasp's chat open (global-chat.tsx), in the frame's panels
// (frame/panels): docked beside the page or floating over it as a window,
// full screen over the page, and back, as #2503 has it. Full screen it is a
// chat's own page with no bar: the same column (`chatColumn`), under a
// calm room as tall as the page's bar, with only the head's buttons at its
// end (head.tsx). The panels move it,
// size it and dock it (drag it to the end edge, or pull the docked head out
// to float it); where it is is kept (chat-layout.ts). Its head: the chat's
// name, renamed where it stands, full screen, and "…" with the switch, the
// chat's own page, a new chat and the chat's own menu; then Close. Then the
// thread, and the box to ask in, which takes the cursor as the chat opens.
// Escape closes it, and the cursor goes back to what opened it
// (frame/panels/focus-return.ts).

const BESIDE_CORNER = "@container chat-panel (width >= 64rem)";

const panelStyles = stylex.create({
  // The chat in the panels: its head, its thread, its box.
  content: {
    overflow: "clip",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // The conversation at the body's whole height, so the thread keeps its
  // own scroll.
  whole: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
  },
  // Full screen, leave the corner buttons their row only while they
  // would otherwise overlap the reading column. Beside it the thread runs up
  // to the card's edge.
  expanded: { containerType: "inline-size", containerName: "chat-panel" },
  barless: {
    paddingBlockStart: { default: size.appShellBar, [BESIDE_CORNER]: 0 },
    [threadTop.room]: { default: "0px", [BESIDE_CORNER]: space["6"] },
  },
  underHead: { [threadTop.room]: space["2"] },
  // What goes up goes under the line of what stands over the thread, there once
  // something has: docked and full screen, the frame draws none.
  underLine: {
    boxShadow: {
      default: "none",
      ":has([data-scrollable~=start])": `0 calc(-1 * ${size.hairline}) 0 0 ${colors.sidebarCardBorder}`,
    },
  },
});

/** "New chat" as an item of the head's menu, once a chat is open. */
const useFreshItem = (): DropdownMenuMoreItem[] => {
  const { t } = useLingui();
  const { chatId, slot } = useGlobalChat();
  return chatId === undefined
    ? []
    : [
        {
          label: t`New chat`,
          icon: PencilIcon,
          onSelect: () => {
            // A subject's slot would find the chat that last worked on it
            // again: it starts afresh instead.
            if (slot === "chat") {
              setActiveChat(undefined, slot);
            } else {
              startAfresh(slot);
            }
          },
        },
      ];
};

/** What every head of the chat's panel takes, whatever is open in it. */
interface HeadProps {
  expanded: boolean;
  menu: readonly DropdownMenuMoreItem[];
  /**
   * The chat's name, a PanelTitle itself, so the head offers Rename in
   * its menu where the title takes `onRename`.
   */
  title: ReactNode;
}

/**
 * The panels' head: the chat's name (renamed where it stands), full
 * screen, the "…" with the head's own items and ours, and close.
 */
const Head = ({ expanded, menu, title }: HeadProps) => {
  const { chatId } = useGlobalChat();
  return (
    <PanelHead
      expanded={expanded}
      menu={menu}
      onExpandedChange={expandChat}
      onClose={closeChat}
      // A chat not made yet has no page until its first question. The
      // router's link, so opening it doesn't load the app anew.
      {...(chatId === undefined
        ? {}
        : { pageRender: <Link {...chatLink(chatId)} /> })}
      title={title}
    />
  );
};

/** The head of an open chat: its own menu after "New chat", and the delete's dialog. */
const OpenChatHead = ({
  chat,
  expanded,
  fresh,
}: {
  chat: ChatSummary;
  expanded: boolean;
  fresh: readonly DropdownMenuMoreItem[];
}) => {
  const { sourceNames, retitle, soul } = useGlobalChat();
  const { actions, dialog } = useChatMenu({ chat, soul, sourceNames });
  const {
    onRename: handleRename,
    maxLength,
    errorText,
  } = useRenameChat(chat.id, retitle);
  return (
    <>
      <Head
        expanded={expanded}
        menu={[...fresh, ...actions]}
        title={
          soul === undefined ? (
            <PanelTitle
              onRename={handleRename}
              renameErrorText={errorText}
              renameMaxLength={maxLength}
            >
              {chat.title}
            </PanelTitle>
          ) : (
            <PanelTitle>{soul.name}</PanelTitle>
          )
        }
      />
      {dialog}
    </>
  );
};

/** The panel's head, for a chat not made yet or the open one. */
const PanelHeadOfChat = ({ expanded }: { expanded: boolean }) => {
  const { t } = useLingui();
  const { summary, soul } = useGlobalChat();
  const fresh = useFreshItem();
  const pin = usePinItem(soul);
  return summary === undefined ? (
    <Head
      expanded={expanded}
      menu={[...fresh, ...pin]}
      title={<PanelTitle>{soul?.name ?? t`New chat`}</PanelTitle>}
    />
  ) : (
    // Its own for each chat: a delete opened for one is never another's.
    <OpenChatHead
      chat={summary}
      expanded={expanded}
      fresh={fresh}
      key={summary.id}
    />
  );
};

/**
 * The brain's open questions, on the brain's pages, as the brain page read
 * them (routes/_shell.brain.tsx), to answer or have asked about; the brain
 * is read again when one was.
 */
const BrainGaps = ({ inColumn }: { inColumn: boolean }) => {
  const router = useRouter();
  const { identity } = useRouteContext({ from: "/_shell" });
  const brain = useMatch({ from: "/_shell/brain", shouldThrow: false });
  const loaded = brain?.loaderData;
  if (loaded?.state !== "ready") {
    return null;
  }
  return (
    <BrainQuestions
      gaps={loaded.data.workspace.gaps}
      identity={identity}
      inColumn={inColumn}
      onChanged={() => {
        void router.invalidate();
      }}
    />
  );
};

/** Puts the cursor in the box, never away from a dialog or menu that has it now. */
const focusBoxIn = (body: HTMLElement | null) => {
  const elsewhere = document.activeElement?.closest(
    '[role="dialog"], [role="alertdialog"], [role="menu"]'
  );
  if (elsewhere === null || elsewhere === undefined) {
    boxOf(body)?.focus();
  }
};

/**
 * The panel's conversation. The panel follows the person to every page,
 * closed on most, so leaving a chat for one mounts all of that chat again
 * out of sight. Closed, it is drawn after the page, in a render that gives
 * way to anything else, so the page never waits for it, and it is there
 * already when the panel opens. Opened before that, it is drawn at once: an
 * answer still coming in can keep such a render from ending.
 */
const PanelConversation = (props: ComponentProps<typeof ChatConversation>) => {
  const { seen } = props;
  const pageDrawn = useDeferredValue(true, false);
  return seen || pageDrawn ? <ChatConversation {...props} /> : null;
};

/**
 * The open chat's body: its thread, the brain's questions on its pages,
 * and the box, which takes the cursor as the chat opens or moves.
 */
const Body = ({ open, expanded }: { open: boolean; expanded: boolean }) => {
  const body = useRef<HTMLDivElement>(null);
  const chat = useGlobalChat();
  const { summary, words, asks } = chat;
  // Escape closes it.
  const onEscape = useEffectEvent(() => {
    closeChat();
  });
  // Each time it opens: never away from a dialog or menu that has the
  // cursor now, such as the chats window just opened.
  useEffect(() => {
    if (open) {
      focusBoxIn(body.current);
    }
  }, [open]);
  // Each time the page asks in it again (`useAskInChat`), open already or
  // not: the person is at the question, to read and send it. Asks made
  // before it was drawn are its opening's, not a new one.
  const asked = useRef(asks);
  useEffect(() => {
    if (asks > asked.current) {
      asked.current = asks;
      focusBoxIn(body.current);
    }
  }, [asks]);
  // While open, the whole chat is a layer in UI SDK's stack, as Damsko's
  // menus, pickers, popovers and dialogs are: Escape goes to the topmost
  // layer alone, so whatever was opened in the chat closes first, and the
  // chat only once nothing of its own is open on top. An Escape pressed
  // outside it is not its own.
  useEffect(() => {
    const panels =
      body.current?.closest<HTMLElement>("[data-slot=app-shell-panels]") ??
      null;
    if (!open || panels === null) {
      return () => {
        // Nothing was bound.
      };
    }
    return bindLayer(panels, {
      onDismiss: (reason, event) => {
        if (
          reason === "escape-key" &&
          event.target instanceof Node &&
          panels.contains(event.target)
        ) {
          onEscape();
        }
      },
    });
  }, [open]);
  return (
    <div
      ref={body}
      {...stylex.props(
        panelStyles.body,
        expanded ? panelStyles.barless : panelStyles.underHead
      )}
    >
      {/* The conversation, named by its chat; full screen, in the chat's
          column, as on its own page, the thread over the box. */}
      <section
        aria-label={summary?.title ?? words.title}
        {...stylex.props(
          panelStyles.body,
          panelStyles.underLine,
          soulTint(chat.soul)
        )}
      >
        <DockSwitch inColumn={expanded} />
        <OverLog
          foot={
            <div
              {...stylex.props(
                chatColumn.foot,
                expanded && readingStyles.column
              )}
            >
              <BrainGaps inColumn={expanded} />
              {/* The panel stays while it is closed: nothing listens from it then. */}
              <ChatFooter chat={chat} inColumn={expanded} listening={open} />
            </div>
          }
        >
          <PanelBody fill inset={!expanded}>
            <div {...stylex.props(panelStyles.whole)}>
              <PanelConversation
                chat={chat}
                compact={!expanded}
                focusBox={() => {
                  boxOf(body.current)?.focus();
                }}
                // Each chat opened here opens afresh (unread.ts).
                key={chat.chatId}
                renderOver={(about) => (
                  <ChatOverDocument {...about} chat={chat} />
                )}
                // The panel stays while it is closed: nobody reads it then.
                seen={open}
              />
            </div>
          </PanelBody>
        </OverLog>
      </section>
    </div>
  );
};

/** The open chat as the panels hold it: its head, its thread and its box. */
export const ChatPanel = () => {
  const { t } = useLingui();
  const { stage } = useGlobalChat();
  const { expanded } = useChatLayout();
  return (
    // A landmark of its own, as the chat beside a page always was: the
    // way to it for a screen reader, whatever its head says.
    <section
      data-slot="chat-panel"
      data-open={stage.card || undefined}
      aria-label={t`Chat`}
      {...stylex.props(panelStyles.content, expanded && panelStyles.expanded)}
    >
      <PanelHeadOfChat expanded={expanded} />
      <Body expanded={expanded} open={stage.card} />
    </section>
  );
};

/** What the frame's panels need of Grasp's chat. */
export interface ChatPanels {
  /** The chat, wherever it may show on this page, open or not; null where it may not. */
  panels: ReactNode;
  /** Whether it is open beside or over the page. */
  open: boolean;
  /** Opens and closes it from the card's own button, at every width. */
  onOpenChange: (open: boolean) => void;
  /** How wide the chat is, in pixels. */
  width: number;
  onWidthChange: (width: number) => void;
  minWidth: number;
  maxWidth: number;
  /** Docked beside the page, or floating over it. */
  placement: PanelPlacement;
  /** Moves it between the two; undefined where this page allows only one. */
  onPlacementChange: ((placement: PanelPlacement) => void) | undefined;
  /** Where the floating chat was moved; undefined until it was. */
  position: PanelPosition | undefined;
  onPositionChange: (position: PanelPosition) => void;
  /** How tall the floating chat was made; undefined until it was. */
  height: number | undefined;
  onHeightChange: (height: number) => void;
  /** Whether it covers the page, full screen. */
  covered: boolean;
  /**
   * Whether its move in or out of full screen is drawn by its own view
   * transition now (chat-layout.ts `expandChat`).
   */
  morph: boolean;
  /** Closes the chat. */
  onClose: () => void;
  onExpand: () => void;
}

/** Grasp's chat for the frame's panels: where it is, how large, and how to move, size and close it. */
export const useChatPanels = (): ChatPanels => {
  const { stage, presence, roomBeside, available } = useGlobalChat();
  const layout = useChatLayout();
  const morph = useChatMorphing();
  const openHere = useOpenChat();
  // Where the page allows both, and there is room beside it (not a phone).
  const movable =
    roomBeside && allows(presence, "docked") && allows(presence, "floating");
  return {
    // Given wherever it may show, so the card's own button stands there
    // open or closed, a way back to a closed chat at every width.
    panels: available ? <ChatPanel /> : null,
    open: stage.card,
    onOpenChange: (open) => {
      if (open) {
        openHere();
      } else {
        closeChat();
      }
    },
    width: layout.width,
    onWidthChange: resizeChat,
    minWidth: chatWidth.min,
    maxWidth: chatWidth.max,
    placement: stage.placement,
    onPlacementChange: movable
      ? (placement) => {
          openChat(placement);
        }
      : undefined,
    position: layout.position ?? undefined,
    onPositionChange: moveChat,
    height: layout.height ?? undefined,
    onHeightChange: heightenChat,
    covered: stage.card && layout.expanded,
    morph,
    onClose: closeChat,
    onExpand: () => {
      expandChat(true, { resetWidth: true });
    },
  };
};
