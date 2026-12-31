import type { ChatMessage } from "@grasp-os/shared/chat";
import { planNeedsApps } from "@grasp-os/shared/chat-plans";
import type {
  ChatAppPlanned,
  ChatPlanned,
  ChatPlanNeed,
} from "@grasp-os/shared/chat-plans";
import { useSyncExternalStore } from "react";

import type { ChatSlot } from "../active-chat.ts";
import { closeChat, expandChat, openChat } from "../chat-layout.ts";
import { isRefused } from "../composer/asked-questions-data.ts";

// An App's plan, before it is built or changed. For a new one the agent
// proposes it whole (`proposePlan`), and it opens by itself full size on
// the New app page (apps/new-app-workspace.tsx). For one that exists, Plan
// mode in an App's chat (`ChatBinding.mode`): the agent reads the App
// and writes a plan (`writeAppPlan`), and changes nothing until the person
// approves it. Core keeps the chat's mode and where its plan stands, the
// same in every tab; before there is a chat about the App, the person's
// choice for the question that starts it is the tab's (its slot,
// chat/active-chat.ts). Either shows as a card in the chat (plan-card.tsx,
// app-plan-card.tsx) and full size over its page (apps/app-plan-view.tsx),
// open while the person reviews it, by the slot of its page's chat.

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

/** The slots whose chat's plan is open full size over its page. */
const reviewing = new Set<ChatSlot>();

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

/**
 * Opens the plan of `slot`'s chat full size over its page, that chat open
 * beside it, never over it full screen: it is where the plan is approved.
 * Without room beside it (`roomBeside`), as on a phone, the chat makes way.
 */
export const openPlan = (slot: ChatSlot, roomBeside: boolean): void => {
  if (roomBeside) {
    openChat();
    expandChat(false);
  } else {
    closeChat();
  }
  if (!reviewing.has(slot)) {
    reviewing.add(slot);
    notify();
  }
};

/** Closes the plan of `slot`'s chat: its page shows again. */
export const closePlan = (slot: ChatSlot): void => {
  if (reviewing.delete(slot)) {
    notify();
  }
};

/** Whether the plan of `slot`'s chat is open full size. */
export const usePlanOpen = (slot: ChatSlot | undefined): boolean =>
  useSyncExternalStore(
    subscribe,
    () => slot !== undefined && reviewing.has(slot)
  );

/** The apps plan `callId` needs connected, as core found them: in its call's result. */
const planNeedsOf = (
  callId: string,
  messages: readonly ChatMessage[]
): ChatPlanNeed[] =>
  messages.flatMap((message) =>
    message.role === "result" && message.callId === callId
      ? (message.planNeeds ?? [])
      : []
  );

/**
 * The plan `reply` proposed (`proposePlan`): none when the tool refused the
 * call, nor, for one that needs apps, before its result says which.
 */
export const plannedOf = (
  reply: ChatMessage | undefined,
  messages: readonly ChatMessage[]
): ChatPlanned | undefined => {
  if (reply?.role !== "assistant" || reply.planned === undefined) {
    return undefined;
  }
  const { planned } = reply;
  return isRefused(planned.callId, messages) ||
    (planNeedsApps(planned) &&
      planNeedsOf(planned.callId, messages).length === 0)
    ? undefined
    : planned;
};

/** A plan of a new App with its words in Markdown, to review full size, and the apps it needs. */
export type NewAppPlan = ChatPlanned & {
  markdown: string;
  needs: ChatPlanNeed[];
};

/**
 * The newest plan the chat proposed, while it is a new App's to review full
 * size: none once it was built, nor for one without Markdown, a workflow's
 * alone, whose card says it all.
 */
export const newAppPlanIn = (
  messages: readonly ChatMessage[]
): NewAppPlan | undefined => {
  for (const message of messages.toReversed()) {
    if (message.role === "user" && message.built !== undefined) {
      return undefined;
    }
    const plan = plannedOf(message, messages);
    if (plan !== undefined) {
      const { markdown } = plan;
      return markdown === undefined
        ? undefined
        : { ...plan, markdown, needs: planNeedsOf(plan.callId, messages) };
    }
  }
  return undefined;
};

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
