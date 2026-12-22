import type { ChatMake } from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

import { forgetCardGround } from "../brain/thinking/card-ground.ts";
import { forgetThinking } from "../brain/thinking/log.ts";
import { forgetPlans } from "./app-plan.ts";
import { resetChatLayout } from "./chat-layout.ts";
import { forgetKeptViews } from "./chat-watch.ts";
import { forgetChatDraft } from "./drafts.ts";
import { forgetChatQuestions } from "./pending-question.ts";

// The person's open chats in this tab: `chat`, the one Grasp's chat
// carries on from page to page (global-chat.tsx), so what is asked there
// goes on in Chat and shows in its list; and one for each subject a page
// gives Grasp's chat (chat-subject.ts), as the App an App's workspace
// builds (`app:<id>`), which leaves the person's other chats alone. Kept for the tab (session storage), so a reload keeps
// them; nothing about the chats is kept.

/** Which of the tab's open chats: the person's, or a subject's. */
export type ChatSlot = "chat" | `${string}:${string}`;

const isSubjectSlot = (slot: string): slot is `${string}:${string}` =>
  slot.includes(":");

/** Where the tab keeps a subject's slot: its key, after this. */
const slotKeys = "grasp.chat.slot.";

const keyOf = (slot: ChatSlot): string =>
  slot === "chat" ? "grasp.chat.active" : `${slotKeys}${slot}`;

/** The subjects' slots this tab keeps, those from before this page loaded too. */
const keptSlots = (): ChatSlot[] => {
  try {
    return Array.from(
      { length: sessionStorage.length },
      (_, index) => sessionStorage.key(index) ?? ""
    ).flatMap((key): ChatSlot[] => {
      const slot = key.slice(slotKeys.length);
      return key.startsWith(slotKeys) && isSubjectSlot(slot) ? [slot] : [];
    });
  } catch {
    // See `read`: nothing was kept.
    return [];
  }
};

const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

/**
 * How the open page stands to the App or workflow it is about: `building`,
 * where its builders change it, beside its own chat; `live`, where one of
 * them only looks at it (what its team sees, its runs, its settings);
 * `reading`, where someone who doesn't build it uses it.
 */
export type PageStance = "building" | "live" | "reading";

/** What the open page tells Grasp's chat of the App or workflow it is about. */
export interface ShownPage {
  /** The slot of that subject's own chat (chat-subject.ts `slotOf`). */
  slot: ChatSlot;
  /** What the page calls it. */
  name: string;
  at: PageStance;
  /**
   * Whether the address handed the page a chat still being checked
   * (chat-subject.ts `useHandedOver`): no other is looked for meanwhile.
   */
  handing: boolean;
}

interface Shown {
  /** The slot Grasp's chat shows. */
  slot: ChatSlot;
  /** What a chat started there makes, on a page that makes something. */
  make?: ChatMake | undefined;
  /** What the open page is about, if it is about an App or a workflow. */
  page?: ShownPage | undefined;
  /**
   * Whether a question asked in the person's own chat says they have the
   * page's subject open: until they say not to, and then not again before
   * they open something else, whichever chat the dock turns to meanwhile.
   */
  viewing: boolean;
}

let shown: Shown = { slot: "chat", viewing: true };

const show = (next: Shown): void => {
  shown = next;
  notify();
};

/**
 * What a slot holds after `startAfresh`: no chat, and none to find, so the
 * next question starts one there.
 */
const afresh = "afresh";

/**
 * The page the person's next chat waits on to be asked in, where it keeps
 * to the company's Brain (`startCompanyChat`); none for any other. Only in
 * memory, and only while that page is open (`leaveCompanyChat`): a chat
 * started later is one like any other.
 */
let companyChatOn: string | undefined;

const read = (slot: ChatSlot): string | undefined => {
  try {
    return sessionStorage.getItem(keyOf(slot)) ?? undefined;
  } catch {
    // A private window may refuse storage: the dock starts a new chat.
    return undefined;
  }
};

/** Each slot's open chat, read from the tab's storage when first asked. */
const active = new Map<ChatSlot, string | undefined>();

/**
 * The slots whose chat is the one storage held as this page loaded: nobody
 * here said what it is about, so a subject's is no chat to show or ask in
 * until core has (global-chat.tsx `useHomeChat`).
 */
const restored = new Set<ChatSlot>();

/** What `slot` holds: a chat's ID, `afresh`, or nothing. */
const heldIn = (slot: ChatSlot): string | undefined => {
  if (!active.has(slot)) {
    const kept = read(slot);
    active.set(slot, kept);
    if (kept !== undefined) {
      restored.add(slot);
    }
  }
  return active.get(slot);
};

const activeIn = (slot: ChatSlot): string | undefined => {
  const held = heldIn(slot);
  return held === afresh ? undefined : held;
};

/**
 * Makes `chatId` the open chat of `slot`, or none, so the next question
 * there starts one. A subject's slot takes only a chat about it: its
 * caller knows it is, from the chat's own binding (`ChatBinding.about`).
 */
export const setActiveChat = (
  chatId: string | undefined,
  slot: ChatSlot
): void => {
  // Another chat takes the place of the one that waited (`companyChatOn`).
  const waited = slot === "chat" && companyChatOn !== undefined;
  if (waited) {
    companyChatOn = undefined;
  }
  if (chatId === heldIn(slot)) {
    if (restored.delete(slot) || waited) {
      notify();
    }
    return;
  }
  restored.delete(slot);
  active.set(slot, chatId);
  try {
    if (chatId === undefined) {
      sessionStorage.removeItem(keyOf(slot));
    } else {
      sessionStorage.setItem(keyOf(slot), chatId);
    }
  } catch {
    // See `read`: it lasts until the page reloads.
  }
  notify();
};

/**
 * Forgets chat `chatId` wherever the tab holds it open: in the person's
 * slot or a subject's, as after it was deleted, so the next question
 * there starts afresh (a subject's slot asks core for its chat again),
 * and what was typed and picked for it (drafts.ts) or not sent in it.
 */
export const forgetChat = (chatId: string): void => {
  forgetChatDraft(chatId);
  forgetChatQuestions(chatId);
  for (const slot of new Set<ChatSlot>([
    "chat",
    ...active.keys(),
    ...keptSlots(),
  ])) {
    if (activeIn(slot) === chatId) {
      setActiveChat(undefined, slot);
    }
  }
};

/**
 * Forgets every open chat, the views the tab kept of chats
 * (chat-watch.ts), what it saw and read of their thinking
 * (brain/thinking/log.ts, card-ground.ts), where the chat was open
 * (chat-layout.ts) and Plan mode in their App chats (app-plan.ts): they
 * were the person's who signed out.
 */
export const forgetActiveChats = (): void => {
  forgetKeptViews();
  forgetThinking();
  forgetCardGround();
  forgetPlans();
  resetChatLayout();
  for (const slot of new Set<ChatSlot>([
    "chat",
    ...active.keys(),
    ...keptSlots(),
  ])) {
    setActiveChat(undefined, slot);
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The open chat of `slot` in this tab, if there is one, read once. */
export const activeChat = (slot: ChatSlot = shown.slot): string | undefined =>
  activeIn(slot);

/**
 * Leaves `slot` with no chat and none to find (a subject's, which would
 * otherwise find the last one about it): its next question
 * starts one.
 */
export const startAfresh = (slot: ChatSlot): void => {
  setActiveChat(afresh, slot);
};

/** Whether `slot` was left to start afresh (`startAfresh`). */
export const useAfresh = (slot: ChatSlot): boolean =>
  useSyncExternalStore(subscribe, () => heldIn(slot) === afresh);

/**
 * Leaves the person's own slot with no chat, on the page at `pathname`: the
 * one its box asks in next, there, reads the Brain as the company alone
 * (`ChatStart.companyBrain`). A chat about an App or a workflow, or started
 * to make something, reads it so without this.
 */
export const startCompanyChat = (pathname: string): void => {
  setActiveChat(undefined, "chat");
  companyChatOn = pathname;
  notify();
};

/** Cancel the pending choice on a different page or when a starter takes its place. */
export const leaveCompanyChat = (pathname?: string): void => {
  if (companyChatOn !== undefined && companyChatOn !== pathname) {
    companyChatOn = undefined;
    notify();
  }
};

/** Whether the next chat of `slot`'s box keeps to the company's Brain (`startCompanyChat`). */
export const useCompanyBrainNext = (slot: ChatSlot): boolean =>
  useSyncExternalStore(
    subscribe,
    () => slot === "chat" && companyChatOn !== undefined
  );

/**
 * The open chat of `slot` in this tab, if there is one: by default, the
 * one Grasp's chat shows.
 */
export const useActiveChat = (slot?: ChatSlot): string | undefined =>
  useSyncExternalStore(subscribe, () => activeIn(slot ?? shown.slot));

/** Whether `slot` holds the chat it held as this page loaded (`restored`). */
export const useRestored = (slot: ChatSlot): boolean =>
  useSyncExternalStore(
    subscribe,
    () => heldIn(slot) !== undefined && restored.has(slot)
  );

/** The slot Grasp's chat shows. */
export const useShownSlot = (): ChatSlot =>
  useSyncExternalStore(subscribe, () => shown.slot);

/** What a chat started in the shown slot makes; none but where a page makes something. */
export const useShownMake = (): ChatMake | undefined =>
  useSyncExternalStore(subscribe, () => shown.make);

/** What the open page is about; none for a page about no App or workflow. */
export const useShownPage = (): ShownPage | undefined =>
  useSyncExternalStore(subscribe, () => shown.page);

/** Whether the person's own chat is told what the page is about (`stopViewing`). */
export const useTellsViewing = (): boolean =>
  useSyncExternalStore(subscribe, () => shown.viewing);

/**
 * Has Grasp's chat show `slot`, on a page about no App or workflow, where
 * a chat it starts makes `make`.
 */
export const showSlot = (slot: ChatSlot, make?: ChatMake): void => {
  if (
    slot !== shown.slot ||
    make !== shown.make ||
    shown.page !== undefined ||
    !shown.viewing
  ) {
    show({ slot, make, viewing: true });
  }
};

/**
 * The open page is about `page`: where its builders change it, Grasp's
 * chat turns to its own chat; anywhere else the person's stays. What they
 * chose since on the same page (`showPageChat`, `showOwnChat`,
 * `stopViewing`) stands.
 */
export const showPage = (page: ShownPage): void => {
  const before = shown.page;
  if (before?.slot === page.slot && before.at === page.at) {
    show({ ...shown, page });
    return;
  }
  show({
    slot: page.at === "building" ? page.slot : "chat",
    page,
    viewing: before?.slot === page.slot ? shown.viewing : true,
  });
};

/** Turns Grasp's chat to the own chat of what the page is about, `slot`; nothing on any other page. */
export const showPageChat = (slot: ChatSlot): void => {
  if (shown.page?.slot === slot && shown.slot !== slot) {
    show({ ...shown, slot });
  }
};

/** Turns Grasp's chat back to the person's own, beside a page about something. */
export const showOwnChat = (): void => {
  if (shown.page !== undefined && shown.slot !== "chat") {
    show({ ...shown, slot: "chat" });
  }
};

/** Questions in the person's own chat no longer say what they have open, until they open something else. */
export const stopViewing = (): void => {
  if (shown.viewing) {
    show({ ...shown, viewing: false });
  }
};
