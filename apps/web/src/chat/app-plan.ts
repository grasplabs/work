import type { ChatAppPlanned, ChatMessage } from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

import type { ChatSlot } from "./active-chat.ts";

// Plan mode in an App's chat (`ChatQuestion.planMode`): the agent reads the
// App and writes a plan (`writeAppPlan`), and changes nothing until the
// person approves it. Whether the box asks in Plan mode is the person's
// choice for the App's chat (its slot, active-chat.ts), held for the tab;
// until they make one, the chat goes on as its last question went, so a
// plan under review stays in Plan mode after a reload. The plan shows as a
// card in the chat (app-plan-card.tsx) and full size over the App's
// preview (apps/app-plan-view.tsx), open while the person reviews it.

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

/** The person's choice of Plan mode, by the App chat's slot. */
const choices = new Map<ChatSlot, boolean>();

/** The Apps whose plan is open over their preview. */
const reviewing = new Set<string>();

/** Turns Plan mode on or off for the questions asked in `slot`. */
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

/**
 * Whether a question asked now goes in Plan mode: as the person chose, or,
 * before they chose, as the chat's last question went.
 */
export const planModeIn = (
  chosen: boolean | undefined,
  messages: readonly ChatMessage[]
): boolean => {
  if (chosen !== undefined) {
    return chosen;
  }
  const last = messages.findLast(({ role }) => role === "user");
  return last?.role === "user" && last.planMode === true;
};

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

/** How the chat's plans stand: the newest, and each the person approved. */
export interface PlanStates {
  /** The newest plan's call: the one Review and Approve act on. */
  latest: string | undefined;
  /**
   * The plans the person approved, by call: each a question after it was
   * asked out of Plan mode, which builds it.
   */
  approved: ReadonlySet<string>;
}

/** How the plans in `messages` stand (`PlanStates`). */
export const planStatesOf = (messages: readonly ChatMessage[]): PlanStates => {
  const approved = new Set<string>();
  let latest: string | undefined;
  // The plans not followed yet by a question, newest last.
  let open: string[] = [];
  for (const message of messages) {
    if (message.role === "assistant" && message.appPlan !== undefined) {
      latest = message.appPlan.callId;
      open.push(latest);
    } else if (message.role === "user" && message.planMode !== true) {
      for (const callId of open) {
        approved.add(callId);
      }
      open = [];
    } else if (message.role === "user") {
      open = [];
    }
  }
  return { latest, approved };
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
