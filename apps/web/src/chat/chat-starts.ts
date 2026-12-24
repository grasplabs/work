import type { ChatStart } from "@grasp-os/shared/chat";
import { useSyncExternalStore } from "react";

// The chats this tab named and is starting (`ChatStart`), as T3 Code and
// the AI SDK's chat template name a new thread in the browser: its first
// question makes it, so its page opens, and shows the question, at once.
// Each is kept until the tab knows core made it (the question taken, or
// the chat followed): until then a question asked in it again goes with
// the same start, which core makes once; its page shows it, not "not
// found"; and its watch, refused while there is no such chat, starts
// again once it is made.

const starts = new Map<string, ChatStart>();

/** Told when a chat started here is made, by its ID. */
const waiting = new Map<string, Set<() => void>>();

/** Told whenever the tab starts a chat, or is done starting one. */
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

/** The start of chat `chatId`, while the tab is still starting it. */
export const startOf = (chatId: string | undefined): ChatStart | undefined =>
  chatId === undefined ? undefined : starts.get(chatId);

/** `startOf`, followed as it changes. */
export const useStart = (chatId: string | undefined): ChatStart | undefined =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => startOf(chatId)
  );

/** Whether the tab is still starting chat `chatId`. */
export const useStarting = (chatId: string | undefined): boolean =>
  useStart(chatId) !== undefined;

/** The chat with teammate `teammateId` the tab is still starting, if it is: what is typed in it waits there. */
export const startedWith = (teammateId: string): string | undefined =>
  [...starts].find(([, { about }]) => about?.id === teammateId)?.[0];

/** Keeps that the tab is starting chat `chatId` with `start`. */
export const starting = (chatId: string, start: ChatStart): void => {
  starts.set(chatId, start);
  notify();
};

/**
 * A question that starts chat `chatId` is done, taken or not: whoever
 * waited is told, once, to look for it again, as one that failed here may
 * have made it all the same (its answer lost on the way).
 */
export const startTried = (chatId: string): void => {
  const told = waiting.get(chatId);
  waiting.delete(chatId);
  for (const listener of told ?? []) {
    listener();
  }
};

/**
 * Core refused chat `chatId`'s start for good (`agent.chat_not_found`: its
 * ID is no chat this person may make): the tab starts it no more, and
 * whoever waited looks again, finding none.
 */
export const startRefused = (chatId: string): void => {
  starts.delete(chatId);
  notify();
  startTried(chatId);
};

/** Chat `chatId` is made: the tab starts it no more, and whoever waited is told. */
export const chatMade = (chatId: string): void => {
  starts.delete(chatId);
  notify();
  startTried(chatId);
};

/**
 * Has `listener` told once a question that starts chat `chatId` is done
 * (`startTried`, `chatMade`); answers what stops waiting.
 */
export const whenTried = (
  chatId: string,
  listener: () => void
): (() => void) => {
  const told = waiting.get(chatId) ?? new Set<() => void>();
  told.add(listener);
  waiting.set(chatId, told);
  return () => {
    told.delete(listener);
  };
};

/** How a page Chat's start opened stands: the chat's first title, and whether a better one is to come. */
interface OpenedTitle {
  /** What the page named the chat (`ChatStart.title`). */
  seed: string;
  /** Core names the chat from its question's words; a chat of files alone keeps its seed. */
  coming: boolean;
}

/**
 * The chats whose page Chat's start opened as it started them: that page
 * has the seed before core has the chat, and shows the title coming
 * (chat-title.tsx) until core's own name replaces the seed. Only that
 * page, once: a chat opened again later, or started elsewhere, shows its
 * name as it stands.
 */
const opened = new Map<string, OpenedTitle>();

/** Chat Chat's start is starting, `chatId`, opens its page now, its title still to come if `coming`. */
export const openedStarting = (chatId: string, coming: boolean): void => {
  const start = starts.get(chatId);
  if (start !== undefined) {
    opened.set(chatId, { seed: start.title, coming });
  }
};

/** What chat `chatId`'s page opens with, where Chat's start opened it. */
export const openedTitleOf = (chatId: string): OpenedTitle | undefined =>
  opened.get(chatId);

/** Chat `chatId`'s page stands with its title: never again. */
export const openedTitleShown = (chatId: string): void => {
  opened.delete(chatId);
};
