import type {
  ChatMake,
  ChatPlanStanding,
  ChatWaits,
} from "@grasp-os/shared/chat";
import type { OfferedModels } from "@grasp-os/shared/models";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { useLingui } from "@lingui/react/macro";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";

import { readUnlessFresh, useFrameRead, useKept } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { isShortcut } from "../shortcuts.ts";
import { useCore } from "../use-core.ts";
import {
  setActiveChat,
  showSlot,
  useActiveChat,
  useShownMake,
  useShownName,
  useShownSlot,
} from "./active-chat.ts";
import type { ChatSlot } from "./active-chat.ts";
import {
  choosePlanMode,
  closePlan,
  planComment,
  usePlanChoice,
} from "./app-plan.ts";
import type { AskOffer } from "./ask-offer.tsx";
import { pendingAsk } from "./asked-questions-data.ts";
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
import { useStarting } from "./chat-starts.ts";
import {
  newAgentSlot,
  newAppSlot,
  slotOf,
  subjectOf,
  subjectWords,
  useSubjectChat,
} from "./chat-subject.ts";
import { useFollowedChat } from "./chat-watch.ts";
import { boxOff } from "./composer.tsx";
import type { BoxPlan } from "./composer.tsx";
import type { ChatView } from "./follow-chat.ts";
import type { BoxMention } from "./mentions.tsx";
import { usePending } from "./pending-question.ts";
import type { SourceName } from "./sources.tsx";
import { useAsk } from "./use-ask.ts";
import type { AskOptions } from "./use-ask.ts";

/** Narrower than this, a phone or a narrow window: the chat stands docked, never floating. */
const narrowQuery = "(max-width: 767px)";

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
// their list, as on Chat. Closed, only the opener shows
// (chat-edge.tsx on desktop, chat-toggle.tsx on narrow or touch screens);
// open, a panel docked beside the
// page or floating over it (chat-panel.tsx, laid out by chat-layout.ts,
// shown as chat-stage.ts says). The chat and what is typed
// in its box are held here, once, for the whole shell, so they stay as the
// chat opens, closes or moves, and as the person moves between pages.
//
// Where it may show is each page's to say (chat-presence.ts): not at all
// on Chat's start or a chat's own page (chat-page.tsx), which are where to
// ask, and the panel doesn't follow the person off them. What it is about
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
  | { why: "read"; offline: boolean; text: string };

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
    ? { why: "read", offline: models.state === "offline", text }
    : undefined;
};

/** What the chat is called and says. */
interface ChatWords {
  title: string;
  placeholder: string;
}

/**
 * Where the chat may show on this page (chat-presence.ts): docked beside
 * a page about a subject (chat-subject.ts), as part of it, whatever its
 * route says for anyone who isn't building there.
 */
const usePresenceHere = (): ChatPresence => {
  const presence = useChatPresence();
  const about = subjectOf(useShownSlot());
  return about === undefined ? presence : chatPresence.docked;
};

/**
 * What the chat says: about the page's subject, what that subject's kind
 * says (chat-subject.ts); anywhere else, Grasp's own words.
 */
const useChatWords = (): ChatWords => {
  const { t, i18n } = useLingui();
  const slot = useShownSlot();
  if (slot === newAppSlot) {
    return { title: t`New app`, placeholder: t`Describe your app` };
  }
  if (slot === newAgentSlot) {
    return { title: t`New agent`, placeholder: t`Tell your agent what to do` };
  }
  const subject = subjectOf(slot);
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

const askOptions = (
  make: ChatMake | undefined,
  subject: ChatSubject | undefined,
  { on, kept, settling }: PlanNow
): AskOptions | undefined => {
  if (make !== undefined) {
    return { make };
  }
  return subject === undefined
    ? undefined
    : { subject, planMode: on && !kept && !settling };
};

/** An App's chat's plan, as the chat's box, thread and the App's page act on it. */
export interface ChatPlan {
  /** The App the chat builds. */
  appId: string;
  /** Whether its questions go in Plan mode now. */
  on: boolean;
  /** Where its latest plan stands, as core keeps it; null for none. */
  standing: ChatPlanStanding | null;
  /**
   * Approves the plan: out of Plan mode, the agent builds it. Why not goes
   * to `report`, or to the chat's box without one.
   */
  approve: (report?: (reason: string) => void) => Promise<boolean>;
  /** Asks the agent to change the plan where it says `quote`, as `comment` says. */
  comment: (quote: string, comment: string) => Promise<boolean>;
}

/** Whether the box holds nothing of the person's: no words, mentions or files. */
const isEmptyDraft = ({
  text,
  mentions,
  files,
  inlineFiles,
}: {
  text: string;
  mentions: readonly unknown[];
  files: readonly unknown[];
  inlineFiles?: readonly unknown[];
}): boolean =>
  text.trim() === "" &&
  mentions.length === 0 &&
  files.length === 0 &&
  (inlineFiles?.length ?? 0) === 0;

/** An App's chat's mode and plan, as core has them, or as its first question will. */
interface PlanNow {
  /** The App; none for a chat about nothing, or a workflow. */
  appId: string | undefined;
  on: boolean;
  standing: ChatPlanStanding | null;
  /** Whether core has the chat, and so its mode. */
  kept: boolean;
  /**
   * Whether core has a chat it hasn't told of yet: its mode isn't known, so
   * nothing turns it on or off, and its questions say nothing of it.
   */
  settling: boolean;
}

/**
 * The plan of chat `chatId`, in `slot`, on the page of `about`: in a chat
 * about an App, wherever it shows, what core says of it (`view.binding`);
 * before anything is asked in one, the person's choice for its first
 * question, on the App's page. None in a chat about something else, or
 * nothing, which has no mode.
 */
const usePlanNow = (
  slot: ChatSlot,
  about: ChatSubject | undefined,
  chatId: string | undefined,
  { binding, loaded, messages }: ChatView
): PlanNow => {
  const chosen = usePlanChoice(slot);
  const starting = useStarting(chatId);
  const asking = usePending(chatId) !== undefined;
  if (binding?.about?.kind === "app") {
    return {
      appId: binding.about.id,
      on: binding.mode === "plan",
      standing: binding.plan,
      kept: true,
      settling: false,
    };
  }
  const told = loaded && binding !== undefined;
  const settling = chatId !== undefined && !starting && !told;
  // Asked already, and about nothing, or a workflow.
  const asked =
    told && ((binding.about ?? null) !== null || messages.length > 0);
  const appId = about?.kind === "app" && !asked ? about.id : undefined;
  return {
    appId,
    // Until core tells of the chat this tab just started, as it was asked.
    on: appId !== undefined && chosen === true && (!settling || asking),
    standing: null,
    kept: false,
    settling,
  };
};

type Asking = ReturnType<typeof useAsk>;

/**
 * App `appId`'s plan in its chat `chatId` (`ChatPlan`): approved with
 * `approval`'s words, the plan closed over the preview; commented on in
 * Plan mode, with the words quoted. None outside an App's chat, nor before
 * its mode is known.
 */
const chatPlanOf = ({
  chatId,
  now: { appId, on, standing, settling },
  asking: { ask, approve },
  approval,
}: {
  chatId: string | undefined;
  now: PlanNow;
  asking: Asking;
  approval: string;
}): ChatPlan | undefined =>
  appId === undefined || settling
    ? undefined
    : {
        appId,
        on,
        standing,
        approve: async (report) => {
          if (chatId === undefined || standing === null) {
            return false;
          }
          const approved = await approve(chatId, standing, approval, report);
          if (approved) {
            closePlan(appId);
          }
          return approved;
        },
        comment: async (quote, comment) =>
          await ask(planComment(quote, comment), [], [], "action", true),
      };

/**
 * The box, with Plan in its row in an App's chat (`plan`) to turn Plan mode
 * on and off: in the chat itself once core has it (`kept`), else for the
 * question that starts it; neither while its mode isn't known (`settling`).
 */
const withPlanToggle = <C extends object>(
  composer: C,
  { appId, on, kept, settling }: PlanNow,
  slot: ChatSlot,
  chatId: string | undefined,
  setMode: Asking["setMode"]
): C & { plan?: BoxPlan } =>
  appId === undefined
    ? composer
    : {
        ...composer,
        plan: {
          on,
          disabled: settling,
          onToggle: () => {
            if (kept && chatId !== undefined) {
              void setMode(chatId, on ? "default" : "plan");
            } else if (!settling) {
              choosePlanMode(slot, !on);
            }
          },
        },
      };

const useGlobalChatValue = () => {
  const { t } = useLingui();
  const presence = usePresenceHere();
  const available = presence.placements.length > 0;
  // Read once for every page, not again as the person moves between them,
  // and on a chat's own page too, where the panel has no place.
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
  const make = useShownMake();
  const { view, failure, gone } = useFollowedChat(chatId);
  // Plan mode, in an App's chat alone (app-plan.ts).
  const planNow = usePlanNow(slot, subject.about, chatId, view);
  const asking = useAsk(
    chatId,
    offered?.models,
    offered?.efforts,
    slot,
    askOptions(make, subject.about, planNow)
  );
  const { composer, ask, box, sendNow, continueTurn, askAgain } = asking;
  const plan = chatPlanOf({
    chatId,
    now: planNow,
    asking,
    approval: t`Approved. Build it as planned.`,
  });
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
  // About the page's subject, it opens and closes as anywhere else: where
  // the person last left it (chat-layout.ts), docked beside the page.
  const about = slot === newAppSlot || subjectOf(slot) !== undefined;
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
  // A question asked from the page (`useAskInChat`) while the box held a
  // draft: offered above that box, the newest only, until added or let
  // go. It is that draft's alone: once the box shows another chat's draft
  // (another chat, or another page's subject), or the draft is gone (sent,
  // or cleared by the person), the offer goes.
  const [offeredAsk, setOfferedAsk] = useState<Asked>();
  if (
    offeredAsk !== undefined &&
    (offeredAsk.box !== box ||
      offeredAsk.slot !== slot ||
      isEmptyDraft(composer))
  ) {
    setOfferedAsk(undefined);
  }
  // Each ask from the page, counted: the chat shows its box for it, even
  // over questions that wait for the person (`AskOrCompose`'s `reveal`).
  const [asks, setAsks] = useState(0);
  return {
    chatId,
    view,
    failure,
    /** Before anything is asked: a chat not made yet, or one made empty. */
    empty: chatId === undefined || (view.loaded && view.messages.length === 0),
    // In an App's chat, the box turns Plan mode on and off.
    composer: withPlanToggle(composer, planNow, slot, chatId, asking.setMode),
    /** The App's plan, in its chat; none in any other. */
    plan,
    /** A question asked from the page, offered above a box that held a draft. */
    offeredAsk,
    /** Offers a question above the box, or takes the offer away. */
    setOfferedAsk,
    /** How many times the page asked in the chat: each shows the box. */
    asks,
    /** Counts one more ask from the page. */
    asked: () => {
      setAsks((count) => count + 1);
    },
    /** Which draft the box shows, which starts its editor afresh. */
    box,
    ask,
    /** Asks its last question again, as Try again does. */
    askAgain,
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
    /** Where the chat may show on this page. */
    presence,
    /** Whether the chat is on this page at all. */
    available,
    /** Whether it is open here: where it was put, if this page allows that. */
    open,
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

/**
 * A question to start in the chat: its words, the mentions among them,
 * its short name (a card's title), and the box and slot it was offered in.
 */
interface Asked {
  text: string;
  label: string;
  mentions: readonly BoxMention[] | undefined;
  box: number;
  slot: ChatSlot;
}

/**
 * Whether the chat can't be asked anything yet: models read, and none to
 * name, as the box itself says (`boxOff`).
 */
const noProviderIn = ({ offered, composer }: GlobalChat): boolean =>
  boxOff(offered, composer.model);

export type GlobalChat = ReturnType<typeof useGlobalChatValue>;

/**
 * The question offered above the chat's box, for the box to show: added
 * after the person's own words (and their mentions after theirs), never in
 * their place; gone once added or let go. None while nothing is offered.
 */
export const askOfferOf = (chat: GlobalChat): AskOffer | undefined => {
  const { offeredAsk: offered, setOfferedAsk: setOffered, composer } = chat;
  if (offered === undefined || noProviderIn(chat)) {
    return undefined;
  }
  return {
    text: offered.text,
    label: offered.label,
    onAdd: () => {
      const own = composer.text.trimEnd();
      if (offered.mentions !== undefined) {
        composer.onMentions([...composer.mentions, ...offered.mentions]);
      }
      composer.onText(own === "" ? offered.text : `${own}\n\n${offered.text}`);
      setOffered(undefined);
    },
    onDismiss: () => {
      setOffered(undefined);
    },
  };
};

const GlobalChatContext = createContext<GlobalChat | null>(null);

/** Grasp's one chat, as its panel and Chat's pages show it. */
export const useGlobalChat = (): GlobalChat => {
  const chat = use(GlobalChatContext);
  if (chat === null) {
    throw new Error("useGlobalChat must be used within a GlobalChatProvider.");
  }
  return chat;
};

/** A starter can still open a chat page outside the frame's chat provider. */
export const useStarterChat = () => {
  const chat = use(GlobalChatContext);
  const core = useCore();
  const models = useKept(core, offeredModels);
  const standalone = chat === null;
  useEffect(() => {
    if (standalone) {
      void readUnlessFresh(core, offeredModels);
    }
  }, [core, standalone]);
  return {
    canDock: chat?.slot === "chat" && allows(chat.presence, "docked"),
    offered: models?.state === "ready" ? models.data : undefined,
    modelsUnavailable: useModelsUnavailable(models),
    retry: chat?.retry,
  };
};

/**
 * Starts a question in Grasp's chat: `text` in its box, to finish and send,
 * and the chat open where this page has it, its box shown; `label` its
 * short name (a card's title, a prompt's words); with `mentions`, each a
 * token where its `@` and name stand in `text`. A box that holds the
 * person's own draft (words, mentions or files) keeps it: the question is
 * offered above the box instead (`askOfferOf`), to add after their words,
 * so neither is lost. With no AI provider the chat only opens, saying so,
 * and nothing of the box's changes. None where the chat isn't on the
 * page, and never outside the chat's provider.
 */
export const useAskInChat = ():
  | ((text: string, label: string, mentions?: readonly BoxMention[]) => void)
  | undefined => {
  const chat = use(GlobalChatContext);
  if (chat === null || !chat.available) {
    return undefined;
  }
  return (text, label, mentions) => {
    openChat(chat.placement);
    if (noProviderIn(chat)) {
      return;
    }
    chat.asked();
    const { composer } = chat;
    if (isEmptyDraft(composer)) {
      if (mentions !== undefined) {
        composer.onMentions(mentions);
      }
      composer.onText(text);
      chat.setOfferedAsk(undefined);
    } else {
      chat.setOfferedAsk({
        text,
        label,
        mentions,
        box: chat.box,
        slot: chat.slot,
      });
    }
  };
};

/**
 * The chat open in front of the person beside or over the page, if any;
 * none while it is closed, and never outside the chat's provider.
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
 * the chat is; none outside the chat's provider.
 */
export const useChatToggles = (): boolean => {
  const chat = use(GlobalChatContext);
  return chat !== null && chat.available;
};

/**
 * Whether this viewport and page open the chat from the right edge rather than
 * a top-right corner button (`mode`), and whether the edge opener is shown now
 * (`available`, only while closed). Uses a single `matchMedia` subscription.
 */
export const useChatEdge = (): { mode: boolean; available: boolean } => {
  const chat = use(GlobalChatContext);
  const hover = useMatches("(hover: hover) and (pointer: fine)");
  const mode =
    hover &&
    chat !== null &&
    chat.available &&
    chat.roomBeside &&
    allows(chat.presence, "docked");
  return { mode, available: mode && !chat.open };
};

/** Whether anything in `waits` still waits for the person's decision (not already being sent or decided). */
const hasWaiting = (waits: ChatWaits | undefined): boolean =>
  waits?.waiting.some((each) =>
    each.kind === "step"
      ? each.item.calls.some(({ state }) => state === "waiting")
      : true
  ) ?? false;

/**
 * Has Grasp's chat be about `subject`, called `name`, while the calling
 * page is open: that subject's chat, in its slot (chat-subject.ts); the
 * person's own again after. None for a page about something the person
 * doesn't build (no subject). Answers that chat, once its slot holds it,
 * and nothing of the chat it showed before: its ID,
 * whether its agent works on it (`running`), checks it too (`busy`), or
 * waits for the person's approval or answer (`waiting`),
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
  const waiting =
    ours && (hasWaiting(chat.view.waits) || chat.asking !== undefined);
  return {
    chatId: ours ? chat.chatId : undefined,
    running,
    busy: running || (ours && chat.view.checking),
    waiting,
    worked: chat.view.worked,
    title: ours ? chat.summary?.title : undefined,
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
    if (chat.open) {
      closeChat();
    } else {
      openHere();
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
