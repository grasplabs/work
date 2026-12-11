import type {
  ChatMake,
  ChatMakeKind,
  ChatToolEvent,
} from "@grasp-os/shared/chat";
import type { OfferedModels } from "@grasp-os/shared/models";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { useLingui } from "@lingui/react/macro";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";

import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { isShortcut } from "../shortcuts.ts";
import {
  setActiveChat,
  showSlot,
  useActiveChat,
  useShownName,
  useShownSlot,
} from "./active-chat.ts";
import type { ChatSlot } from "./active-chat.ts";
import { pendingAsk } from "./asked-questions.tsx";
import { useChatBuilds } from "./builds.tsx";
import { readChatNames, useChatSummary } from "./chat-details.ts";
import type { ChatNames } from "./chat-details.ts";
import { closeChat, openChat, useChatLayout } from "./chat-layout.ts";
import {
  allows,
  chatPresence,
  placementOn,
  useChatPresence,
  useOpenChat,
} from "./chat-presence.ts";
import type { ChatPresence } from "./chat-presence.ts";
import { stageOf } from "./chat-stage.ts";
import {
  makeOf,
  makeSlotOf,
  makeWords,
  slotOf,
  subjectOf,
  subjectWords,
  useSubjectChat,
} from "./chat-subject.ts";
import { useFollowedChat } from "./chat-watch.ts";
import type { BoxMention } from "./mentions.tsx";
import { useNoRoomBeside } from "./room-beside.ts";
import type { SourceName } from "./sources.tsx";
import { useAsk } from "./use-ask.ts";
import type { AskOptions } from "./use-ask.ts";

/** Narrower than this, a phone or a narrow window: the chat stands docked, never floating. */
const narrowQuery = "(max-width: 767px)";

/**
 * App shell's narrow shell (its `width < 40rem`), a phone: docked, the chat
 * covers the whole page, so a page about a subject shows itself first.
 */
const phoneQuery = "(width < 40rem)";

/** Whether the window matches `query` now, followed as it changes; never on the server. */
const useMatches = (query: string): boolean =>
  useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener("change", onChange);
      return () => {
        list.removeEventListener("change", onChange);
      };
    },
    () => matchMedia(query).matches,
    () => false
  );

// Grasp's one chat, on every page: the person's open chat
// (active-chat.ts), so what is asked anywhere goes on there and shows in
// their list, as on Chat. Closed, it is an idle bar at the foot of the page
// (chat-bar.tsx); open, a panel docked beside the page or floating over it
// (chat-panel.tsx, laid out by chat-layout.ts, shown as chat-stage.ts
// says). The chat and what is typed
// in its box are held here, once, for the whole shell, so they stay as the
// chat opens, closes or moves, and as the person moves between pages.
//
// Where it may show is each page's to say (chat-presence.ts): not at all
// on Chat's start or a chat's own page (chat-page.tsx), which are where to
// ask, and the dock doesn't follow the person off them. What it is about
// is each page's to say too (chat-subject.ts): an App's workspace has the
// chat that builds the App, a workflow's page the one that draws it,
// docked beside them.

/** The models a question may name, as core lists them, with their efforts. */
export const offeredModels: FrameRead<Loaded<OfferedModels>> = {
  name: "offered-models",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.chats.offered()),
};

/** The chat's names, as core says them. */
const chatNames: FrameRead<Loaded<ChatNames>> = {
  name: "chat-names",
  read: readChatNames,
};

/** Why nothing can be asked yet: no AI provider, or the models unreadable. */
export type ModelsUnavailable =
  | { why: "provider" }
  | { why: "read"; text: string };

/**
 * Why nothing can be asked yet, if that is so: the models are what a
 * question names. None offered means no AI provider to call yet, or none
 * of its models chosen.
 */
const useModelsUnavailable = (
  models: Loaded<OfferedModels> | undefined
): ModelsUnavailable | undefined => {
  const { i18n } = useLingui();
  if (models === undefined || models.state === "ready") {
    return models?.state === "ready" && models.data.models.length === 0
      ? { why: "provider" }
      : undefined;
  }
  const text = notLoadedText(models, i18n);
  return models.state !== "missing" && text !== undefined
    ? { why: "read", text }
    : undefined;
};

/** What the chat is called and says. */
interface ChatWords {
  title: string;
  placeholder: string;
}

/**
 * Whether `slot` is a page's own chat, docked beside it as part of it: a
 * subject's (chat-subject.ts), or one making something new there
 * (`makeSlotOf`, New app).
 */
const pagesOwn = (slot: ChatSlot): boolean =>
  subjectOf(slot) !== undefined || makeOf(slot) !== undefined;

/**
 * Where the chat may show on this page (chat-presence.ts): docked beside
 * a page about a subject (chat-subject.ts), or one making something new,
 * as part of it, whatever its route says for anyone who isn't building
 * there; on a `phone`, its bar there too, to open it by.
 */
const usePresenceHere = (): ChatPresence => {
  const presence = useChatPresence();
  return pagesOwn(useShownSlot()) ? chatPresence.docked : presence;
};

/**
 * What the chat says: about the page's subject, what that subject's kind
 * says (chat-subject.ts); anywhere else, Grasp's own words.
 */
const useChatWords = (): ChatWords => {
  const { t, i18n } = useLingui();
  const slot = useShownSlot();
  const subject = subjectOf(slot);
  const make = makeOf(slot);
  if (make !== undefined) {
    const { title, placeholder } = makeWords[make.kind];
    return { title: i18n._(title), placeholder: i18n._(placeholder) };
  }
  if (subject !== undefined) {
    const { title, placeholder } = subjectWords;
    return {
      title: i18n._(title),
      placeholder: i18n._(placeholder),
    };
  }
  const title = t`Ask Grasp`;
  return {
    title,
    placeholder: title,
  };
};

/**
 * What each question asked in `slot` is about: its subject (chat-subject.ts),
 * named as its page names it; none for the person's own.
 */
const useQuestionSubject = (
  slot: ChatSlot
): { about: ChatSubject | undefined; name: string | undefined } => {
  const name = useShownName();
  const about = subjectOf(slot);
  return { about, name: about === undefined ? undefined : name };
};

/**
 * What each question asked in a slot goes with: the page's subject, or,
 * in a chat making something new (New app), what it makes, which its
 * first question starts the chat with, as Make something's does
 * (`ChatMake`); nothing for the person's own.
 */
const askOptionsOf = (
  about: ChatSubject | undefined,
  make: ChatMake | undefined
): AskOptions | undefined => {
  if (about !== undefined) {
    return { subject: about };
  }
  return make === undefined ? undefined : { make };
};

const useGlobalChatValue = () => {
  const phone = useMatches(phoneQuery);
  const presence = usePresenceHere();
  const available = presence.placements.length > 0;
  // Read once for every page, not again as the person moves between them,
  // and on a chat's own page too, where the dock has no place.
  const { value: models, readAgain } = useFrameRead(offeredModels);
  const modelsUnavailable = useModelsUnavailable(models);
  const offered = models?.state === "ready" ? models.data : undefined;
  const words = useChatWords();
  // The open chat of what this page is about (chat-subject.ts), or the
  // person's own; a subject's found from core while it has none.
  const slot = useShownSlot();
  const chatId = useActiveChat(slot);
  const finding = useSubjectChat(slot, chatId);
  // What each question is about: the page's subject, on the box's bar.
  const subject = useQuestionSubject(slot);
  const { view, failure, gone } = useFollowedChat(chatId);
  const { composer, ask, box, sendNow, continueTurn } = useAsk(
    chatId,
    offered?.models,
    offered?.efforts,
    slot,
    askOptionsOf(subject.about, makeOf(slot))
  );
  // Read once the chat's follow said what it worked on, never before.
  const builds = useChatBuilds(
    view.loaded ? chatId : undefined,
    view.running,
    view.worked
  );
  const { summary, retitle } = useChatSummary(chatId, view.running);
  // Core has no such chat (deleted, or not the person's): the next question
  // starts one, and a subject's is found again.
  useEffect(() => {
    if (chatId !== undefined && gone === true) {
      setActiveChat(undefined, slot);
    }
  }, [chatId, gone, slot]);
  const layout = useChatLayout();
  const roomBeside = !useMatches(narrowQuery);
  const noRoomBeside = useNoRoomBeside();
  // About the page's subject, or making something new there (New app), it
  // opens docked beside the page where there is room (chat-subject.ts), and can be closed and reopened like
  // anywhere else (×, ⌘J, Escape, or the top-right chat toggle). On a phone
  // or where the page has no room beside it docked (room-beside.ts), the
  // page shows first and the chat opens when the person asks.
  const about = pagesOwn(slot);
  const openedFor = useRef<ChatSlot | null>(null);
  useEffect(() => {
    if (!about) {
      openedFor.current = null;
      return;
    }
    if (!phone && !noRoomBeside && openedFor.current !== slot) {
      openedFor.current = slot;
      openChat();
    }
  }, [about, slot, phone, noRoomBeside]);
  const keptOpen = false;
  // A subject's page has it docked, wherever it was put elsewhere.
  const placement = about
    ? (placementOn(presence, layout.placement) ?? layout.placement)
    : layout.placement;
  const open = layout.open && allows(presence, placement);
  const stage = stageOf({
    available,
    open,
    placement,
    roomBeside,
  });
  const { value: names } = useFrameRead(chatNames);
  return {
    chatId,
    view,
    failure,
    /** Before anything is asked: a chat not made yet, or one made empty. */
    empty: chatId === undefined || (view.loaded && view.messages.length === 0),
    composer,
    /** Which draft the box shows, which starts its editor afresh. */
    box,
    ask,
    /** Has the agent take the questions queued behind its answer at once. */
    sendNow,
    /** Picks up the chat's last turn where it was cut off (`ChatView.cutOff`). */
    continueTurn,
    /** The Apps its agent builds, read as it writes them. */
    builds,
    /** The questions the chat's agent asked last, answered in the person's next message. */
    asking: pendingAsk(view.messages, view.running),
    /** The open chat's summary: its title, once core has said it. */
    summary,
    /** Shows a new name the person gave the open chat at once. */
    retitle,
    /** Where the chat may show on this page, and whether its bar does. */
    presence,
    /** Whether the chat is on this page at all. */
    available,
    /** Whether it is open here: where it was put, if this page allows that. */
    open,
    /** Whether it stays open here, about the page's subject: no closing it. */
    keptOpen,
    /** Whether there is room beside the page to dock into: not on a phone. */
    roomBeside,
    /** Where it opens, or is. */
    placement,
    /** What of it shows now. */
    stage,
    words,
    /** The tab's slot the chat is in: a subject's (chat-subject.ts), or the person's. */
    slot,
    /** While a subject's chat is found: why core gave none, and asking again. */
    finding,
    /** What each question is about, by name. */
    subject,
    modelsUnavailable,
    /** The models a question may name, with their efforts, once read. */
    offered,
    /** Where answers came from, by ID, for their sources. */
    sourceNames:
      names?.state === "ready"
        ? names.data.sourceNames
        : new Map<string, SourceName>(),
    /** Reads the models again, where core was out of reach or refused. */
    retry:
      models !== undefined && models.state !== "ready" ? readAgain : undefined,
  };
};

export type GlobalChat = ReturnType<typeof useGlobalChatValue>;

const GlobalChatContext = createContext<GlobalChat | null>(null);

/** Grasp's one chat, as the idle bar and the panel show it. */
export const useGlobalChat = (): GlobalChat => {
  const chat = use(GlobalChatContext);
  if (chat === null) {
    throw new Error("useGlobalChat must be used within a GlobalChatProvider.");
  }
  return chat;
};

/**
 * Asks Grasp's chat in the person's name, as its box would; none outside
 * the chat's provider (a page that couldn't load).
 */
export const useChatAsk = (): GlobalChat["ask"] | undefined =>
  use(GlobalChatContext)?.ask;

/**
 * Starts a question in Grasp's chat: `text` in its box, to finish and send,
 * and the chat open where this page has it; with `mentions`, each a token
 * where its `@` and name stand in `text`. None where the chat isn't on the
 * page, and never outside the chat's provider.
 */
export const useAskInChat = ():
  | ((text: string, mentions?: readonly BoxMention[]) => void)
  | undefined => {
  const chat = use(GlobalChatContext);
  if (chat === null || !chat.available) {
    return undefined;
  }
  return (text, mentions) => {
    if (mentions !== undefined) {
      chat.composer.onMentions(mentions);
    }
    chat.composer.onText(text);
    openChat(chat.placement);
  };
};

/**
 * The chat open in front of the person beside or over the page, if any;
 * none while it is closed to its bar, and never outside the chat's provider.
 */
export const useChatOpenBeside = (): string | undefined => {
  const chat = use(GlobalChatContext);
  return chat?.stage.card === true ? chat.chatId : undefined;
};

/**
 * Where the chat stands on this page: the chat's own, about the page's
 * subject too; the page's alone outside the chat's provider (a page that
 * couldn't load).
 */
export const useShownPresence = (): ChatPresence => {
  const chat = use(GlobalChatContext);
  const presence = useChatPresence();
  return chat?.presence ?? presence;
};

/**
 * Whether the card's own button may open and close the chat here: where
 * the chat is, and doesn't stay open about the page's subject (on a phone
 * it never does); none outside the chat's provider.
 */
export const useChatToggles = (): boolean => {
  const chat = use(GlobalChatContext);
  return chat !== null && chat.available && !chat.keptOpen;
};

/**
 * Has Grasp's chat be about `subject`, called `name`, while the calling
 * page is open: that subject's chat, in its slot (chat-subject.ts); the
 * person's own again after. None for a page about something the person
 * doesn't build (no subject). Answers that chat, once its slot holds it,
 * and nothing of the chat it showed before: its ID,
 * whether its agent works on it (`running`), or checks it too (`busy`),
 * how often its agent wrote drafts (`worked`), which reads the page again,
 * and what the person calls it, its chat's title, which the plan named.
 */
export const useChatAbout = (
  subject: ChatSubject | undefined,
  name: string
) => {
  const chat = useGlobalChat();
  const slot = subject === undefined ? undefined : slotOf(subject);
  useEffect(() => {
    if (slot === undefined) {
      return () => {
        // Not about the page's subject: the person's own chat stays.
      };
    }
    showSlot(slot, name);
    return () => {
      showSlot("chat");
    };
  }, [slot, name]);
  const ours = slot !== undefined && chat.slot === slot;
  const running = ours && chat.view.running;
  return {
    chatId: ours ? chat.chatId : undefined,
    running,
    busy: running || (ours && chat.view.checking),
    worked: chat.view.worked,
    title: ours ? chat.summary?.title : undefined,
  };
};

const emptyTools: readonly ChatToolEvent[] = [];

/**
 * Has Grasp's chat make something new of `kind` while the calling page is
 * open (New app, apps/new-app-workspace.tsx; New agent,
 * agents/new-agent.tsx): its own slot (`makeSlotOf`), docked beside the
 * page, whose first question starts the chat with what to make; the
 * person's own chat again after. Answers that chat, once its slot shows,
 * and nothing of the chat it showed before: its ID, whether its agent is
 * working (`running`), the tool calls it made (`tools`), what it builds
 * (`builds`), and its box, to fill in.
 */
export const useChatMaking = (kind: ChatMakeKind, name: string) => {
  const chat = useGlobalChat();
  const slot = makeSlotOf(kind);
  useEffect(() => {
    showSlot(slot, name);
    return () => {
      showSlot("chat");
    };
  }, [slot, name]);
  const ours = chat.slot === slot;
  return {
    /** Whether the chat shows this page's slot yet: its box is this page's. */
    ours,
    chatId: ours ? chat.chatId : undefined,
    running: ours && chat.view.running,
    tools: ours ? chat.view.tools : emptyTools,
    builds: ours ? chat.builds.builds : undefined,
    composer: ours ? chat.composer : undefined,
  };
};

/** The key that opens the chat, or closes it: ⌘J, or Ctrl J off a Mac. */
export const chatKey = "j";

/** Holds Grasp's one chat for the shell, and opens or closes it on ⌘J. */
export const GlobalChatProvider = ({ children }: { children: ReactNode }) => {
  const chat = useGlobalChatValue();
  const openHere = useOpenChat();
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(chat.available && isShortcut(event, chatKey))) {
      return;
    }
    event.preventDefault();
    if (!chat.open) {
      openHere();
    } else if (!chat.keptOpen) {
      closeChat();
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  return <GlobalChatContext value={chat}>{children}</GlobalChatContext>;
};
