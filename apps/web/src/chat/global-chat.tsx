import type { ChatPlanStanding, ChatWaits } from "@grasp-os/shared/chat";
import type { ChatMake } from "@grasp-os/shared/chat-plans";
import type { OfferedModels } from "@grasp-os/shared/models";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { useLingui } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { loadFromCore, notLoadedText } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { readUnlessFresh, useFrameRead, useKept } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { useMediaQuery } from "../hooks/use-media-query.ts";
import { isShortcut } from "../shortcuts.ts";
import {
  setActiveChat,
  showPage,
  showPageChat,
  showSlot,
  useActiveChat,
  useRestored,
  useShownMake,
  useShownPage,
  useShownSlot,
  useTellsViewing,
} from "./active-chat.ts";
import type { ChatSlot, PageStance, ShownPage } from "./active-chat.ts";
import { useChatBuilds } from "./builds.tsx";
import {
  choosePlanMode,
  closePlan,
  planComment,
  usePlanChoice,
} from "./cards/app-plan.ts";
import { chatNames, useChatSummary } from "./chat-details.ts";
import {
  closeChat,
  crowdedQuery,
  openChat,
  useChatLayout,
} from "./chat-layout.ts";
import type { ChatPlacement } from "./chat-layout.ts";
import {
  allows,
  placementOn,
  presenceOn,
  useChatPresence,
  useOpenChat,
} from "./chat-presence.ts";
import type { ChatPresence } from "./chat-presence.ts";
import { isRepairing } from "./chat-repairs.ts";
import { useChatSoul, useSoulIn } from "./chat-soul.ts";
import { stageOf } from "./chat-stage.ts";
import { useStart, useStarting } from "./chat-starts.ts";
import {
  isAbout,
  newAppSlot,
  newWorkflowSlot,
  slotOf,
  subjectOf,
  subjectWords,
  useHandedOver,
  useSubjectChat,
  workedOn,
} from "./chat-subject.ts";
import { isLive, useFollowedChat } from "./chat-watch.ts";
import type { AskOffer } from "./composer/ask-offer.tsx";
import { pendingAsk } from "./composer/asked-questions-data.ts";
import { boxOff } from "./composer/composer.tsx";
import type { BoxPlan, FindingChat } from "./composer/composer.tsx";
import {
  draftAt,
  giveNewDraft,
  isEmptyAt,
  useIsEmptied,
} from "./composer/drafts.ts";
import type { BoxMention } from "./composer/mentions.tsx";
import { useNotSent, usePending } from "./composer/pending-question.ts";
import { quoteOf, withQuote } from "./composer/quote.ts";
import { useAsk } from "./composer/use-ask.ts";
import type { AskOptions } from "./composer/use-ask.ts";
import { emptyView } from "./follow-chat.ts";
import type { ChatView } from "./follow-chat.ts";
import type { SourceName } from "./thread/sources.tsx";

/** Narrower than this, a phone or a narrow window: the chat stands docked, never floating. */
const narrowQuery = "(max-width: 767px)";

// Grasp's one chat, on every page: the person's open chat
// (active-chat.ts), so what is asked anywhere goes on there and shows in
// their list, as on Chat. Closed, only the opener shows
// (chat-edge.tsx on desktop, chat-toggle.tsx on narrow or touch screens);
// open, a panel docked beside the
// page or floating over it (chat-panel.tsx, laid out by chat-layout.ts,
// shown as chat-stage.ts says). The chat is held here, once, for the whole
// shell, so it stays as the chat opens, closes or moves, and as the person
// moves between pages. What is typed in its box stays too, in its draft
// (chat/composer/drafts.ts), which only the box reads (chat/composer/use-ask.ts
// `useBoxDraft`): the whole page is under this value, so nothing in it may
// change with a key.
//
// Where it may show is each page's to say (chat-presence.ts): not at all
// on Chat's start or a chat's own page (chat-page.tsx), which are where to
// ask, and the panel doesn't follow the person off them. What it is about
// is each page's to say too (chat-subject.ts): where an App or a workflow
// is built, the dock turns to the chat that builds it, with a way back to
// the person's own in its head; where it is only looked at or used, the
// person's own chat stays, told what they have open until they say not to.

/** The models a question may name, as core lists them, with their efforts. */
export const offeredModels: FrameRead<Loaded<OfferedModels>> = {
  name: "offered-models",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.chats.offered()),
};

/** Why nothing can be asked yet: no AI provider, or the models unreadable. */
export type ModelsUnavailable =
  | { why: "provider" }
  | { why: "personal"; text: string }
  | { why: "read"; offline: boolean; text: string };

/**
 * Why nothing can be asked yet, if that is so: the models are what a
 * question names. None offered means no AI provider to call yet, or none
 * of its models chosen.
 */
const useModelsUnavailable = (
  models: Loaded<OfferedModels> | undefined
): ModelsUnavailable | undefined => {
  const { i18n, t } = useLingui();
  if (models?.state === "ready" && models.data.personalUnavailable === true) {
    return {
      why: "personal",
      text: t`My AI is unavailable. Check Settings › My AI.`,
    };
  }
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
 * What the chat says: about the page's subject, what that subject's kind
 * says (chat-subject.ts); anywhere else, Grasp's own words.
 */
const useChatWords = (): ChatWords => {
  const { t, i18n } = useLingui();
  const slot = useShownSlot();
  if (slot === newAppSlot) {
    return { title: t`New app`, placeholder: t`Describe your app` };
  }
  if (slot === newWorkflowSlot) {
    return { title: t`New workflow`, placeholder: t`Describe your workflow` };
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
 * What a question asked now says the person has open, in their own chat
 * (`slot`) beside a page about something: that, until they say not to
 * (`tells`); nothing the chat is about already (`binding`), nor in a chat
 * with a Soul (`soulId`), who only answers and works on nothing here, nor in
 * a subject's own slot, whose questions say it themselves.
 */
const viewingOf = (
  slot: ChatSlot,
  page: ShownPage | undefined,
  tells: boolean,
  { binding }: ChatView,
  soulId: string | undefined
): ChatSubject | undefined => {
  if (slot !== "chat" || page === undefined || !tells || soulId !== undefined) {
    return undefined;
  }
  const about = workedOn(binding?.about);
  return about !== undefined && slotOf(about) === page.slot
    ? undefined
    : subjectOf(page.slot);
};

/**
 * Whether chat `chatId`, which core has no more (`gone`), is left: not
 * while a question that wasn't sent stands in its thread, which the person
 * can still take back from there.
 */
const useLeft = (
  chatId: string | undefined,
  gone: boolean | undefined
): boolean => useNotSent(chatId).length === 0 && gone === true;

/**
 * The chat of what the page is about, for who builds it, whichever one the
 * dock shows: in its slot, found from core while the tab has none, and
 * followed, so its page knows what its agent does. One the tab kept from
 * before the page loaded is none to show or ask in until core says it is
 * about it (`checking`); one that isn't, with nothing asked in it yet
 * either, is let go of, and its own found instead. On any other page, the
 * one the dock shows (`slot`).
 */
const useHomeChat = (slot: ChatSlot, page: ShownPage | undefined) => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const { userId } = identity;
  const home = page === undefined || page.at === "reading" ? slot : page.slot;
  const held = useActiveChat(home);
  const kept = useFollowedChat(held);
  // One this tab is still starting is about this: it was started here.
  const begun = useStarting(held);
  const unsure =
    useRestored(home) &&
    held !== undefined &&
    subjectOf(home) !== undefined &&
    !begun;
  // One with a question that wasn't sent was asked in here, and shows though
  // core can't be reached, or has the chat no more.
  const unsent = useNotSent(held).length > 0;
  const about = isAbout(home, kept.view);
  // Keep hidden until the effect moves any draft typed meanwhile (`giveNewDraft`)
  // and marks the restored chat verified (`setActiveChat`).
  const chatId = unsure ? undefined : held;
  // Core has no such chat (deleted, or not the person's), or one kept isn't
  // about this, or core won't say: the next question starts one, and a
  // subject's is found again.
  const gone = useLeft(held, kept.gone);
  const lost =
    gone || (unsure && (about === false || kept.failure !== undefined));
  const checking = unsure && !lost;
  const view = chatId === undefined ? emptyView : kept.view;
  const finding = useSubjectChat(
    home,
    chatId,
    checking || page?.handing === true
  );
  useEffect(() => {
    if (held !== undefined && unsure && (unsent || about === true)) {
      // Move anything typed or attached while core checked, then mark verified.
      giveNewDraft(userId, home, held);
      setActiveChat(held, home);
    } else if (held !== undefined && lost) {
      setActiveChat(undefined, home);
    }
  }, [held, lost, unsure, unsent, about, userId, home]);
  return {
    slot: home,
    chatId,
    view,
    /** Whether `view` is what core says of the chat now (`isLive`). */
    live: chatId !== undefined && isLive(kept),
    finding,
    checking,
  };
};

/**
 * What holds a question asked in a subject's box back while its chat is
 * being found (`finding`), so it never starts a second one: why core gave
 * none, if so. None once that is known.
 */
export const useFindingChat = ({
  searching,
  failure,
}: ReturnType<typeof useSubjectChat>): FindingChat | undefined => {
  const { i18n } = useLingui();
  if (failure !== undefined) {
    return { failure: notLoadedText(failure, i18n) };
  }
  return searching ? { failure: undefined } : undefined;
};

/** Nothing is looked for: the person's own chat, beside a page with one of its own. */
const notFinding: ReturnType<typeof useSubjectChat> = {
  searching: false,
  failure: undefined,
  retry: () => {
    // Nothing was looked for.
  },
};

/**
 * Asks for a repair in the own chat of what the page is about, once the dock turned to
 * it (`openAbout`), and core said which it is and the
 * question on its way there is taken, each in its turn. The same one
 * pressed again meanwhile is asked once; all are dropped when the person
 * goes on to another page before.
 */
const useAskAbout = ({
  slot,
  page,
  finding,
  busy,
  ask,
}: {
  slot: ChatSlot;
  page: ShownPage | undefined;
  finding: ReturnType<typeof useSubjectChat>;
  /** Whether a question is on its way: one at a time. */
  busy: boolean;
  ask: ReturnType<typeof useAsk>["ask"];
}): ((subject: ChatSubject, text: string) => void) => {
  const [held, setHeld] = useState<readonly { slot: ChatSlot; text: string }[]>(
    []
  );
  // The one asked from here now, until core has it (`done`) and the chat
  // takes another.
  const [going, setGoing] = useState<{ text: string; done: boolean }>();
  const found = !finding.searching && finding.failure === undefined;
  const open = page?.slot;
  const [next] = held;
  if (going?.done === true && !busy) {
    setGoing(undefined);
  }
  if (next !== undefined && next.slot !== open) {
    setHeld([]);
  } else if (
    next !== undefined &&
    going === undefined &&
    slot === open &&
    found &&
    !busy
  ) {
    setHeld(held.slice(1));
    setGoing({ text: next.text, done: false });
  }
  const askNow = useEffectEvent(
    async (text: string) => await ask(text, [], [], "repair")
  );
  const text = going?.done === false ? going.text : undefined;
  useEffect(() => {
    const askIt = async (it: string): Promise<void> => {
      await askNow(it);
      setGoing({ text: it, done: true });
    };
    if (text !== undefined) {
      void askIt(text);
    }
  }, [text]);
  return (subject, question) => {
    const own = slotOf(subject);
    if (
      going?.text !== question &&
      !held.some((each) => each.slot === own && each.text === question)
    ) {
      setHeld([...held, { slot: own, text: question }]);
    }
  };
};

const askOptions = (
  make: ChatMake | undefined,
  subject: ChatSubject | undefined,
  viewing: ChatSubject | undefined,
  { on, kept, settling }: PlanNow
): AskOptions | undefined => {
  if (make !== undefined) {
    return { make };
  }
  if (subject !== undefined) {
    return { subject, planMode: on && !kept && !settling };
  }
  return viewing === undefined ? undefined : { viewing };
};

/** An App's chat's plan, as the chat's box, thread and the App's page act on it. */
export interface ChatPlan {
  /** The App the chat builds. */
  appId: string;
  /** Whether its questions go in Plan mode now. */
  on: boolean;
  /** Where its latest plan stands, as core keeps it; null for none. */
  standing: ChatPlanStanding | null;
  /** Approves the plan: out of Plan mode, the agent builds it. The chat's box says why not. */
  approve: () => Promise<boolean>;
  /** Asks the agent to change the plan where it says `quote`, as `comment` says. */
  comment: (quote: string, comment: string) => Promise<boolean>;
}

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
        approve: async () => {
          if (chatId === undefined || standing === null) {
            return false;
          }
          const approved = await approve(chatId, standing, approval);
          if (approved) {
            closePlan(slotOf({ kind: "app", id: appId }));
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

/**
 * Where the chat opens: where the person last left it (`left`,
 * chat-layout.ts), beside an App or a workflow (`kept`) as anywhere else,
 * but docked where the page has it docked alone, wherever it was put
 * elsewhere.
 */
const placedAt = (
  presence: ChatPresence,
  left: ChatPlacement,
  kept: boolean
): ChatPlacement => (kept ? (placementOn(presence, left) ?? left) : left);

const offeredAskOptions = (
  offered:
    | {
        personalModels?: readonly string[];
        organizationModels?: readonly string[];
        endpointLabels?: Readonly<Record<string, string>>;
      }
    | undefined
) => ({
  ...(offered?.personalModels === undefined
    ? {}
    : { personalModels: offered.personalModels }),
  ...(offered?.organizationModels === undefined
    ? {}
    : { organizationModels: offered.organizationModels }),
  ...(offered?.endpointLabels === undefined
    ? {}
    : { endpointLabels: offered.endpointLabels }),
});

const useGlobalChatValue = () => {
  const { t } = useLingui();
  const page = useShownPage();
  const presence = presenceOn(useChatPresence(), page);
  const available = presence.placements.length > 0;
  // Read once for every page, not again as the person moves between them,
  // and on a chat's own page too, where the panel has no place.
  const { value: models, readAgain } = useFrameRead(offeredModels);
  const modelsUnavailable = useModelsUnavailable(models);
  const offered = models?.state === "ready" ? models.data : undefined;
  const words = useChatWords();
  // The person's own open chat, or that of what this page is about.
  const slot = useShownSlot();
  const held = useActiveChat(slot);
  const home = useHomeChat(slot, page);
  const { chatId, finding } =
    slot === home.slot ? home : { chatId: held, finding: notFinding };
  const findingChat = useFindingChat(finding);
  // What the chat is made about, in a subject's own slot.
  const about = subjectOf(slot);
  const make = useShownMake();
  const { view, failure, gone } = useFollowedChat(chatId);
  const left = useLeft(chatId, gone);
  const start = useStart(chatId);
  const soulId = useSoulIn(chatId, view);
  const soul = useChatSoul(chatId, view, soulId);
  // Plan mode, in an App's chat alone (chat/cards/app-plan.ts).
  const planNow = usePlanNow(slot, about, chatId, view);
  const viewing = viewingOf(slot, page, useTellsViewing(), view, soulId);
  const asking = useAsk(chatId, offered?.models, offered?.efforts, slot, {
    ...askOptions(make, about, viewing, planNow),
    ...offeredAskOptions(offered),
  });
  const { composer, ask, box, sendNow, continueTurn, askAgain } = asking;
  const askThere = useAskAbout({
    slot,
    page,
    finding,
    busy: composer.busy,
    ask,
  });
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
  // As `useHomeChat` does for a subject's own: deleted, or not the person's.
  useEffect(() => {
    if (chatId !== undefined && left) {
      setActiveChat(undefined, slot);
    }
  }, [chatId, left, slot]);
  const layout = useChatLayout();
  const roomBeside = !useMediaQuery(narrowQuery);
  const placement = placedAt(
    presence,
    layout.placement,
    [newAppSlot, newWorkflowSlot].includes(slot) || page !== undefined
  );
  const open = layout.open && allows(presence, placement);
  // The dock on a subject's own chat, on its page: turned to it, and opened
  // where this page has it, so what is asked or answered there is seen.
  const openAbout = (subject: ChatSubject): void => {
    showPageChat(slotOf(subject));
    if (available) {
      openChat(placement);
    }
  };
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
  const emptied = useIsEmptied(composer.draftKey, offeredAsk !== undefined);
  if (
    offeredAsk !== undefined &&
    (offeredAsk.box !== box || offeredAsk.slot !== slot || emptied)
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
    /**
     * Before anything is asked: a chat not made yet (its first question
     * taken back, too), or one made empty.
     */
    empty:
      chatId === undefined ||
      (view.loaded ? view.messages.length === 0 : start !== undefined),
    // In an App's chat, the box turns Plan mode on and off.
    composer: {
      ...withPlanToggle(composer, planNow, slot, chatId, asking.setMode),
      ...(findingChat === undefined ? {} : { finding: findingChat }),
    },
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
    /** What a question core didn't take can do, in the thread. */
    notSent: asking.notSent,
    /** Has the agent take the questions queued behind its answer at once. */
    sendNow,
    /** Picks up the chat's last turn where it was cut off (`ChatView.cutOff`). */
    continueTurn,
    /** The Apps its agent builds, read as it writes them. */
    builds,
    /** The questions the chat's agent asked last, answered in the person's next message. */
    asking: pendingAsk(view.messages, view.running),
    /** The ID of the Soul the chat is with, which the chat says before the Soul is read. */
    soulId,
    /** The Soul the chat is with, once it is known; none for Grasp's own. */
    soul,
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
    /** What the page is about, and how the person stands to it. */
    page,
    /** The page's subject's own chat, for who builds it, shown or not (`useHomeChat`). */
    home,
    /** Opens a subject's own chat on its page, whichever chat shows, or none. */
    openAbout,
    /** The same, and asks there for a repair (`useAskAbout`). */
    askAbout: (subject: ChatSubject, text: string): void => {
      openAbout(subject);
      askThere(subject, text);
    },
    /** While a subject's chat is found: why core gave none, and asking again. */
    finding,
    /** What each question in the person's own chat says they have open; none once let go of. */
    viewing,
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
 * their place, what each quotes before both; gone once added or let go.
 * None while nothing is offered.
 */
export const askOfferOf = (chat: GlobalChat): AskOffer | undefined => {
  const { offeredAsk: offered, setOfferedAsk: setOffered, composer } = chat;
  if (offered === undefined || noProviderIn(chat)) {
    return undefined;
  }
  const { quote, words } = quoteOf(offered.text);
  return {
    text: words,
    label: offered.label,
    onAdd: () => {
      const { text, mentions } = draftAt(composer.draftKey);
      const own = quoteOf(text);
      const before = own.words.trimEnd();
      if (offered.mentions !== undefined) {
        composer.onMentions([...mentions, ...offered.mentions]);
      }
      composer.onText(
        withQuote(
          before === "" ? words : `${before}\n\n${words}`,
          own.quote,
          quote
        )
      );
      setOffered(undefined);
    },
    onDismiss: () => {
      setOffered(undefined);
    },
  };
};

const GlobalChatContext = createContext<GlobalChat | null>(null);

/** Starts a question in Grasp's chat (`useAskInChat`). */
type AskInChat = (
  text: string,
  label: string,
  mentions?: readonly BoxMention[]
) => void;

/**
 * Apart from the chat itself, which changes with every word of an answer: a
 * page that only offers to ask, such as each step of a workflow's canvas, is
 * drawn again only when the chat comes to the page or leaves it.
 */
const AskInChatContext = createContext<AskInChat | undefined>(undefined);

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

const askIn = (
  chat: GlobalChat,
  text: string,
  label: string,
  mentions: readonly BoxMention[] | undefined
): void => {
  openChat(chat.placement);
  if (noProviderIn(chat)) {
    return;
  }
  chat.asked();
  const { composer } = chat;
  if (isEmptyAt(composer.draftKey)) {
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

/**
 * Starts a question in Grasp's chat: `text` in its box, to finish and send,
 * and the chat open where this page has it, its box shown; `label` its
 * short name (a card's title, a prompt's words); with `mentions`, each a
 * token where its `@` and name stand in `text`. A box that holds the
 * person's own draft (words or files) keeps it: the question is
 * offered above the box instead (`askOfferOf`), to add after their words,
 * so neither is lost. With no AI provider the chat only opens, saying so,
 * and nothing of the box's changes. None where the chat isn't on the
 * page, and never outside the chat's provider.
 */
export const useAskInChat = (): AskInChat | undefined => use(AskInChatContext);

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
 * (`available`, only while closed). A workflow whose window has no room for
 * its chat beside it starts with it closed (`useCanvasFirst`), so there the
 * way back to it is the button in sight, never an edge to find.
 */
export const useChatEdge = (): { mode: boolean; available: boolean } => {
  const chat = use(GlobalChatContext);
  const hover = useMediaQuery("(hover: hover) and (pointer: fine)");
  const crowded = useMediaQuery(crowdedQuery);
  const page = chat?.page;
  const cleared =
    crowded &&
    page?.at === "building" &&
    subjectOf(page.slot)?.kind === "workflow";
  const mode =
    hover &&
    !cleared &&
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
 * Tells Grasp's chat, while the calling page is open, which App or workflow
 * it is about, called `name`, and how the person stands to it (`at`,
 * `PageStance`); nothing without a subject. `handing` while a chat the
 * address handed over is checked.
 */
export const useChatPage = (
  subject: ChatSubject | undefined,
  name: string,
  at: PageStance,
  handing = false
): void => {
  const slot = subject === undefined ? undefined : slotOf(subject);
  useEffect(() => {
    if (slot === undefined) {
      showSlot("chat");
    } else {
      showPage({ slot, name, at, handing });
    }
  }, [slot, name, at, handing]);
  // Once, as the page goes: what the person chose on it stays while it only
  // changes (its name, a chat handed over).
  useEffect(
    () => () => {
      showSlot("chat");
    },
    []
  );
};

/**
 * `useChatPage`, for who builds `subject`: where they build it (`at`
 * "building"), Grasp's chat turns to its own chat, in its slot
 * (chat-subject.ts). A chat the address handed over (`handedOver`) goes
 * where it belongs first (`useHandedOver`). Answers that chat, whichever
 * one the dock shows, and nothing of any other: its ID, whether the dock
 * shows it (`shown`), whether its agent works on it (`running`), checks it
 * too (`busy`), or waits for the person's approval or answer (`waiting`),
 * with nothing else under way (`waits`),
 * whether that is what core says of it now (`live`), and whether the turn
 * under way then is one Fix with Grasp asked for (`repairing`),
 * how often its agent wrote drafts (`worked`), which reads the page again,
 * and what the person calls it, its chat's title, which the plan named,
 * while it shows.
 */
export const useChatAbout = (
  subject: ChatSubject | undefined,
  name: string,
  { at, handedOver }: { at: PageStance; handedOver?: string | undefined }
) => {
  const handing = useHandedOver(handedOver);
  useChatPage(subject, name, at, handing);
  const { home, slot: shownSlot, summary } = useGlobalChat();
  const { view } = home;
  const ours = subject !== undefined && home.slot === slotOf(subject);
  const shown = ours && shownSlot === home.slot;
  const running = ours && view.running;
  const live = ours && home.live;
  const busy = running || (ours && view.checking);
  const waiting =
    ours &&
    (hasWaiting(view.waits) ||
      pendingAsk(view.messages, view.running) !== undefined);
  return {
    chatId: ours ? home.chatId : undefined,
    shown,
    running,
    busy,
    waiting,
    waits: waiting && !busy,
    live,
    repairing: live && isRepairing(view),
    worked: view.worked,
    title: shown ? summary?.title : undefined,
  };
};

/** What starts a question in `chat` as it is by then, the same for as long as it is on the page. */
const useAskIn = (chat: GlobalChat): AskInChat | undefined => {
  const latest = useRef(chat);
  useLayoutEffect(() => {
    latest.current = chat;
  });
  const { available } = chat;
  return available
    ? (text, label, mentions) => {
        askIn(latest.current, text, label, mentions);
      }
    : undefined;
};

/** The key that opens the chat, or closes it: ⌘J, or Ctrl J off a Mac. */
export const chatKey = "j";

/** Whether something fills the room beside the sidebar, over the chat (frame/stage.tsx). */
const isCovered = (): boolean =>
  document.querySelector("[data-covered]") !== null;

/** Holds Grasp's one chat for the shell, and opens or closes it on ⌘J, but not under an open document. */
export const GlobalChatProvider = ({ children }: { children: ReactNode }) => {
  const chat = useGlobalChatValue();
  const ask = useAskIn(chat);
  const openHere = useOpenChat();
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(chat.available && isShortcut(event, chatKey))) {
      return;
    }
    event.preventDefault();
    if (isCovered()) {
      return;
    }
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
  return (
    <GlobalChatContext value={chat}>
      <AskInChatContext value={ask}>{children}</AskInChatContext>
    </GlobalChatContext>
  );
};
