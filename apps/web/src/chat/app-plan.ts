import type { ChatAppPlanned, ChatMessage } from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

import type { ChatSlot } from "./active-chat.ts";

// Plan mode in an App's chat (`ChatBinding.mode`): the agent reads the App
// and writes a plan (`writeAppPlan`), and changes nothing until the person
// approves it. Core keeps the chat's mode and where its plan stands, the
// same in every tab; before there is a chat about the App, the person's
// choice for the question that starts it is the tab's (its slot,
// active-chat.ts). The plan shows as a card in the chat (app-plan-card.tsx)
// and full size over the App's preview (apps/app-plan-view.tsx), open while
// the person reviews it.

const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The person's choice of Plan mode for a chat not started yet, by its slot. */
const choices = new Map<ChatSlot, boolean>();

/** The Apps whose plan is open over their preview. */
const reviewing = new Set<string>();

/** Turns Plan mode on or off for the question that starts `slot`'s chat. */
export const choosePlanMode = (slot: ChatSlot, on: boolean): void => {
  if (choices.get(slot) === on) {
    return;
  }
  choices.set(slot, on);
  notify();
};

/** The person's choice of Plan mode in `slot`, if they made one. */
export const usePlanChoice = (slot: ChatSlot): boolean | undefined =>
  useSyncExternalStore(subscribe, () => choices.get(slot));

/** Forgets every choice of Plan mode and every plan open: the person signed out. */
export const forgetPlans = (): void => {
  choices.clear();
  reviewing.clear();
  notify();
};

/** Opens App `appId`'s plan over its preview. */
export const openPlan = (appId: string): void => {
  if (reviewing.has(appId)) {
    return;
  }
  reviewing.add(appId);
  notify();
};

/** Closes App `appId`'s plan: its preview shows again. */
export const closePlan = (appId: string): void => {
  if (reviewing.delete(appId)) {
    notify();
  }
};

/** Whether App `appId`'s plan is open over its preview. */
export const usePlanOpen = (appId: string | undefined): boolean =>
  useSyncExternalStore(
    subscribe,
    () => appId !== undefined && reviewing.has(appId)
  );

/** The newest plan in the chat, as its agent last wrote it. */
export const latestPlanIn = (
  messages: readonly ChatMessage[]
): ChatAppPlanned | undefined => {
  for (const message of messages.toReversed()) {
    if (message.role === "assistant" && message.appPlan !== undefined) {
      return message.appPlan;
    }
  }
  return undefined;
};

/**
 * A comment on the plan, as the person's question says it: the words of
 * the plan they picked, quoted (a Markdown block quote, line by line), and
 * then what they said about them.
 */
export const planComment = (quote: string, comment: string): string => {
  const quoted = quote
    .trim()
    .split(/\r?\n/u)
    .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
    .join("\n");
  return `${quoted}\n\n${comment.trim()}`;
};
